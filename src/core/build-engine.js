/**
 * PACK — build engine.
 * Orchestrates the full pipeline: archive analysis → extraction → project
 * detection → adapter selection → adapter steps → validation → export.
 * Owns workspaces, cleanup, signal handling, the parallel-build lock, and
 * the dashboard wiring.
 */
import path from 'node:path';
import os from 'node:os';
import fsp from 'node:fs/promises';
import { Dashboard } from '../cli/terminal/dashboard.js';
import { renderSuccessPanel, renderFailurePanel } from '../cli/terminal/summary.js';
import { promptPassword, promptProjectRoot } from '../cli/terminal/prompts.js';
import { ExtractionEngine } from './extraction-engine.js';
import { detectArchive, resolveTools } from './archive-engine.js';
import { detectProject, pickProjectRoot, findProjectRoots } from './project-detector.js';
import { resolveConfig } from '../config/loader.js';
import { resolveMetadata, outputBaseName } from './metadata-engine.js';
import { resolveOutputPath, ensureOutputFree, validateArtifact, validateWebDirectory, exportArtifact, writeBuildReport } from './output-manager.js';
import { targetReadiness, cacheDir } from './dependency-manager.js';
import { getAdapter, normalizeTarget } from '../adapters/index.js';
import { tempDir, removePath, ensureDir, dirSize, formatBytes, isFile, isDir } from '../utilities/fs-utils.js';
import { PackError, wrapError } from './errors.js';
import theme, { caps } from '../cli/terminal/theme.js';

const LOCK_FILE = 'pack.lock';

/** Advisory parallel-build lock (one full build at a time per cache dir). */
async function acquireLock(cacheBase) {
  const lockPath = path.join(cacheBase, LOCK_FILE);
  try {
    const stat = await fsp.stat(lockPath);
    // stale locks from dead processes are reclaimed
    const raw = await fsp.readFile(lockPath, 'utf8').catch(() => '0');
    const pid = Number(raw.trim() || 0);
    if (pid && pid !== process.pid) {
      const alive = await new Promise((resolve) => {
        try { process.kill(pid, 0); resolve(true); } catch { resolve(false); }
      });
      if (alive) {
        throw new PackError('INTERNAL',
          'Another PACK build is already running on this machine',
          { hint: 'Wait for it to finish, or remove the stale lock: ' + lockPath });
      }
    }
  } catch (err) {
    if (err instanceof PackError) throw err;
  }
  await ensureDir(cacheBase);
  await fsp.writeFile(lockPath, String(process.pid), 'utf8');
  return lockPath;
}

async function releaseLock(lockPath) {
  await removePath(lockPath);
}

export class BuildEngine {
  constructor({ logger, flags = {} }) {
    this.logger = logger;
    this.flags = flags;
    this.workspace = null;
    this.cleanupFns = [];
    this.lockPath = null;
    this.cancelled = false;
    this.currentChild = null;
    this.dashboard = null;
  }

  /** Attach SIGINT/SIGTERM teardown. */
  _installSignalHandlers() {
    const handler = async (signal) => {
      this.cancelled = true;
      const msg = `\n${theme.warn(theme.symbols.warn)} Build interrupted (${signal}). Cleaning up...`;
      process.stdout.write(msg + '\n');
      await this._cleanup({ keepWorkspace: false });
      process.exit(130);
    };
    process.on('SIGINT', () => { void handler('SIGINT'); });
    process.on('SIGTERM', () => { void handler('SIGTERM'); });
  }

  async _cleanup({ keepWorkspace = false } = {}) {
    for (const fn of this.cleanupFns.reverse()) {
      try { await fn(); } catch { /* best effort */ }
    }
    this.cleanupFns = [];
    if (this.workspace && !keepWorkspace) {
      await removePath(this.workspace);
      this.workspace = null;
    }
    if (this.lockPath) {
      await releaseLock(this.lockPath);
      this.lockPath = null;
    }
    this.logger.close();
  }

  /**
   * Full build. Returns {artifactPath, isDirectory, size, durationMs, ...}
   * Throws PackError on any failure (dashboard left in failed state).
   */
  async build({ archivePath, targetId, flags, configSources = null } = {}) {
    const target = normalizeTarget(targetId);
    const adapterClass = getAdapter(target.id);
    if (!adapterClass) {
      throw new PackError('TARGET_UNSUPPORTED',
        `Unknown target "${targetId}"`,
        { hint: 'Run `pack targets` to list everything PACK can build.' });
    }

    const cacheBase = cacheDir();
    await ensureDir(cacheBase);
    this.lockPath = await acquireLock(cacheBase);
    this._installSignalHandlers();

    const dashboard = new Dashboard({ logger: this.logger, target: target.label });
    this.dashboard = dashboard;
    this.logger.attachDashboard(dashboard);

    const startedAt = Date.now();
    let adapter = null;
    let detection = null;
    let metadata = null;
    let config = null;
    let outputResolved = null;
    let stepsMeta = [];

    try {
      dashboard.setHeader({ project: path.basename(archivePath) });
      dashboard.start();

      // ── Steps 1-3: analyze, extract, detect ─────────────────────────────
      const commonSteps = [
        { id: 'analyze', title: 'Archive analysis', run: async () => detectArchive(archivePath) },
        {
          id: 'extract', title: 'Archive extraction', run: async () => {
            const extractor = new ExtractionEngine({
              logger: this.logger,
              limits: config?.limits,
              passwordResolver: async () => {
                dashboard.pause();
                const pw = await promptPassword(path.basename(archivePath));
                dashboard.resume();
                if (pw) this.logger.registerSecret(pw);
                return pw;
              },
              onNotice: (text) => this.logger.info(theme.dim(text))
            });
            this.extraction = await extractor.extract(archivePath, { password: flags.password || null });
            this.workspace = this.extraction.workspace;
            this.cleanupFns.push(() => extractor.cleanup());
            return this.extraction;
          }
        },
        {
          id: 'detect', title: 'Project detection', run: async () => {
            const rootInfo = await pickProjectRoot(this.workspace, {
              preferPath: flags.project || null,
              acceptAmbiguous: flags.yes,
              onAmbiguous: async (candidates) => {
                dashboard.pause();
                const chosen = await promptProjectRoot(candidates);
                dashboard.resume();
                return chosen;
              }
            });
            detection = await detectProject(rootInfo.root);
            detection.relRoot = rootInfo.rel;
            return detection;
          }
        },
        {
          id: 'config', title: 'Configuration & metadata', run: async () => {
            config = await resolveConfig({
              archiveDir: path.dirname(path.resolve(archivePath)),
              projectDir: detection.root,
              flags,
              cwd: process.cwd()
            });
            metadata = resolveMetadata({ flags, config, detection, archivePath });
            dashboard.setHeader({
              project: metadata.name,
              framework: detection.framework.name,
              target: target.label
            });
            return metadata;
          }
        }
      ];

      adapter = new adapterClass({
        flags, config: null, logger: this.logger, dashboard, engine: this, metadata: null, detection: null
      });

      const stepsPreview = [...commonSteps];

      dashboard.setSteps(stepsPreview.map((s) => ({ id: s.id, title: s.title })));

      let detectionDone = false;
      for (let i = 0; i < commonSteps.length; i += 1) {
        const s = commonSteps[i];
        dashboard.startStep(i);
        try {
          const result = await s.run();
          dashboard.completeStep(i);
          if (s.id === 'detect') {
            detectionDone = true;
            // now that detection exists, evaluate adapter compatibility
            const realCompat = await adapter.checkCompatibility(detection);
            if (!realCompat.ok) {
              throw new PackError(realCompat.planned ? 'FRAMEWORK_UNSUPPORTED' : 'TARGET_INCOMPATIBLE',
                realCompat.reason || `${detection.framework.name} cannot be converted to ${target.label}`,
                {
                  hint: realCompat.suggestions?.length
                    ? `Supported alternatives: ${realCompat.suggestions.join(', ')}`
                    : 'Run `pack targets` for the compatibility matrix.',
                  details: { framework: detection.framework.id, target: target.id }
                });
            }
          }
        } catch (err) {
          dashboard.failStep(i);
          throw err;
        }
      }

      // ── Environment gate ────────────────────────────────────────────────
      const envStepIndex = stepsPreview.length;
      dashboard.setSteps(stepsPreview.concat([{ id: 'env', title: 'Environment check' }]));
      dashboard.startStep(envStepIndex);
      adapter.ctx.config = config;
      adapter.ctx.metadata = metadata;
      adapter.ctx.detection = detection;
      const env = await adapter.checkEnvironment();
      if (!env.ok) {
        dashboard.failStep(envStepIndex);
        const first = env.missing[0];
        throw new PackError('DEP_MISSING',
          `Missing dependencies for ${target.label}: ${env.missing.map((m) => m.label).join(', ')}`,
          {
            hint: first?.hint || 'Run `pack doctor` for a full diagnostic report.',
            details: { missing: env.missing }
          });
      }
      dashboard.completeStep(envStepIndex);

      // ── Adapter pipeline ────────────────────────────────────────────────
      const adapterSteps = adapter.getSteps();
      const allSteps = [...stepsPreview, { id: 'env', title: 'Environment check' }, ...adapterSteps.map((s) => ({ id: s.id, title: s.title }))];
      dashboard.setSteps(allSteps);

      const stepOffset = stepsPreview.length + 1;
      for (let i = 0; i < adapterSteps.length; i += 1) {
        const s = adapterSteps[i];
        dashboard.startStep(stepOffset + i);
        try {
          await s.run({
            setOperation: (text) => dashboard.setOperation(text),
            logger: this.logger
          });
          dashboard.completeStep(stepOffset + i);
        } catch (err) {
          dashboard.failStep(stepOffset + i);
          throw wrapError(err, err.code || 'BUILD_FAILED',
            err instanceof PackError ? err.message : `Step "${s.title}" failed: ${err.message}`,
            { step: s.title, cause: err });
        }
      }

      // ── Locate + validate + export ──────────────────────────────────────
      const exportIdx = allSteps.length;
      dashboard.setSteps(allSteps.concat([{ id: 'export', title: 'Export deliverable' }]));
      dashboard.startStep(exportIdx, 'Validating and exporting artifact...');

      const artifact = await adapter.locateArtifact();
      if (!(await (artifact.isDirectory ? isDir(artifact.path) : isFile(artifact.path)))) {
        throw new PackError('ARTIFACT_INVALID',
          `Build claimed success but the artifact is missing: ${artifact.path}`);
      }
      if (artifact.isDirectory) {
        await validateWebDirectory(artifact.path);
      } else {
        await validateArtifact(artifact.path, target.id);
      }

      outputResolved = resolveOutputPath({
        archivePath, targetId: target.id, flags, config, metadata
      });
      const free = await ensureOutputFree(outputResolved, {
        clean: flags.clean,
        notice: (text) => this.logger.info(theme.dim(text))
      });

      // Artifacts live in a stable temp location → copy to output.
      const staging = await tempDir('pack-out-');
      const stagedPath = path.join(staging, 'artifact');
      if (artifact.isDirectory) {
        await exportArtifact(artifact.path, stagedPath, { isDirectory: true });
        await removePath(artifact.path);
      } else {
        await exportArtifact(artifact.path, stagedPath);
      }
      await exportArtifact(stagedPath, free.path, { isDirectory: artifact.isDirectory });
      await removePath(staging);

      let size;
      if (artifact.isDirectory) size = await dirSize(free.path);
      else {
        const stat = await fsp.stat(free.path);
        size = stat.size;
      }

      dashboard.completeStep(exportIdx, free.path);

      const durationMs = Date.now() - startedAt;

      // Optional build report
      if (flags.report) {
        const reportPath = free.path + (artifact.isDirectory ? '' : '') + '.pack-report.json';
        await writeBuildReport(reportPath, {
          version: '1.0.0',
          archive: path.resolve(archivePath),
          target: target.id,
          project: { name: metadata.name, framework: detection.framework, root: detection.relRoot },
          metadata: { appId: metadata.appId, version: metadata.version },
          artifact: { path: free.path, isDirectory: artifact.isDirectory, size },
          durationMs,
          extraction: {
            format: this.extraction.formatLabel, encryption: this.extraction.encryption,
            tool: this.extraction.tool, symlinksSkipped: this.extraction.skippedSymlinks.length
          },
          icon: adapter.iconResult?.source || 'fallback',
          generatedAt: new Date().toISOString()
        });
        this.logger.info(theme.dim(`Build report: ${reportPath}`));
      }

      dashboard.stop({
        finalFrame: null
      });
      dashboard.active = false;

      const panel = renderSuccessPanel({
        artifactPath: free.path,
        isDirectory: artifact.isDirectory,
        size,
        durationMs,
        targetLabel: target.label,
        framework: detection.framework.name,
        iconSource: adapter.iconResult?.source || null,
        nextSteps: adapter.nextSteps({ path: free.path, isDirectory: artifact.isDirectory })
      });
      process.stdout.write(panel);

      return {
        artifactPath: free.path,
        isDirectory: artifact.isDirectory,
        size,
        durationMs,
        target: target.id,
        framework: detection.framework,
        metadata,
        config
      };
    } catch (err) {
      const error = wrapError(err, err.code || 'BUILD_FAILED', err.message || 'Build failed');
      const runningIdx = this.dashboard.steps.findIndex((s) => s.status === 'running');
      if (runningIdx >= 0) { try { dashboard.failStep(runningIdx); } catch { /* noop */ } }
      const redact = (text) => this.logger.redact(text);
      const logTail = (error.details?.stderrTail || []).map((l) => redact(l));
      const logPath = this.logger.logPath;
      dashboard.stop({});
      const panel = renderFailurePanel({
        err: { ...error, message: redact(error.message), hint: error.hint ? redact(error.hint) : null },
        step: error.step,
        command: error.command ? redact(error.command) : null,
        exitCode: error.details?.exitCode ?? null,
        logTail,
        logPath
      });
      process.stderr.write(panel);
      await this._cleanup({ keepWorkspace: !!flags.keepWorkspace });
      if (flags.keepWorkspace && this.workspace) {
        this.logger.info(theme.dim(`Workspace preserved for debugging: ${this.workspace}`));
      }
      throw error;
    } finally {
      if (!this.cancelled) {
        await this._cleanup({ keepWorkspace: !!flags.keepWorkspace && !this.cancelled });
      }
      this.logger.detachDashboard();
    }
  }

  /** Locate + validate + export. Called by the engine, not by adapters. */
  async analyze({ archivePath, flags = {} }) {
    const dashboard = new Dashboard({ logger: this.logger, target: 'ANALYSIS' });
    if (caps.interactive) this.logger.attachDashboard(dashboard);
    try {
      const extractor = new ExtractionEngine({
        logger: this.logger,
        passwordResolver: async () => {
          dashboard.pause();
          const pw = await promptPassword(path.basename(archivePath));
          dashboard.resume();
          return pw;
        },
        onNotice: (text) => this.logger.info(theme.dim(text))
      });
      const extraction = await extractor.extract(archivePath, { password: flags.password || null });
      this.workspace = extraction.workspace;
      const roots = await findProjectRoots(extraction.workspace);
      const rootInfo = await pickProjectRoot(extraction.workspace, {
        preferPath: flags.project || null,
        acceptAmbiguous: true,
        onAmbiguous: null
      });
      const detection = await detectProject(rootInfo.root);
      detection.relRoot = rootInfo.rel;
      detection.allCandidates = roots;
      return { extraction, detection };
    } finally {
      // workspace cleanup is the caller's responsibility (info/build both clean up)
    }
  }
}

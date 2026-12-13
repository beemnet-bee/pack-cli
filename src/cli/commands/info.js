/**
 * PACK — info command: full archive analysis without building.
 */
import path from 'node:path';
import { showBanner } from '../terminal/banner.js';
import { theme } from '../terminal/theme.js';
import { Logger } from '../../utilities/logger.js';
import { BuildEngine } from '../../core/build-engine.js';
import { renderInfoPanel } from '../terminal/summary.js';
import { ADAPTERS } from '../../adapters/index.js';
import { targetReadiness } from '../../core/dependency-manager.js';
import { findIconCandidates } from '../../core/icon-engine.js';
import { requireExistingPath } from '../../utilities/validation.js';
import { formatBytes, fileSize, dirSize } from '../../utilities/fs-utils.js';

export async function infoCommand({ archivePath, options }) {
  const logger = new Logger({ verbose: !!options.verbose });

  await showBanner({ version: '1.0.0', target: 'ANALYSIS', subtitle: path.basename(archivePath) });

  const resolved = requireExistingPath(archivePath, 'archive');
  const size = await fileSize(resolved);
  logger.info(theme.dim(`Analyzing ${path.basename(resolved)} (${formatBytes(size)})...`));

  const engine = new BuildEngine({ logger, flags: options });
  const { extraction, detection } = await engine.analyze({ archivePath: resolved, flags: options });

  // ── Archive panel ──────────────────────────────────────────────────────
  const encText = extraction.encryption === 'encrypted' ? 'ENCRYPTED' : extraction.encryption === 'plain' ? 'no' : 'unknown';
  process.stdout.write(renderInfoPanel('ARCHIVE', [
    ['Archive', path.basename(resolved)],
    ['Format', extraction.formatLabel],
    ['Encryption', encText],
    ['Size', formatBytes(size)],
    ['Extracted with', extraction.tool],
    ['Symlinks skipped', String(extraction.skippedSymlinks.length)]
  ]));

  // ── Icon + size probes ─────────────────────────────────────────────────
  const iconCandidates = await findIconCandidates(detection.root);
  const projectSize = await dirSize(detection.root);

  // ── Project panel (spec-style box) ─────────────────────────────────────
  process.stdout.write(renderInfoPanel('PROJECT DETECTED', [
    ['Framework', detection.framework.name],
    ['Category', detection.framework.category],
    ['Language', detection.language],
    ['Package manager', detection.packageManager || 'npm (default)'],
    ['Build script', detection.buildScript ? `npm run ${detection.buildScript}` : '(none — static site)'],
    ['Web directory', detection.webDir || '(project root)'],
    ['Project root', `./${detection.relRoot}`],
    ['App name', detection.name],
    ['Version', detection.version || '1.0.0'],
    ['Entry points', detection.entryPoints.join(', ') || '—'],
    ['Icons found', iconCandidates.length ? `${iconCandidates.length} (${iconCandidates.slice(0, 3).map((c) => path.basename(c.path)).join(', ')})` : 'none (fallback will be generated)'],
    ['Project size', formatBytes(projectSize)],
    ['Candidates', detection.allCandidates.length > 1 ? `${detection.allCandidates.length} roots found` : 'unique root']
  ]));

  // ── Targets matrix ─────────────────────────────────────────────────────
  const targetRows = [];
  for (const A of ADAPTERS) {
    for (const t of A.targets) {
      const adapter = new A({ flags: options, config: {}, logger, detection, metadata: null, engine: null });
      const compat = await adapter.checkCompatibility(detection);
      const readiness = await targetReadiness(t);
      const status = !compat.ok
        ? (compat.planned ? 'PLANNED' : 'INCOMPATIBLE')
        : readiness.ready ? 'READY' : 'MISSING DEPS';
      targetRows.push([t.toUpperCase(), status]);
    }
  }
  process.stdout.write(renderInfoPanel('AVAILABLE OUTPUT TARGETS', targetRows));

  // ── Missing dependencies for compatible targets ────────────────────────
  const missingRows = [];
  const seenMissing = new Set();
  for (const A of ADAPTERS) {
    for (const t of A.targets) {
      const adapter = new A({ flags: options, config: {}, logger, detection, metadata: null, engine: null });
      const compat = await adapter.checkCompatibility(detection);
      if (!compat.ok) continue;
      const readiness = await targetReadiness(t);
      for (const m of readiness.missing) {
        if (seenMissing.has(m.id)) continue;
        seenMissing.add(m.id);
        missingRows.push([m.label, m.hint ? String(m.hint).split('\n')[0].slice(0, 60) : 'install it to enable this target']);
      }
    }
  }
  if (missingRows.length) {
    process.stdout.write(renderInfoPanel('MISSING DEPENDENCIES', missingRows));
  }

  if (detection.frameworkNote) {
    logger.info(theme.dim(`Note: ${detection.frameworkNote}`));
  }

  // Cleanup
  await engine._cleanup({ keepWorkspace: false });
  logger.close();
}

/**
 * PACK — shared web production-build pipeline.
 * Used directly by the `web` adapter and reused by android/ios/desktop
 * adapters as the first stage of native packaging.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { installProjectDependencies } from '../../core/dependency-manager.js';
import { run } from '../../utilities/process-utils.js';
import { copyDir, ensureDir, isDir, isFile, readJson } from '../../utilities/fs-utils.js';
import { PackError } from '../../core/errors.js';

/** Ensure a package.json exists (vanilla projects) so npm tooling can run. */
export async function ensurePackageJson(projectDir, { name = 'application', version = '1.0.0' } = {}) {
  const file = path.join(projectDir, 'package.json');
  if (await isFile(file)) {
    const parsed = await readJson(file);
    if (!parsed.ok) {
      throw new PackError('CONFIG_INVALID', `package.json is not valid JSON: ${file}`,
        { hint: 'Fix or remove the malformed package.json in your project.' });
    }
    return { pkg: parsed.data, created: false };
  }
  const pkg = { name, version, private: true };
  await fsp.writeFile(file, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  return { pkg, created: true };
}

/**
 * Run the full web build inside projectDir.
 * @returns {Promise<{webDir: string, built: boolean, installed: boolean}>}
 *   webDir — absolute path to the production web output (may be projectDir
 *   itself for vanilla sites)
 */
export async function buildWebProject(projectDir, detection, { logger, flags = {}, config = {}, step = null } = {}) {
  const operation = step?.setOperation || (() => {});

  // 1) Dependencies (skipped when there is nothing to install)
  const hasLockOrDeps = detection.hasPackageJson && (
    Object.keys({ ...(detection.scripts || {}) }).length > 0 || detection.dependencies.length > 0 || true
  );
  let installed = false;
  if (hasLockOrDeps) {
    operation('Installing project dependencies...');
    await installProjectDependencies(projectDir, {
      packageManager: detection.packageManager || 'npm',
      offline: !!flags.offline,
      ignoreScripts: !!flags.ignoreScripts,
      logger
    });
    installed = true;
  }

  // 2) Framework production build (skipped for vanilla sites)
  const buildScript = detection.buildScript;
  let built = false;
  if (buildScript) {
    operation(`Running production build (npm run ${buildScript})...`);
    const pm = detection.packageManager || 'npm';
    let result;
    if (pm === 'npm') {
      result = await run('npm', ['run', buildScript, '--loglevel', 'warn'], {
        cwd: projectDir, timeoutMs: 20 * 60 * 1000, logger
      });
    } else if (pm === 'yarn') {
      result = await run('yarn', [buildScript], { cwd: projectDir, timeoutMs: 20 * 60 * 1000, logger });
    } else if (pm === 'pnpm') {
      result = await run('pnpm', [buildScript], { cwd: projectDir, timeoutMs: 20 * 60 * 1000, logger });
    } else if (pm === 'bun') {
      result = await run('bun', ['run', buildScript], { cwd: projectDir, timeoutMs: 20 * 60 * 1000, logger });
    } else {
      result = await run('npm', ['run', buildScript], { cwd: projectDir, timeoutMs: 20 * 60 * 1000, logger });
    }
    if (!result.ok) {
      const errText = result.stderr.toString();
      const network = /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|network/i.test(errText);
      throw new PackError(network ? 'NETWORK' : 'BUILD_FAILED',
        `The project build script failed (exit ${result.code})`,
        {
          hint: network
            ? 'Check network connectivity, or retry with --offline when dependencies are cached.'
            : 'Run the same build script manually in your project to see the full error.',
          details: { stderrTail: result.stderr.tail(15), command: `npm run ${buildScript}` }
        });
    }
    built = true;
  }

  // 3) Resolve the web output directory
  let webDir;
  const candidates = [];
  if (detection.webDir) candidates.push(detection.webDir);
  candidates.push('dist', 'build', 'out', 'www', 'public', '.output/public');
  for (const candidate of candidates) {
    const dir = path.join(projectDir, candidate);
    if (await isDir(dir)) { webDir = dir; break; }
  }
  if (!webDir) {
    // Vanilla site: the project root itself is the web root.
    if (await isFile(path.join(projectDir, 'index.html'))) {
      webDir = projectDir;
    } else {
      throw new PackError('BUILD_FAILED',
        'No web output directory was produced and no index.html exists at the project root',
        {
          hint: 'Build the project first (or check that its webDir matches your framework output).',
          details: { searched: candidates }
        });
    }
  }

  // Sanity: a web root should contain an entry point
  if (!(await isFile(path.join(webDir, 'index.html')))) {
    // Some frameworks emit nested index.html (e.g. .output/public)
    throw new PackError('BUILD_FAILED',
      `Web output directory "${path.relative(projectDir, webDir)}" has no index.html`,
      { hint: 'Verify your build configuration produces a static site with an index.html.' });
  }

  return { webDir, built, installed };
}

/**
 * Stage the web output into a target directory (used by android/ios/desktop).
 * Excludes VCS junk and dependency folders.
 */
export async function stageWebOutput(webDir, stagingDir) {
  await ensureDir(stagingDir);
  await copyDir(webDir, stagingDir, {
    filter: (rel, dirent) => !['.git', 'node_modules', '.DS_Store'].includes(dirent.name)
  });
  return stagingDir;
}

/**
 * PACK — intelligent project detection engine.
 * Inspects extracted archives for package.json, lockfiles, framework
 * signatures, build scripts, entry points and icons; locates the real
 * project root (including nested roots and multi-project archives).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { walk, readJson, isFile, isDir } from '../utilities/fs-utils.js';
import { FRAMEWORKS, PACKAGE_MANAGERS, WALK_SKIP } from '../detectors/frameworks.js';
import { PackError } from './errors.js';

/** Build the "has*" context probes used by framework detectors. */
function makeProbeContext(root, pkg) {
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  return {
    root,
    pkg,
    hasDep: (name) => Object.prototype.hasOwnProperty.call(deps, name),
    hasFile: async (rel) => isFile(path.join(root, rel)),
    hasDir: async (rel) => isDir(path.join(root, rel))
  };
}

/**
 * Detect a project at `root`.
 * @returns {Promise<Detection>} rich detection record
 */
export async function detectProject(root) {
  const pkgResult = await readJson(path.join(root, 'package.json'));
  const pkg = pkgResult.ok ? pkgResult.data : null;
  const ctx = makeProbeContext(root, pkg);

  let framework = null;
  let note = null;
  for (const fw of FRAMEWORKS) {
    let matched = false;
    try {
      matched = await fw.detect(ctx);
    } catch {
      matched = false;
    }
    if (matched) {
      framework = fw;
      note = fw.note || null;
      break;
    }
  }

  // Package manager from lockfiles (most specific wins).
  let packageManager = null;
  for (const [lockFile, pm] of Object.entries(PACKAGE_MANAGERS)) {
    if (await isFile(path.join(root, lockFile))) { packageManager = pm; break; }
  }

  const scripts = pkg?.scripts || {};
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };

  // Build script: framework default → package.json scripts.build → null
  let buildScript = null;
  if (framework?.buildScript && scripts[framework.buildScript]) buildScript = framework.buildScript;
  else if (scripts.build) buildScript = 'build';
  else if (scripts.compile) buildScript = 'compile';

  // Web directory: framework default → existing output dirs → null
  let webDir = null;
  if (framework) {
    const fwDir = framework.webDir ? framework.webDir(pkg) : null;
    if (fwDir && await isDir(path.join(root, fwDir))) webDir = fwDir;
    else if (fwDir) webDir = fwDir; // not built yet, but the canonical target
  }
  if (!webDir) {
    for (const candidate of ['dist', 'build', 'out', 'www', '.output/public']) {
      if (await isDir(path.join(root, candidate))) { webDir = candidate; break; }
    }
  }

  // Entry points
  const entryPoints = [];
  if (await isFile(path.join(root, 'index.html'))) entryPoints.push('index.html');
  if (pkg?.main) entryPoints.push(pkg.main);
  if (pkg?.module) entryPoints.push(pkg.module);

  // TypeScript?
  const language = framework?.language
    || (await isFile(path.join(root, 'tsconfig.json')) ? 'TypeScript' : 'JavaScript');

  const detection = {
    root,
    hasPackageJson: !!pkg,
    name: pkg?.name || path.basename(root),
    version: pkg?.version || null,
    framework: framework
      ? { id: framework.id, name: framework.name, category: framework.category }
      : { id: 'unknown', name: 'Unknown', category: 'unknown' },
    frameworkNote: note,
    language,
    packageManager,
    scripts,
    buildScript,
    webDir,
    entryPoints,
    dependencies: Object.keys(deps),
    devDepsOnly: !pkg?.dependencies || Object.keys(pkg.dependencies).length === 0,
    warnings: []
  };

  if (framework?.id === 'next' && pkg?.config?.output !== 'export') {
    detection.warnings.push(
      'Next.js detected without "output: \'export\'" — static web export requires it. Native targets will package the source, not a server.'
    );
  }
  return detection;
}

/**
 * Score a candidate directory: how strongly does it look like a project root?
 */
async function scoreRoot(dir) {
  let score = 0;
  const signals = [];
  const pkgResult = await readJson(path.join(dir, 'package.json'));
  if (pkgResult.ok) {
    score += 50;
    signals.push('package.json');
    const pkg = pkgResult.data;
    const depCount = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }).length;
    if (depCount > 0) { score += Math.min(15, depCount); signals.push(`${depCount} dependencies`); }
    if (pkg.scripts?.build) { score += 10; signals.push('build script'); }
    if (pkg.name) score += 5;
  }
  for (const lockFile of Object.keys(PACKAGE_MANAGERS)) {
    if (await isFile(path.join(dir, lockFile))) { score += 10; signals.push(lockFile); break; }
  }
  for (const configFile of ['vite.config.js', 'vite.config.ts', 'capacitor.config.json', 'capacitor.config.ts', 'next.config.js', 'nuxt.config.ts', 'angular.json', 'svelte.config.js', 'astro.config.mjs', 'pubspec.yaml']) {
    if (await isFile(path.join(dir, configFile))) { score += 15; signals.push(configFile); break; }
  }
  if (await isDir(path.join(dir, 'src'))) { score += 5; signals.push('src/'); }
  if (await isFile(path.join(dir, 'index.html'))) { score += 20; signals.push('index.html'); }
  if (await isFile(path.join(dir, 'pubspec.yaml'))) { score += 40; signals.push('pubspec.yaml'); }
  return { score, signals };
}

/**
 * Find candidate project roots inside an extracted workspace.
 * Scans to maxDepth 4, skipping dependency/build directories.
 * @returns {Promise<Array<{root, rel, score, signals}>>} sorted by score desc
 */
export async function findProjectRoots(workspace, { maxDepth = 4 } = {}) {
  const candidates = new Map();

  const consider = async (dir) => {
    const hasPkg = await isFile(path.join(dir, 'package.json'));
    const hasIndex = await isFile(path.join(dir, 'index.html'));
    const hasPubspec = await isFile(path.join(dir, 'pubspec.yaml'));
    if (hasPkg || hasIndex || hasPubspec) {
      const { score, signals } = await scoreRoot(dir);
      // A bare index.html without package.json in a directory that also has
      // subdirectories with package.json is a weak signal.
      candidates.set(dir, { root: dir, rel: path.relative(workspace, dir) || '.', score, signals });
    }
  };

  await consider(workspace);
  const entries = await walk(workspace, {
    maxDepth,
    includeDirs: true,
    skip: WALK_SKIP,
    maxEntries: 20000
  });
  for (const entry of entries) {
    if (entry.stat?.isDirectory?.() || entry.isDirectory) await consider(entry.path);
  }

  const list = [...candidates.values()].filter((c) => c.score >= 20);
  list.sort((a, b) => b.score - a.score || a.rel.length - b.rel.length);
  return list;
}

/**
 * Pick the best project root.
 * @param {object} opts
 * @param {string|null} opts.preferPath user-forced project path (--project)
 * @param {boolean} opts.acceptAmbiguous when true, pick the best and warn
 */
export async function pickProjectRoot(workspace, { preferPath = null, acceptAmbiguous = false, onAmbiguous = null } = {}) {
  if (preferPath) {
    const forced = path.resolve(workspace, preferPath);
    if (!(await isDir(forced))) {
      throw new PackError('PROJECT_NOT_FOUND',
        `The --project path "${preferPath}" does not exist inside the archive`,
        { details: { workspace } });
    }
    return { root: forced, rel: path.relative(workspace, forced) || '.', score: 0, signals: ['--project override'] };
  }

  const roots = await findProjectRoots(workspace);
  if (roots.length === 0) {
    throw new PackError(
      'PROJECT_NOT_FOUND',
      'No recognizable application project was found in the archive',
      {
        hint: 'PACK looks for package.json, index.html or pubspec.yaml. If your project is nested deeper, pass --project <path-inside-archive>.'
      }
    );
  }

  const best = roots[0];
  const rival = roots[1];
  if (rival && rival.score >= best.score - 10 && best.score >= 40) {
    if (onAmbiguous && !acceptAmbiguous) {
      const chosen = await onAmbiguous(roots);
      if (chosen) return chosen;
    }
    if (!acceptAmbiguous) {
      throw new PackError(
        'PROJECT_AMBIGUOUS',
        `Multiple possible projects found in the archive`,
        {
          hint: 'Re-run with --project <path> to choose, or --yes to accept the best candidate automatically.',
          details: { candidates: roots.slice(0, 5).map((r) => ({ path: r.rel, score: r.score, signals: r.signals })) }
        }
      );
    }
  }
  return best;
}

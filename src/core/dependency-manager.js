/**
 * PACK — dependency manager.
 * System tool diagnostics for `pack doctor` and adapter environment checks,
 * npm/pnpm/yarn/bun install orchestration, and cache directory management.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { run, commandExists, isMac, isWindows, compareVersions } from '../utilities/process-utils.js';
import { ensureDir, removePath } from '../utilities/fs-utils.js';
import { PackError } from './errors.js';

export const NODE_MIN = '18.17.0';
export const JAVA_MIN = '21.0.0'; // Capacitor 7 / modern AGP

async function javaVersion() {
  const res = await run('java', ['-version'], { timeoutMs: 15000 });
  const text = res.stderr.toString() + res.stdout.toString();
  const m = text.match(/version "([^"]+)"/);
  return m ? m[1] : null;
}

async function npmVersion() {
  const res = await run('npm', ['--version'], { timeoutMs: 20000 });
  return res.ok ? res.stdout.toString().trim() : null;
}

async function toolVersion(cmd, args = ['--version']) {
  const res = await run(cmd, args, { timeoutMs: 20000 });
  return res.ok ? (res.stdout.toString().trim() || res.stderr.toString().trim()).split('\n')[0] : null;
}

async function androidSdkInfo() {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
  if (!home) return { found: false, hint: 'Set ANDROID_HOME to your Android SDK location (usually ~/Android/Sdk).' };
  try {
    const platforms = (await fsp.readdir(path.join(home, 'platforms')).catch(() => []))
      .filter((d) => d.startsWith('android-'));
    const buildTools = (await fsp.readdir(path.join(home, 'build-tools')).catch(() => []));
    return {
      found: true,
      home,
      platforms,
      buildTools,
      hint: (platforms.length === 0 || buildTools.length === 0)
        ? 'SDK found but no platforms/build-tools. Run: sdkmanager "platforms;android-35" "build-tools;35.0.0"'
        : null
    };
  } catch {
    return { found: false, hint: `ANDROID_HOME (${home}) does not look like an Android SDK.` };
  }
}

/**
 * The full diagnostics catalogue. Each check returns {ok, version, hint}.
 * @param {string[]} only limit checks to these ids
 */
export async function diagnose(only = null) {
  const want = (id) => !only || only.includes(id);
  const results = {};

  if (want('node')) {
    const v = process.version;
    results.node = { ok: compareVersions(v.slice(1), NODE_MIN) >= 0, version: v.slice(1), hint: `PACK requires Node.js >= ${NODE_MIN}` };
  }
  if (want('npm')) {
    const v = await npmVersion();
    results.npm = { ok: !!v, version: v, hint: 'npm ships with Node.js. Reinstall Node.js from https://nodejs.org' };
  }
  if (want('git')) {
    const v = await toolVersion('git');
    results.git = { ok: !!v, version: v ? v.split(' ').pop() : null, hint: 'Install git: https://git-scm.com' };
  }
  if (want('java')) {
    const v = await javaVersion();
    const ok = !!v && compareVersions(v, JAVA_MIN) >= 0;
    results.java = {
      ok,
      version: v,
      hint: v && !ok
        ? `Android builds need JDK ${JAVA_MIN.split('.')[0]}+ (found ${v}). Install Temurin: https://adoptium.net`
        : 'Android builds need a full JDK (Java 21 recommended). Install from https://adoptium.net'
    };
  }
  if (want('javac')) {
    const found = commandExists('javac');
    results.javac = { ok: found, version: found ? await toolVersion('javac', ['--version']) : null, hint: 'A JRE alone is not enough for Android builds — install the full JDK.' };
  }
  if (want('gradle')) {
    const v = await toolVersion('gradle');
    results.gradle = { ok: !!v, version: v, hint: null }; // optional — Capacitor projects use the Gradle wrapper
  }
  if (want('android-sdk')) {
    const sdk = await androidSdkInfo();
    results['android-sdk'] = { ok: sdk.found, version: sdk.platforms?.join(', ') || null, hint: sdk.hint, details: sdk };
  }
  if (want('xcode')) {
    const found = isMac && commandExists('xcodebuild');
    results.xcode = { ok: found, version: found ? await toolVersion('xcodebuild', ['-version']) : null, hint: 'iOS builds require macOS with Xcode + Command Line Tools (xcode-select --install).' };
  }
  if (want('pod')) {
    const found = isMac && commandExists('pod');
    results.pod = { ok: found, version: found ? await toolVersion('pod') : null, hint: 'CocoaPods is required for iOS: brew install cocoapods' };
  }
  if (want('python')) {
    const v = await toolVersion('python3');
    results.python = { ok: !!v, version: v, hint: 'Needed by some node-gyp based dependencies: https://python.org' };
  }
  for (const id of ['7z', 'unzip', 'unrar', 'tar', 'xz', 'bzip2']) {
    if (!want(id)) continue;
    const found = commandExists(id);
    results[id] = {
      ok: found,
      version: null,
      hint: !found
        ? { '7z': 'p7zip handles ZIP/RAR/7Z best: sudo apt install p7zip-full | brew install p7zip',
          unzip: 'unzip handles plain ZIP: sudo apt install unzip',
          unrar: 'unrar handles RAR archives: install unrar or p7zip-full',
          tar: 'tar is preinstalled on Linux/macOS',
          xz: 'xz handles .tar.xz: sudo apt install xz-utils | brew install xz',
          bzip2: 'bzip2 handles .tar.bz2: sudo apt install bzip2' }[id]
        : null
    };
  }
  if (want('wine')) {
    const found = commandExists('wine');
    results.wine = {
      ok: found,
      version: null,
      hint: found ? null : 'Optional: used to stamp Windows EXE metadata when cross-building from Linux. Without it PACK still produces working EXEs (skipping metadata editing).'
    };
  }
  return results;
}

const CHECK_LABELS = {
  node: 'Node.js', npm: 'npm', git: 'Git', java: 'Java (JDK)', javac: 'javac compiler',
  gradle: 'Gradle', 'android-sdk': 'Android SDK', xcode: 'Xcode', pod: 'CocoaPods',
  python: 'Python 3', wine: 'Wine (optional)', '7z': '7-Zip (p7zip)', unzip: 'unzip',
  unrar: 'UnRAR', tar: 'tar', xz: 'XZ Utils', bzip2: 'bzip2'
};

export const checkLabel = (id) => CHECK_LABELS[id] || id;

/** Which checks each target needs, in addition to the base set. */
export const TARGET_REQUIREMENTS = {
  apk: { label: 'Android APK', checks: ['java', 'javac', 'android-sdk'], platforms: ['linux', 'darwin', 'win32'] },
  aab: { label: 'Android AAB', checks: ['java', 'javac', 'android-sdk'], platforms: ['linux', 'darwin', 'win32'] },
  ios: { label: 'iOS IPA', checks: ['xcode', 'pod'], platforms: ['darwin'] },
  windows: { label: 'Windows EXE', checks: [], platforms: ['linux', 'darwin', 'win32'] },
  msi: { label: 'Windows MSI', checks: [], platforms: ['win32'] },
  macos: { label: 'macOS APP/DMG', checks: [], platforms: ['darwin'] },
  linux: { label: 'Linux AppImage', checks: [], platforms: ['linux'] },
  deb: { label: 'Linux DEB', checks: [], platforms: ['linux'] },
  rpm: { label: 'Linux RPM', checks: [], platforms: ['linux'] },
  web: { label: 'Web build', checks: [], platforms: ['linux', 'darwin', 'win32'] }
};

/** Evaluate readiness for a target: returns {ready, missing[]} */
export async function targetReadiness(targetId) {
  const req = TARGET_REQUIREMENTS[targetId];
  if (!req) return { ready: false, missing: [{ id: targetId, label: targetId, hint: 'Unknown target' }] };
  if (!req.platforms.includes(process.platform)) {
    return { ready: false, missing: [{ id: 'platform', label: `${req.label} builds run on: ${req.platforms.join(', ')}`, hint: `${req.label} compilation requires one of: ${req.platforms.join(', ')}.` }] };
  }
  const results = await diagnose(['node', 'npm', ...req.checks]);
  const missing = Object.entries(results)
    .filter(([id, r]) => !r.ok && id !== 'javac' && id !== 'gradle')
    .map(([id, r]) => ({ id, label: checkLabel(id), hint: r.hint }));
  // javac/gradle are hard requirements only for android builds
  if (req.checks.includes('javac') && results.javac && !results.javac.ok) {
    missing.push({ id: 'javac', label: checkLabel('javac'), hint: results.javac.hint });
  }
  return { ready: missing.length === 0, missing, results };
}

/** Install project dependencies with the detected package manager. */
export async function installProjectDependencies(projectDir, { packageManager, offline = false, ignoreScripts = false, logger }) {
  const pm = packageManager || 'npm';
  let cmd; let args;
  const lockFile = {
    npm: 'package-lock.json',
    yarn: 'yarn.lock',
    pnpm: 'pnpm-lock.yaml',
    bun: 'bun.lockb'
  }[pm];
  const hasLock = lockFile ? await fsp.stat(path.join(projectDir, lockFile)).then(() => true, () => false) : false;

  if (pm === 'npm') {
    cmd = 'npm';
    args = hasLock && !offline ? ['ci', '--no-audit', '--no-fund', '--loglevel', 'error'] : ['install', '--no-audit', '--no-fund', '--loglevel', 'error'];
    if (offline) args.push('--offline');
    if (ignoreScripts) args.push('--ignore-scripts');
  } else if (pm === 'yarn') {
    cmd = 'yarn';
    args = ['install', hasLock ? '--frozen-lockfile' : ''];
    if (offline) args.push('--offline');
    if (ignoreScripts) args.push('--ignore-scripts');
    args = args.filter(Boolean);
  } else if (pm === 'pnpm') {
    cmd = 'pnpm';
    args = ['install', hasLock ? '--frozen-lockfile' : '--no-fund'];
    if (offline) args.push('--offline');
    if (ignoreScripts) args.push('--ignore-scripts');
  } else if (pm === 'bun') {
    cmd = 'bun';
    args = ['install'];
    if (ignoreScripts) args.push('--ignore-scripts');
  } else {
    throw new PackError('DEP_INSTALL_FAILED', `Unknown package manager: ${pm}`);
  }

  if (!commandExists(cmd)) {
    throw new PackError('DEP_MISSING',
      `Package manager "${pm}" (detected from lockfile) is not installed`,
      { hint: `Install ${pm}, or delete its lockfile so PACK can fall back to npm.` });
  }

  logger.info(`Installing dependencies with ${cmd}...`);
  const res = await run(cmd, args, { cwd: projectDir, timeoutMs: 20 * 60 * 1000, logger });
  if (!res.ok) {
    const errText = res.stderr.toString();
    const network = /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|network/i.test(errText);
    throw new PackError(network ? 'NETWORK' : 'DEP_INSTALL_FAILED',
      `${pm} install failed (exit ${res.code})`,
      {
        hint: network
          ? 'Check your internet connection, or run with --offline if dependencies are already cached.'
          : 'Inspect the output above; fix the failing dependency or pin versions in package.json.',
        details: { stderrTail: res.stderr.tail(15) }
      });
  }
  return { pm, output: res.stdout.toString() };
}

/** Install extra npm packages into a project (devDependencies by default). */
export async function npmInstallPackages(projectDir, packages, { dev = true, logger, timeoutMs = 15 * 60 * 1000 } = {}) {
  const args = ['install', '--no-audit', '--no-fund', '--loglevel', 'error'];
  if (dev) args.push('--save-dev');
  args.push(...packages);
  const res = await run('npm', args, { cwd: projectDir, timeoutMs, logger });
  if (!res.ok) {
    throw new PackError('DEP_INSTALL_FAILED',
      `Failed to install ${packages.join(', ')} (npm exit ${res.code})`,
      { details: { stderrTail: res.stderr.tail(12) } });
  }
}

/** PACK cache directory (overridable via PACK_CACHE_DIR / XDG_CACHE_HOME). */
export function cacheDir() {
  if (process.env.PACK_CACHE_DIR) return process.env.PACK_CACHE_DIR;
  if (process.env.XDG_CACHE_HOME) return path.join(process.env.XDG_CACHE_HOME, 'pack-cli');
  return path.join(os.homedir(), '.pack', 'cache');
}

export async function cleanCache() {
  const dir = cacheDir();
  await ensureDir(path.dirname(dir));
  await removePath(dir);
  await ensureDir(dir);
  return dir;
}

export function platformTag() {
  return isMac ? 'macOS' : isWindows ? 'Windows' : 'Linux';
}

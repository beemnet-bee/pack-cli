/**
 * PACK — subprocess utilities.
 * Safe array-argument spawning (never shell string interpolation), live
 * streaming, ring-buffer capture, process-group teardown, PATH scanning.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PackError } from '../core/errors.js';

export const isWindows = process.platform === 'win32';
export const isMac = process.platform === 'darwin';
export const isLinux = process.platform === 'linux';

const WINDOWS_EXE_EXTS = ['.exe', '.cmd', '.bat', '.com'];

/** Resolve a command against PATH (honors PATHEXT on Windows). Returns absolute path or null. */
export function which(cmd) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = isWindows ? WINDOWS_EXE_EXTS.concat(['']) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        /* keep scanning */
      }
    }
  }
  return null;
}

/** Wrap a module's binary inside node_modules/.bin */
export function localBin(projectDir, name) {
  const base = path.join(projectDir, 'node_modules', '.bin', name);
  if (!isWindows && fs.existsSync(base)) return base;
  if (isWindows) {
    for (const ext of ['.cmd', '.bat', '.exe', '']) {
      const p = base + ext;
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

export function commandExists(cmd) {
  return which(cmd) !== null;
}

/** A promise-resolving sleep used by teardown escalation. */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Kill a whole process group (posix) or process tree (windows). */
export function killTree(pid) {
  return new Promise((resolve) => {
    try {
      if (isWindows) {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
        killer.on('close', () => resolve());
        killer.on('error', () => resolve());
      } else {
        try {
          process.kill(-pid, 'SIGTERM'); // negative pid = process group
        } catch {
          try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
        }
        setTimeout(() => {
          try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
          resolve();
        }, 1500);
      }
    } catch {
      resolve();
    }
  });
}

/**
 * Ring buffer storing the tail of captured subprocess output.
 * Full output is persisted to the build log by the logger when attached.
 */
class RingBuffer {
  constructor(maxLines = 500) {
    this.maxLines = maxLines;
    this.lines = [];
  }
  push(line) {
    this.lines.push(line);
    if (this.lines.length > this.maxLines) this.lines.shift();
  }
  tail(n = 20) {
    return this.lines.slice(-n);
  }
  toString() {
    return this.lines.join('\n');
  }
}

/**
 * Run a subprocess safely.
 * @param {string} cmd executable (resolved via PATH)
 * @param {string[]} args arguments array — never a shell string
 * @param {object} opts
 *   cwd, env (merged over process.env), logger, onLine(line, stream),
 *   timeoutMs, windowsShell (allow cmd.exe shim for .cmd/.bat binaries),
 *   stdinData (string piped to stdin)
 * @returns {Promise<{code, signal, ok, stdout: RingBuffer, stderr: RingBuffer}>}
 */
export function run(cmd, args = [], opts = {}) {
  const {
    cwd,
    env = {},
    logger = null,
    onLine = null,
    timeoutMs = 0,
    stdinData = null,
    windowsShell = null
  } = opts;

  return new Promise((resolve) => {
    const stdout = new RingBuffer();
    const stderr = new RingBuffer();

    let command = cmd;
    let finalArgs = args;
    let spawnOpts = {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe']
    };

    if (isWindows && windowsShell !== false) {
      // Windows: .cmd/.bat shims require a shell shim; args are individually
      // quoted to prevent injection. POSIX paths never take this branch.
      if (/\.(cmd|bat)$/i.test(cmd) || windowsShell === true) {
        spawnOpts.windowsVerbatimArguments = true;
        spawnOpts.shell = isWindows;
      }
    }
    if (!isWindows) spawnOpts.detached = true; // own process group → clean teardown

    try {
      var child = spawn(command, finalArgs, spawnOpts);
    } catch (err) {
      stderr.push(`pack: failed to spawn ${cmd}: ${err.message}`);
      resolve({ code: -1, signal: null, ok: false, stdout, stderr, spawnError: err });
      return;
    }

    let timedOut = false;
    let timeout = null;
    if (timeoutMs > 0) {
      timeout = setTimeout(async () => {
        timedOut = true;
        await killTree(child.pid);
      }, timeoutMs);
    }

    const handleLine = (buf, stream) => {
      for (const line of buf.split('\n')) {
        const trimmed = line.replace(/\r$/, '');
        if (!trimmed.trim()) continue;
        (stream === 'out' ? stdout : stderr).push(trimmed);
        if (logger) logger.subprocess(trimmed, stream);
        if (onLine) {
          try { onLine(trimmed, stream); } catch { /* listener errors are non-fatal */ }
        }
      }
    };

    let outRest = '';
    let errRest = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { outRest += c; const parts = outRest.split('\n'); outRest = parts.pop(); handleLine(parts.join('\n'), 'out'); });
    child.stderr.on('data', (c) => { errRest += c; const parts = errRest.split('\n'); errRest = parts.pop(); handleLine(parts.join('\n'), 'err'); });

    if (stdinData != null) {
      child.stdin.write(stdinData);
      child.stdin.end();
    } else {
      child.stdin.end();
    }

    const finish = (code, signal) => {
      if (outRest.trim()) handleLine(outRest, 'out');
      if (errRest.trim()) handleLine(errRest, 'err');
      if (timeout) clearTimeout(timeout);
      const ok = code === 0 && !timedOut;
      resolve({ code, signal, ok, stdout, stderr, timedOut });
    };

    child.on('close', (code, signal) => finish(code, signal));
    child.on('error', (err) => {
      if (timeout) clearTimeout(timeout);
      stderr.push(`pack: ${cmd}: ${err.message}`);
      resolve({ code: -1, signal: null, ok: false, stdout, stderr, spawnError: err });
    });
  });
}

/** Run a command and throw a typed PackError when it exits non-zero. */
export async function runOrThrow(cmd, args, opts = {}) {
  const result = await run(cmd, args, opts);
  if (!result.ok) {
    throw new PackError(opts.errorCode || 'BUILD_FAILED',
      `Command failed (exit ${result.code}): ${cmd} ${args.join(' ')}`.slice(0, 400), {
      command: `${cmd} ${args.join(' ')}`,
      details: { stderrTail: result.stderr.tail(25), stdoutTail: result.stdout.tail(10) },
      cause: null
    });
  }
  return result;
}

/** Parse "java -version" style output into a comparable major version. */
export function parseSemverMajor(version) {
  const m = String(version).match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? Number(m[1]) : null;
}

export function compareVersions(a, b) {
  const pa = String(a).split(/[.\-_+]/).map((x) => Number(x) || 0);
  const pb = String(b).split(/[.\-_+]/).map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

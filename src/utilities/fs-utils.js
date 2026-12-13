/**
 * PACK — filesystem utilities.
 * Safe path joins, recursive walk with guards, temp-dir registry, hashing.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { PackError } from '../core/errors.js';

export const exists = (p) => fsp.access(p).then(() => true, () => false);
export const isDir = async (p) => (await fsp.stat(p).then((s) => s.isDirectory(), () => false));
export const isFile = async (p) => (await fsp.stat(p).then((s) => s.isFile(), () => false));
export const fileSize = async (p) => (await fsp.stat(p).then((s) => s.size, () => 0));

export async function ensureDir(p) {
  await fsp.mkdir(p, { recursive: true });
  return p;
}

/** Recursively remove a path. Tolerates missing targets, retries once on EBUSY. */
export async function removePath(p) {
  await fsp.rm(p, { recursive: true, force: true, maxRetries: 2, retryDelay: 120 }).catch(async (err) => {
    if (err.code === 'EBUSY' || err.code === 'EPERM') {
      await new Promise((r) => setTimeout(r, 250));
      await fsp.rm(p, { recursive: true, force: true });
    } else if (err.code !== 'ENOENT') {
      throw err;
    }
  });
}

/** Copy a single file (mode preserved). */
export async function copyFile(src, dest) {
  await ensureDir(path.dirname(dest));
  await fsp.copyFile(src, dest);
}

/**
 * Recursively copy a directory tree.
 * @param {{filter?: (relPath: string, dirents: import('node:fs').Dirent) => boolean}} opts
 */
export async function copyDir(src, dest, opts = {}) {
  await ensureDir(dest);
  let entries;
  try {
    entries = await fsp.readdir(src, { withFileTypes: true });
  } catch (err) {
    throw new PackError('PERMISSION', `Cannot read directory: ${src}`, { cause: err });
  }
  for (const entry of entries) {
    if (opts.filter && !opts.filter(path.relative(src, entry.path || src), entry)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) continue; // never copy symlinks out of a project
    if (entry.isDirectory()) await copyDir(s, d, opts);
    else if (entry.isFile()) await copyFile(s, d);
  }
  return dest;
}

/**
 * Resolve `rel` strictly inside `base`. Throws PackError('ARCHIVE_TRAVERSAL') otherwise.
 * Accepts both POSIX and Windows-style separators in rel.
 */
export function resolveWithin(base, rel) {
  if (typeof rel !== 'string') throw new PackError('ARCHIVE_TRAVERSAL', 'Archive entry name is not a string');
  if (rel.includes('\0')) throw new PackError('ARCHIVE_TRAVERSAL', 'Archive entry name contains a null byte');
  const normalized = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = path.resolve(base, normalized);
  const check = path.relative(base, abs);
  if (check === '' || check.startsWith('..') || path.isAbsolute(check)) {
    throw new PackError(
      'ARCHIVE_TRAVERSAL',
      `Archive entry "${rel}" resolves outside the workspace`,
      { hint: 'This archive may be malicious (zip-slip). PACK refused to extract it.' }
    );
  }
  return abs;
}

/** Windows drive-letter / UNC sanity check for archive entry names. */
export function looksLikeWindowsPath(name) {
  return /^[a-zA-Z]:[\\/]/.test(name) || /^\\\\/.test(name);
}

/** Reject obviously unsafe entry names before any filesystem work. */
export function validateEntryName(name) {
  const n = name.replace(/\\/g, '/');
  if (looksLikeWindowsPath(name)) {
    throw new PackError('ARCHIVE_TRAVERSAL', `Archive entry "${name}" is an absolute Windows path`);
  }
  if (n.startsWith('/')) {
    throw new PackError('ARCHIVE_TRAVERSAL', `Archive entry "${name}" is an absolute path`);
  }
  const segs = n.split('/').filter((s) => s.length > 0);
  if (segs.some((s) => s === '..')) {
    throw new PackError('ARCHIVE_TRAVERSAL', `Archive entry "${name}" escapes the workspace`);
  }
  return segs.join('/');
}

/**
 * Walk a directory tree.
 * @param {object} opts
 * @param {number}   opts.maxDepth      maximum descent depth (0 = root only)
 * @param {number}   opts.maxEntries    hard cap on visited entries
 * @param {string[]} opts.skip          directory names to prune (never descended into)
 * @param {boolean}  opts.includeDirs   include directories in results
 * @param {boolean}  opts.lstat         use lstat (see symlinks, don't follow)
 * @returns {Promise<Array<{path, rel, name, stat, depth}>>}
 */
export async function walk(root, opts = {}) {
  const {
    maxDepth = Infinity,
    maxEntries = 100000,
    skip = ['node_modules', '.git', '.svn', '.hg', 'Pods', '__MACOSX', '.gradle', 'build', 'dist', '.next', 'out'],
    includeDirs = false,
    lstat = true
  } = opts;
  const results = [];
  const statFn = lstat ? fsp.lstat.bind(fsp) : fsp.stat.bind(fsp);
  const descend = async (dir, depth) => {
    if (depth > maxDepth || results.length >= maxEntries) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable dirs are skipped silently by the walker
    }
    for (const entry of entries) {
      if (results.length >= maxEntries) return;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) {
        if (includeDirs) results.push({ path: full, rel, name: entry.name, stat: entry, depth });
        if (!skip.includes(entry.name)) await descend(full, depth + 1);
        continue;
      }
      const st = await statFn(full).catch(() => null);
      if (st) results.push({ path: full, rel, name: entry.name, stat: st, depth });
    }
  };
  await descend(root, 0);
  return results;
}

/** Total size of a directory tree in bytes (skips unreadable entries). */
export async function dirSize(root) {
  let total = 0;
  const entries = await walk(root, { includeDirs: false, maxEntries: 200000, skip: [] });
  for (const e of entries) total += e.stat.size || 0;
  return total;
}

/** Count all symlinks inside a tree (lstat based). */
export async function findSymlinks(root) {
  const links = [];
  const entries = await walk(root, { includeDirs: true, maxEntries: 200000, skip: [] });
  for (const e of entries) {
    if (e.stat.isSymbolicLink()) links.push(e.path);
  }
  // root-level entries are covered by walk as well, but check root itself
  return links;
}

export async function readJson(p) {
  try {
    const raw = await fsp.readFile(p, 'utf8');
    return { ok: true, data: JSON.parse(raw) };
  } catch (err) {
    return { ok: false, error: err };
  }
}

export async function writeJson(p, data, pretty = 2) {
  await ensureDir(path.dirname(p));
  await fsp.writeFile(p, JSON.stringify(data, null, pretty) + '\n', 'utf8');
}

export async function fileHash(p, algo = 'sha256') {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    const stream = fs.createReadStream(p);
    stream.on('data', (c) => h.update(c));
    stream.on('end', () => resolve(h.digest('hex')));
    stream.on('error', reject);
  });
}

export function hashString(str, algo = 'sha256') {
  return crypto.createHash(algo).update(String(str)).digest('hex').slice(0, 32);
}

/** Create an isolated temp directory (honors PACK_TMP_DIR). Caller must clean up. */
export async function tempDir(prefix = 'pack-') {
  const base = process.env.PACK_TMP_DIR || os.tmpdir();
  return fsp.mkdtemp(path.join(base, prefix));
}

/** Free bytes available at a path (null when unsupported on this platform). */
export async function freeDiskSpace(p) {
  try {
    const s = await fsp.statfs(p);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    try {
      const st = fs.statfsSync ? fs.statfsSync(p) : null;
      return st ? st.bavail * st.bsize : null;
    } catch {
      return null;
    }
  }
}

export function formatBytes(n) {
  if (n == null || Number.isNaN(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Number(n);
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v >= 100 || u === 0 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

export function sanitizeFilename(name) {
  return String(name)
    .normalize('NFKD')
    .replace(/[^\w\-. ]+/g, '')
    .replace(/[\s.]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'application';
}

/** Strip a trailing N-second sleep helper used by animated UI. */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

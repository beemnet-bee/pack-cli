/**
 * PACK — output manager.
 * Naming, conflict handling, artifact magic-byte validation, export, reports.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ensureDir, removePath, fileSize, formatBytes, copyDir, readJson, writeJson } from '../utilities/fs-utils.js';
import { PackError } from './errors.js';

/** Target → artifact extension map ('' = deliverable directory). */
const TARGET_EXTENSIONS = {
  apk: '.apk',
  aab: '.aab',
  ios: '.ipa',
  windows: '.exe',
  macos: '.dmg',
  linux: '.AppImage',
  deb: '.deb',
  rpm: '.rpm',
  web: '' // directory
};

export function targetExtension(targetId) {
  if (!(targetId in TARGET_EXTENSIONS)) {
    throw new PackError('TARGET_UNSUPPORTED', `Unknown target: ${targetId}`);
  }
  return TARGET_EXTENSIONS[targetId];
}

/**
 * Compute the default output location: beside the source archive.
 * website.zip + web → <dir>/website/ ; game.zip + apk → <dir>/game.apk
 */
export function resolveOutputPath({ archivePath, targetId, flags = {}, config = {}, metadata = null }) {
  const archiveDir = path.dirname(path.resolve(archivePath));
  const base = metadata?.archiveBase
    || path.basename(archivePath).replace(/\.(tar\.(gz|bz2|xz)|tgz|tbz2|txz)$/i, '').replace(/\.[^.]+$/, '');

  let dir = archiveDir;
  let customName = null;

  if (config.output && !flags.output) {
    dir = path.resolve(archiveDir, config.output);
  }
  if (flags.output) {
    const out = path.resolve(String(flags.output));
    // treat a trailing separator or an existing directory as the output dir
    if (flags.output.endsWith('/') || flags.output.endsWith('\\')) {
      dir = out;
    } else {
      dir = out;
    }
  }

  const ext = targetExtension(targetId);
  const explicitName = typeof flags.output === 'string' && /\.[A-Za-z0-9]+$/.test(flags.output)
    && !flags.output.endsWith('/') && !flags.output.endsWith('\\') && targetId !== 'web';

  if (explicitName) {
    return { dir: path.dirname(path.resolve(flags.output)), file: path.basename(path.resolve(flags.output)), isDirectory: false };
  }

  if (targetId === 'web') {
    // Deliverable is a clean directory named after the project.
    return { dir: path.resolve(dir, base), file: null, isDirectory: true };
  }

  return { dir, file: `${base}${ext}`, isDirectory: false };
}

/**
 * Ensure the output location is free.
 * Policy: --clean overwrites; otherwise numeric suffix (-1, -2, …) is added
 * and the caller is informed. Never touches the source archive.
 */
export async function ensureOutputFree(resolved, { clean = false, notice = () => {} } = {}) {
  const targetPath = resolved.isDirectory ? resolved.dir : path.join(resolved.dir, resolved.file);
  const exists = await fsp.stat(targetPath).then(() => true, () => false);
  if (!exists) {
    await ensureDir(resolved.dir);
    return { path: targetPath, existed: false, renamed: false };
  }
  if (clean) {
    await removePath(targetPath);
    notice(`Removed previous output: ${targetPath}`);
    await ensureDir(resolved.dir);
    return { path: targetPath, existed: true, renamed: false };
  }
  // auto-suffix
  const ext = resolved.isDirectory ? '' : path.extname(resolved.file);
  const stem = resolved.isDirectory ? path.basename(targetPath) : path.basename(resolved.file, ext);
  for (let i = 1; i <= 99; i += 1) {
    const candidate = resolved.isDirectory
      ? path.join(path.dirname(resolved.dir), `${stem}-${i}`)
      : path.join(resolved.dir, `${stem}-${i}${ext}`);
    const free = await fsp.stat(candidate).then(() => false, () => true);
    if (free) {
      notice(`Output exists — exporting to ${candidate}`);
      return { path: candidate, existed: true, renamed: true };
    }
  }
  throw new PackError('OUTPUT_ERROR', `Could not find a free output name for ${targetPath}`,
    { hint: 'Pass --clean to overwrite the existing deliverable, or --output <path> to choose another location.' });
}

/** Validate a produced artifact with magic-byte sanity checks. */
export async function validateArtifact(artifactPath, targetId) {
  const size = await fileSize(artifactPath);
  if (size === 0) {
    throw new PackError('ARTIFACT_INVALID', `Artifact is empty: ${artifactPath}`);
  }
  const fd = await fsp.open(artifactPath, 'r');
  try {
    const buf = Buffer.alloc(8);
    await fd.read(buf, 0, 8, 0);
    const checks = {
      apk: (b) => b[0] === 0x50 && b[1] === 0x4b,           // PK (zip)
      aab: (b) => b[0] === 0x50 && b[1] === 0x4b,           // PK (zip)
      ios: (b) => b[0] === 0x50 && b[1] === 0x4b,           // PK (zip)
      windows: (b) => b[0] === 0x4d && b[1] === 0x5a,       // MZ (PE)
      linux: (b) => b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46, // ELF
      deb: (b) => b.subarray(0, 7).toString('latin1') === '!<arch>',  // ar archive
      rpm: (b) => b[0] === 0xed && b[1] === 0xab && b[2] === 0xee && b[3] === 0xdb,
      macos: () => true // dmg has many variants; existence + size is checked
    };
    const check = checks[targetId];
    if (check && !check(buf)) {
      throw new PackError('ARTIFACT_INVALID',
        `The produced artifact failed validation (unexpected file signature for a ${targetId.toUpperCase()} deliverable)`,
        { hint: 'This usually means the build step produced something unexpected. Re-run with --verbose for details.' });
    }
  } finally {
    await fd.close();
  }
  return { size };
}

/** Verify a web deliverable directory is a usable static site. */
export async function validateWebDirectory(dir) {
  const index = path.join(dir, 'index.html');
  const ok = await fsp.stat(index).then((s) => s.isFile(), () => false);
  if (!ok) {
    throw new PackError('ARTIFACT_INVALID',
      `Web deliverable has no index.html at its root: ${dir}`,
      { hint: 'Check the framework build output directory (webDir) configuration.' });
  }
  return true;
}

/** Move/copy a produced artifact to its final destination. */
export async function exportArtifact(tempPath, finalPath, { isDirectory = false } = {}) {
  await ensureDir(path.dirname(finalPath));
  if (isDirectory) {
    await copyDir(tempPath, finalPath, {
      filter: (rel) => !/^\.pack-/.test(path.basename(rel))
    });
  } else {
    await fsp.copyFile(tempPath, finalPath);
  }
  return finalPath;
}

/** Optional JSON build report. */
export async function writeBuildReport(reportPath, report) {
  await writeJson(reportPath, report);
  return reportPath;
}

export function formatArtifactSummary(artifactPath, { isDirectory = false, size = null } = {}) {
  const sizeText = size !== null ? ` (${formatBytes(size)})` : '';
  return isDirectory ? `${artifactPath}/${sizeText}` : `${artifactPath}${sizeText}`;
}

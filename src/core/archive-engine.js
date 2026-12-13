/**
 * PACK — archive engine.
 * Format detection via file signatures (not just extensions), external tool
 * resolution with install hints, and archive encryption probing.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { run, commandExists } from '../utilities/process-utils.js';
import { fileSize } from '../utilities/fs-utils.js';
import { PackError } from './errors.js';

export const FORMATS = {
  ZIP: 'zip',
  RAR: 'rar',
  SEVENZ: '7z',
  TAR: 'tar',
  GZIP: 'gz',
  BZIP2: 'bz2',
  XZ: 'xz'
};

const SIGNATURES = [
  { format: FORMATS.ZIP, test: (b) => b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07) },
  { format: FORMATS.RAR, test: (b) => b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21 },
  { format: FORMATS.SEVENZ, test: (b) => b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf && b[4] === 0x27 && b[5] === 0x1c },
  { format: FORMATS.GZIP, test: (b) => b[0] === 0x1f && b[1] === 0x8b },
  { format: FORMATS.BZIP2, test: (b) => b[0] === 0x42 && b[1] === 0x5a && b[2] === 0x68 },
  { format: FORMATS.XZ, test: (b) => b[0] === 0xfd && b[1] === 0x37 && b[2] === 0x7a && b[3] === 0x58 && b[4] === 0x5a && b[5] === 0x00 }
];

const EXT_FORMATS = {
  '.zip': FORMATS.ZIP,
  '.rar': FORMATS.RAR,
  '.7z': FORMATS.SEVENZ,
  '.tar': FORMATS.TAR,
  '.gz': FORMATS.GZIP,
  '.tgz': FORMATS.GZIP,
  '.bz2': FORMATS.BZIP2,
  '.tbz2': FORMATS.BZIP2,
  '.xz': FORMATS.XZ,
  '.txz': FORMATS.XZ
};

/** Read the first N bytes of a file. */
async function head(p, n = 264) {
  const fd = await fsp.open(p, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fd.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fd.close();
  }
}

/**
 * Detect the archive format of a file.
 * Trusts file signatures first, then extensions; reports mismatches.
 * @returns {Promise<{format, formatLabel, signatureMatch, extension, sizeBytes}>}
 */
export async function detectArchive(filePath) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    throw new PackError('ARCHIVE_NOT_FOUND', `Archive not found: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new PackError('ARCHIVE_NOT_FOUND', `Not a regular file: ${filePath}`);
  }

  const buffer = await head(filePath);
  if (buffer.length < 8) {
    throw new PackError('ARCHIVE_CORRUPT', `File is too small to be an archive (${buffer.length} bytes): ${filePath}`);
  }

  let format = null;
  for (const sig of SIGNATURES) {
    if (sig.test(buffer)) { format = sig.format; break; }
  }

  // Plain (uncompressed) tar: "ustar" magic at offset 257
  if (!format && buffer.length > 262) {
    const magic = buffer.subarray(257, 262).toString('latin1');
    if (magic === 'ustar') format = FORMATS.TAR;
  }

  // Old tar archives without the magic string: fall back to extension.
  const ext = path.extname(filePath).toLowerCase();
  if (!format && EXT_FORMATS[ext]) {
    format = EXT_FORMATS[ext];
    // .tgz/.tar.gz/.tar.bz2 etc are compressed; the signature already told us
    // the compressor for gz/bz2/xz. A plain ".tar" extension with no ustar
    // magic is likely corrupt — validated later during extraction.
  }

  if (!format) {
    throw new PackError(
      'ARCHIVE_UNSUPPORTED',
      `Unsupported archive format (unknown signature): ${path.basename(filePath)}`,
      {
        hint: 'PACK supports: ZIP, RAR, 7Z, TAR, TAR.GZ/TGZ, TAR.BZ2/TBZ2, TAR.XZ/TXZ, GZ, BZ2, XZ.',
        details: { extension: ext || '(none)' }
      }
    );
  }

  const signatureMatch = SIGNATURES.some((s) => s.format === format && s.test(buffer))
    || (format === FORMATS.TAR && buffer.subarray(257, 262).toString('latin1') === 'ustar');

  return {
    format,
    formatLabel: FORMAT_LABELS[format],
    signatureMatch,
    extension: ext,
    sizeBytes: stat.size
  };
}

export const FORMAT_LABELS = {
  zip: 'ZIP',
  rar: 'RAR',
  '7z': '7Z',
  tar: 'TAR',
  gz: 'GZIP',
  bz2: 'BZIP2',
  xz: 'XZ'
};

/**
 * Resolve which extraction tools are available on this machine.
 * PACK prefers modern external tools and falls back to pure-JS extraction
 * where a format allows it.
 */
export function resolveTools() {
  const tools = {
    sevenz: commandExists('7z') ? '7z' : (commandExists('7za') ? '7za' : null),
    unzip: commandExists('unzip') ? 'unzip' : null,
    zip: commandExists('zip') ? 'zip' : null,
    unar: commandExists('unar') ? 'unar' : null,
    unrar: commandExists('unrar') ? 'unrar' : null,
    tar: commandExists('tar') ? 'tar' : null,
    xz: commandExists('xz') ? 'xz' : null,
    bzip2: commandExists('bzip2') ? 'bzip2' : null,
    gzip: commandExists('gzip') ? 'gzip' : null
  };
  return tools;
}

export const TOOL_HINTS = {
  sevenz: {
    label: '7-Zip (p7zip)',
    install: {
      linux: 'sudo apt install p7zip-full   (or: dnf install p7zip p7zip-plugins)',
      darwin: 'brew install p7zip',
      win32: 'winget install 7zip.7zip   (then ensure 7z.exe is on PATH)'
    }
  },
  unrar: {
    label: 'UnRAR',
    install: {
      linux: 'sudo apt install unrar-free   (or the non-free unrar package)',
      darwin: 'brew install rar',
      win32: 'Install WinRAR and add it to PATH'
    }
  },
  xz: {
    label: 'XZ Utils',
    install: {
      linux: 'sudo apt install xz-utils',
      darwin: 'brew install xz',
      win32: 'Install XZ for Windows and add it to PATH'
    }
  },
  bzip2: {
    label: 'bzip2',
    install: {
      linux: 'sudo apt install bzip2',
      darwin: 'brew install bzip2',
      win32: 'Install bzip2 for Windows and add it to PATH'
    }
  }
};

/**
 * Probe whether an archive is encrypted.
 * Returns 'encrypted' | 'plain' | 'unknown'.
 * Uses 7z metadata when available, yauzl ZIP flags for zip archives,
 * and otherwise reports unknown (resolved during extraction).
 */
export async function probeEncryption(filePath, info) {
  const tools = resolveTools();

  if (info.format === FORMATS.ZIP) {
    try {
      const { inspectZip } = await import('./zip-inspector.js');
      const zipInfo = await inspectZip(filePath);
      return zipInfo.encrypted ? 'encrypted' : 'plain';
    } catch {
      return 'unknown';
    }
  }

  if (tools.sevenz && [FORMATS.RAR, FORMATS.SEVENZ, FORMATS.ZIP].includes(info.format)) {
    const res = await run(tools.sevenz, ['l', '-slt', '-p', filePath], { timeoutMs: 60000 });
    if (res.stdout.toString().includes('Encrypted = +')) return 'encrypted';
    if (!res.ok && /password/i.test(res.stderr.toString())) return 'encrypted';
    if (res.ok) return 'plain';
    return 'unknown';
  }

  // RAR without 7z: unrar can list; encrypted headers typically error out.
  if (tools.unrar && info.format === FORMATS.RAR) {
    const res = await run(tools.unrar, ['lt', filePath], { timeoutMs: 60000 });
    if (res.ok) return 'plain';
    if (/password|encrypted/i.test(res.stderr.toString())) return 'encrypted';
    return 'unknown';
  }

  return 'unknown';
}

/** Guard against oversized source archives. */
export async function checkArchiveSize(filePath, limits) {
  const size = await fileSize(filePath);
  if (limits?.maxArchiveBytes && size > limits.maxArchiveBytes) {
    throw new PackError('ARCHIVE_TOO_LARGE',
      `Archive is larger than the configured maximum (${size} > ${limits.maxArchiveBytes} bytes)`,
      { hint: 'Raise limits.maxArchiveBytes in pack.config.json if this archive is legitimate.' });
  }
  return size;
}

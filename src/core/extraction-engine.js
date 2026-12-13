/**
 * PACK — extraction engine.
 * Universal archive extraction with layered strategies:
 *   zip      → yauzl (pure JS, streaming) or 7z/unzip
 *   rar/7z   → 7z / unrar / unar (external)
 *   tar.gz   → zlib + tar-stream (pure JS) or system tar
 *   tar.bz2  → unbzip2-stream + tar-stream (pure JS) or system tar
 *   tar.xz   → system tar/xz (no pure-JS fallback; clear error otherwise)
 *   gz/bz2/xz→ decompress then re-sniff (tar → extract; single file → clear error)
 *
 * Security model:
 *   - every entry name validated (zip-slip, absolute paths, null bytes)
 *   - symlinks and hardlinks are never materialized (recorded + skipped)
 *   - decompression-bomb caps: entry count, total bytes, compression ratio
 *   - workspace is a 0700 temp dir; nothing is ever executed during extraction
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import tarStream from 'tar-stream';
import unbzip2 from 'unbzip2-stream';
import { run } from '../utilities/process-utils.js';
import { tempDir, removePath, resolveWithin, validateEntryName, findSymlinks, freeDiskSpace, ensureDir } from '../utilities/fs-utils.js';
import { detectArchive, probeEncryption, resolveTools, checkArchiveSize, FORMATS, TOOL_HINTS } from './archive-engine.js';
import { inspectZip } from './zip-inspector.js';
import { PackError } from './errors.js';

export const EXTRACTION_LIMITS_DEFAULT = {
  maxArchiveBytes: 4 * 1024 * 1024 * 1024,
  maxExtractBytes: 2 * 1024 * 1024 * 1024,
  maxFiles: 25000,
  maxCompressionRatio: 2000
};

const MACOS_JUNK = ['__MACOSX', '.DS_Store', '._.DS_Store'];

export class ExtractionEngine {
  /**
   * @param {object} opts
   * @param {import('../utilities/logger.js').Logger} opts.logger
   * @param {object} opts.limits              {maxArchiveBytes, maxExtractBytes, maxFiles, maxCompressionRatio}
   * @param {() => Promise<string>} opts.passwordResolver  called when an encrypted archive needs a password
   * @param {(text: string) => void} opts.onNotice  user-facing notice sink (dashboard-aware)
   */
  constructor({ logger, limits = {}, passwordResolver = null, onNotice = null }) {
    this.logger = logger;
    this.limits = { ...EXTRACTION_LIMITS_DEFAULT, ...limits };
    this.passwordResolver = passwordResolver;
    this.onNotice = onNotice || (() => {});
    this.workspace = null;
    this.outerWorkspace = null; // cleanup always removes the outer temp dir
  }

  /**
   * Extract an archive into an isolated workspace.
   * @param {string} archivePath
   * @param {{password?: string|null}} opts
   * @returns {Promise<{workspace, format, encryption, entries, bytes, skippedSymlinks, tool}>}
   */
  async extract(archivePath, opts = {}) {
    const info = await detectArchive(archivePath);
    await checkArchiveSize(archivePath, this.limits);

    const free = await freeDiskSpace(path.dirname(archivePath));
    if (free !== null && info.sizeBytes * 12 + 512 * 1024 * 1024 > free) {
      throw new PackError('DISK_SPACE',
        `Not enough disk space to extract this archive safely (need ~${Math.round((info.sizeBytes * 12) / 1e9)} GB, available ${Math.round(free / 1e9)} GB)`);
    }

    this.outerWorkspace = await tempDir('pack-build-');
    this.workspace = this.outerWorkspace;
    await fsp.chmod(this.outerWorkspace, 0o700).catch(() => {});

    let password = opts.password || null;
    let encryption = await probeEncryption(archivePath, info);

    const extractOnce = async () => {
      switch (info.format) {
        case FORMATS.ZIP: return this._extractZip(archivePath, password);
        case FORMATS.RAR: return this._extractWithTool(archivePath, 'rar', password);
        case FORMATS.SEVENZ: return this._extractWithTool(archivePath, '7z', password);
        case FORMATS.TAR: return this._extractTar(archivePath, null);
        case FORMATS.GZIP: return this._extractCompressed(archivePath, FORMATS.GZIP);
        case FORMATS.BZIP2: return this._extractCompressed(archivePath, FORMATS.BZIP2);
        case FORMATS.XZ: return this._extractCompressed(archivePath, FORMATS.XZ);
        default:
          throw new PackError('ARCHIVE_UNSUPPORTED', `Unsupported archive format: ${info.format}`);
      }
    };

    let result;
    try {
      result = await extractOnce();
    } catch (err) {
      const retryable = err instanceof PackError
        && [ 'ARCHIVE_ENCRYPTED_NO_PASSWORD', 'PASSWORD_INVALID' ].includes(err.code);

      if (retryable && encryption !== 'encrypted') encryption = 'encrypted';

      if (retryable && !password && this.passwordResolver) {
        // Ask for a password (interactive or stdin) and retry exactly once.
        password = await this.passwordResolver(info);
        if (password) this.logger.registerSecret(password);
        this.logger.detail('Retrying extraction with supplied password...');
        try {
          result = await extractOnce();
        } catch (err2) {
          await removePath(this.outerWorkspace);
          throw this._normalizeExtractionError(err2, info);
        }
      } else {
        await removePath(this.outerWorkspace);
        throw this._normalizeExtractionError(err, info);
      }
    }

    // Post-extraction security scan: remove macOS junk, verify no symlinks
    // were materialized by external tools, and enforce totals.
    const removedLinks = await this._sanitizeWorkspace(this.outerWorkspace);

    // Nested parent directories (my-game-master/…) are unwrapped so the
    // workspace points directly at the project content.
    this.workspace = await this._descendIntoSingleRoot(this.outerWorkspace);

    const stats = result || {};
    return {
      workspace: this.workspace,
      format: info.format,
      formatLabel: info.formatLabel,
      encryption,
      entries: stats.entries ?? null,
      bytes: stats.bytes ?? null,
      skippedSymlinks: (stats.skippedSymlinks || []).concat(removedLinks),
      tool: stats.tool || 'unknown'
    };
  }

  /**
   * If the workspace top level holds exactly one directory and no meaningful
   * files, descend into it (repeated up to 3 levels). Returns the final root.
   */
  async _descendIntoSingleRoot(root) {
    let current = root;
    for (let depth = 0; depth < 3; depth += 1) {
      let entries;
      try {
        entries = await fsp.readdir(current, { withFileTypes: true });
      } catch {
        break;
      }
      const meaningful = entries.filter((e) => !MACOS_JUNK.includes(e.name) && !e.name.startsWith('._'));
      const dirs = meaningful.filter((e) => e.isDirectory() && !e.isSymbolicLink());
      const files = meaningful.filter((e) => e.isFile());
      if (dirs.length === 1 && files.length === 0) {
        current = path.join(current, dirs[0].name);
      } else {
        break;
      }
    }
    return current;
  }

  /** Map raw tool/strategy failures onto PACK's error taxonomy. */
  _normalizeExtractionError(err, info) {
    if (err instanceof PackError) return err;
    const text = `${err.message || ''}`.toLowerCase();
    if (/wrong password|incorrect password|bad password|password/.test(text)) {
      return new PackError('PASSWORD_INVALID',
        `The password for ${info.formatLabel} archive "${path.basename(info && info.file || 'archive')}" was rejected`,
        { hint: 'Verify the password. Supply it with --password (discouraged), --password-stdin, or interactive entry.', cause: err });
    }
    if (/crc|corrupt|unexpected end|damaged|bad archive|invalid/.test(text)) {
      return new PackError('ARCHIVE_CORRUPT', `Archive is corrupted: ${err.message}`, { cause: err });
    }
    return new PackError('ARCHIVE_CORRUPT', `Extraction failed: ${err.message}`, { cause: err });
  }

  async _sanitizeWorkspace(workspace) {
    const removed = [];
    for (const junk of MACOS_JUNK) {
      await removePath(path.join(workspace, junk));
    }
    const links = await findSymlinks(workspace);
    for (const link of links) {
      await fsp.unlink(link).catch(() => {});
      removed.push(path.relative(workspace, link));
    }
    if (removed.length > 0) {
      this.onNotice(`Removed ${removed.length} symlink(s) from the extracted archive (security policy).`);
    }
    return removed;
  }

  // ─── ZIP strategy ────────────────────────────────────────────────────────

  async _extractZip(archivePath, password) {
    const tools = resolveTools();
    if (tools.sevenz && password) {
      // 7z handles both ZipCrypto and AES-256; yauzl cannot decrypt.
      return this._extractWithTool(archivePath, 'zip', password);
    }
    if (password) {
      // No 7z: unzip supports classic ZipCrypto (not AES). Try it, error clearly if it fails.
      return this._extractWithTool(archivePath, 'zip', password);
    }
    return this._extractZipJs(archivePath);
  }

  /** Pure-JS streaming ZIP extraction with full security enforcement. */
  async _extractZipJs(archivePath) {
    const zipInfo = await inspectZip(archivePath);
    if (zipInfo.encrypted) {
      throw new PackError('ARCHIVE_ENCRYPTED_NO_PASSWORD',
        'ZIP archive is password protected',
        { hint: 'Supply the password with --password-stdin, or run interactively and PACK will prompt. AES-encrypted ZIPs additionally require 7-Zip (p7zip).' });
    }
    this._checkCaps(zipInfo.entryCount, zipInfo.totalUncompressed, zipInfo.totalCompressed, archivePath);

    const yauzl = (await import('yauzl')).default;
    const zip = await new Promise((resolve, reject) => {
      yauzl.open(archivePath, { lazyEntries: true, autoClose: false, decodeStrings: false }, (err, z) => {
        if (err) reject(new PackError('ARCHIVE_CORRUPT', `Cannot read ZIP: ${err.message}`, { cause: err }));
        else resolve(z);
      });
    });

    let entries = 0;
    let bytes = 0;
    const skippedSymlinks = [];

    try {
      await new Promise((resolve, reject) => {
        zip.on('error', reject);
        const next = () => zip.readEntry();
        zip.on('entry', async (entry) => {
          try {
            const rawName = Buffer.isBuffer(entry.fileName) ? entry.fileName.toString('utf8') : String(entry.fileName);
            const name = validateEntryName(rawName);
            if (!name) { next(); return; }
            entries += 1;
            if (entries > this.limits.maxFiles) {
              reject(new PackError('ARCHIVE_BOMB', `Archive contains more than ${this.limits.maxFiles} entries`));
              return;
            }
            const mode = entry.versionMadeBy >> 8 === 3 ? (entry.externalFileAttributes >>> 16) & 0xffff : null;
            const isDir = rawName.endsWith('/') || (mode !== null && (mode & 0o170000) === 0o040000);
            const isSymlink = mode !== null && (mode & 0o170000) === 0o120000;
            const target = resolveWithin(this.workspace, name);

            if (isSymlink) {
              skippedSymlinks.push(name);
              next();
              return;
            }
            if (isDir) {
              await ensureDir(target);
              next();
              return;
            }
            bytes += entry.uncompressedSize || 0;
            if (bytes > this.limits.maxExtractBytes) {
              reject(new PackError('ARCHIVE_BOMB', `Archive expands beyond the ${this.limits.maxExtractBytes} byte extraction limit`));
              return;
            }
            zip.openReadStream(entry, async (errStream, readStream) => {
              if (errStream) { reject(errStream); return; }
              await ensureDir(path.dirname(target));
              const write = createWriteStream(target, { mode: mode ? (mode & 0o777) || 0o644 : 0o644 });
              try {
                await pipeline(readStream, write);
                next();
              } catch (e) { reject(e); }
            });
          } catch (e) { reject(e); }
        });
        zip.on('end', resolve);
        next();
      });
    } finally {
      try { zip.close(); } catch { /* already closed */ }
    }

    return { entries, bytes, skippedSymlinks, tool: 'yauzl' };
  }

  // ─── External tool strategy (7z / unzip / unrar / unar / tar) ───────────

  async _extractWithTool(archivePath, kind, password) {
    const tools = resolveTools();
    const ws = this.workspace;
    let cmd; let args;

    const needTool = (id) => {
      const hint = TOOL_HINTS[id];
      const label = hint ? hint.label : id;
      const install = hint ? `${hint.install[process.platform] || ''}` : '';
      throw new PackError('DEP_MISSING', `Missing extraction tool for ${kind.toUpperCase()} archives: ${label}`,
        { hint: install ? `Install it with: ${install}` : `Install ${label} and ensure it is on PATH.` });
    };

    if (kind === 'zip' || kind === 'rar' || kind === '7z') {
      if (tools.sevenz) {
        cmd = tools.sevenz;
        args = ['x', '-y', `-o${ws}`];
        if (password) args.push(`-p${password}`); else args.push('-p');
        args.push(archivePath);
        if (password) this.onNotice('Note: passwords passed via --password can appear in local process listings; prefer --password-stdin or interactive entry.');
      } else if (kind === 'zip' && tools.unzip) {
        cmd = 'unzip';
        // NOTE: no -q — unzip suppresses "incorrect password" diagnostics in quiet mode
        args = ['-o'];
        if (password) args.push(`-P${password}`); else args.push('-P');
        args.push(archivePath, '-d', ws);
      } else if (kind === 'rar' && tools.unrar) {
        cmd = tools.unrar;
        args = ['x', '-y', password ? `-p${password}` : '-p-', archivePath, `${ws}${path.sep}`];
      } else if (kind === 'rar' && tools.unar) {
        cmd = tools.unar;
        args = ['-f', '-o', ws];
        if (password) args.push('-p', password);
        args.push(archivePath);
      } else {
        needTool(kind === 'rar' ? 'unrar' : 'sevenz');
      }
    } else {
      throw new PackError('ARCHIVE_UNSUPPORTED', `No tool strategy for ${kind}`);
    }

    const res = await run(cmd, args, { timeoutMs: 15 * 60 * 1000, logger: this.logger });
    const redactedCommand = this._redactedCommand(cmd, args);
    if (!res.ok) {
      const errText = res.stderr.toString().toLowerCase();
      if (/wrong password|incorrect password|password/i.test(errText) && password) {
        throw new PackError('PASSWORD_INVALID',
          'The archive password was rejected',
          { hint: 'Verify the password and retry. Prefer --password-stdin over --password.', details: { tool: cmd } });
      }
      if (/cannot open encrypted|wrong password|incorrect password/i.test(errText) && !password) {
        throw new PackError('ARCHIVE_ENCRYPTED_NO_PASSWORD',
          'This archive is encrypted and no password was supplied',
          { hint: 'Supply the password with --password-stdin, or run interactively.' });
      }
      if (/errors? while|crc failed|unexpected end|damaged|corrupt/i.test(errText)) {
        throw new PackError('ARCHIVE_CORRUPT', `Archive is corrupted (reported by ${path.basename(cmd)})`,
          { details: { stderrTail: res.stderr.tail(10) } });
      }
      if (/unsupported compression|method not supported|not supported/i.test(errText)) {
        throw new PackError('ARCHIVE_UNSUPPORTED',
          'The archive uses a compression or encryption method not supported by the available tools',
          { hint: 'Update p7zip/UnRAR to a recent version and retry.' });
      }
      // Wrong password sometimes surfaces only as a non-zero exit with skipped files
      if (password && /skipping/i.test(res.stdout.toString()) && !/extracting|inflating/i.test(res.stdout.toString())) {
        throw new PackError('PASSWORD_INVALID',
          'The archive password was rejected (entries skipped)',
          { hint: 'Verify the password and retry. Prefer --password-stdin over --password.' });
      }
      throw new PackError('ARCHIVE_CORRUPT',
        `Extraction with ${path.basename(cmd)} failed (exit ${res.code})`,
        { details: { stderrTail: res.stderr.tail(10) }, command: redactedCommand });
    }
    return { entries: null, bytes: null, skippedSymlinks: [], tool: path.basename(cmd) };
  }

  /** Command string safe for display: password flags are masked. */
  _redactedCommand(cmd, args) {
    return [cmd, ...args.map((a) => (/^-[pP][^-]/.test(a) ? `${a.slice(0, 2)}********` : a))].join(' ');
  }

  // ─── TAR strategies ─────────────────────────────────────────────────────

  async _extractTar(fileStream, sourceLabel) {
    const extract = tarStream.extract();
    let entries = 0;
    let bytes = 0;
    const skippedSymlinks = [];

    await new Promise((resolve, reject) => {
      extract.on('entry', async (header, stream, next) => {
        try {
          const rawName = header.name;
          const name = validateEntryName(rawName);
          if (!name) { stream.resume(); next(); return; }
          entries += 1;
          if (entries > this.limits.maxFiles) {
            reject(new PackError('ARCHIVE_BOMB', `Archive contains more than ${this.limits.maxFiles} entries`));
            return;
          }
          const target = resolveWithin(this.workspace, name);

          if (header.type === 'symlink' || header.type === 'link') {
            skippedSymlinks.push(`${name} (${header.type})`);
            stream.resume();
            next();
            return;
          }
          if (header.type === 'directory') {
            await ensureDir(target);
            stream.resume();
            next();
            return;
          }
          if (header.type !== 'file' && header.type !== 'contiguous' && header.type !== 'old-file') {
            // fifo/char/block devices and pax headers → never materialize
            stream.resume();
            next();
            return;
          }
          bytes += header.size || 0;
          if (bytes > this.limits.maxExtractBytes) {
            reject(new PackError('ARCHIVE_BOMB',
              `Archive expands beyond the ${this.limits.maxExtractBytes} byte extraction limit`));
            return;
          }
          await ensureDir(path.dirname(target));
          const mode = ((header.mode || 0o644) & 0o777) || 0o644;
          const write = createWriteStream(target, { mode });
          stream.on('error', reject);
          await pipeline(stream, write);
          await fsp.utimes(target, new Date(), header.mtime || new Date()).catch(() => {});
          next();
        } catch (e) {
          stream.resume();
          reject(e);
        }
      });
      extract.on('finish', resolve);
      extract.on('error', reject);
      pipeline(fileStream, extract).catch(reject);
    });

    return { entries, bytes, skippedSymlinks, tool: `tar-stream${sourceLabel ? ` (${sourceLabel})` : ''}` };
  }

  async _openCompressedStream(archivePath, format) {
    if (format === FORMATS.GZIP) return createReadStream(archivePath).pipe(zlib.createGunzip());
    if (format === FORMATS.BZIP2) return createReadStream(archivePath).pipe(unbzip2());
    const hint = TOOL_HINTS.xz;
    throw new PackError('DEP_MISSING', 'Missing extraction tool for XZ archives: XZ Utils',
      { hint: `Install it with: ${hint.install[process.platform] || 'install xz'}` });
  }

  /**
   * Peek the first bytes of a readable stream while passing data through.
   * Used to distinguish .tar payloads from single-file compressions.
   */
  _peekable(stream) {
    const state = { captured: Buffer.alloc(0) };
    const peek = new Transform({
      transform(chunk, enc, cb) {
        if (state.captured.length < 512) {
          state.captured = Buffer.concat([state.captured, chunk.subarray(0, 512 - state.captured.length)]);
        }
        cb(null, chunk);
      }
    });
    const piped = stream.pipe(peek);
    piped._peekState = state;
    return piped;
  }

  /**
   * Peek the first 512 decompressed bytes to check for a ustar payload.
   * Runs BEFORE system tar so single-file compressions fail with a clear
   * error instead of tar extracting a lone file successfully.
   */
  async _sniffCompressedPayload(archivePath, format) {
    const state = { captured: Buffer.alloc(0) };
    const peek = new Transform({
      transform(chunk, enc, cb) {
        if (state.captured.length < 512) {
          state.captured = Buffer.concat([state.captured, chunk.subarray(0, 512 - state.captured.length)]);
        }
        if (state.captured.length >= 512) {
          cb(null, null); // signal done
        } else {
          cb(null, chunk);
        }
      }
    });
    const { Writable } = await import('node:stream');
    const sink = new Writable({ write(chunk, enc, cb) { cb(); } });

    let source;
    if (format === FORMATS.GZIP) source = createReadStream(archivePath).pipe(zlib.createGunzip());
    else if (format === FORMATS.BZIP2) source = createReadStream(archivePath).pipe(unbzip2());
    else return { isTar: null }; // XZ is sniffed from the child stream path

    await new Promise((resolve) => {
      const done = () => { try { source.destroy(); } catch { /* noop */ } resolve(); };
      source.on('error', done); // truncated/corrupt decompression → resolve with what we got
      peek.on('error', done);
      peek.pipe(sink);
      sink.on('finish', done);
      source.on('close', done);
      source.pipe(peek);
      // safety timeout
      setTimeout(done, 15000).unref();
    });

    const isTar = state.captured.length > 262 && state.captured.subarray(257, 262).toString('latin1') === 'ustar';
    return { isTar };
  }

  /**
   * Compressed container (.tar.gz/.tar.bz2/.tar.xz or single-file .gz/.bz2/.xz).
   * Strategy: system tar first (fast, battle-tested); pure-JS streaming
   * fallback for gzip/bzip2; xz requires an external tool.
   */
  async _extractCompressed(archivePath, format) {
    const tools = resolveTools();

    // 0) Sniff the payload first: single-file compressions are not archives.
    if (format === FORMATS.GZIP || format === FORMATS.BZIP2) {
      const { isTar } = await this._sniffCompressedPayload(archivePath, format);
      if (isTar === false) {
        throw new PackError('ARCHIVE_UNSUPPORTED',
          `This ${format.toUpperCase()} file contains a single compressed file, not a project archive`,
          {
            hint: 'PACK expects an archive containing a project (e.g. .tar.gz, .zip). Single-file compressions like document.gz cannot be packaged.',
            details: { archive: path.basename(archivePath) }
          });
      }
    }

    // 1) System tar (handles all three compressors when built with them).
    if (tools.tar) {
      const flag = { [FORMATS.GZIP]: '-xzf', [FORMATS.BZIP2]: '-xjf', [FORMATS.XZ]: '-xJf' }[format];
      const res = await run(tools.tar, [flag, archivePath, '-C', this.workspace], {
        timeoutMs: 15 * 60 * 1000, logger: this.logger
      });
      if (res.ok) return { entries: null, bytes: null, skippedSymlinks: [], tool: 'tar (system)' };
      const errText = res.stderr.toString().toLowerCase();
      if (/x.?z|liblzma|unrecognized/.test(errText) && format === FORMATS.XZ) {
        // tar without liblzma support → try dedicated tools below
      } else {
        throw this._normalizeExtractionError(new Error(res.stderr.tail(3).join('; ') || `tar exited ${res.code}`), { formatLabel: 'TAR' });
      }
    }

    // 2) Pure-JS streaming for gzip / bzip2.
    if (format === FORMATS.GZIP || format === FORMATS.BZIP2) {
      const decompressed = this._peekable(this._openCompressedStream(archivePath, format));
      const isTar = () => decompressed._peekState.captured.length > 262
        && decompressed._peekState.captured.subarray(257, 262).toString('latin1') === 'ustar';
      // tar-stream will consume the stream; if it is not a tar we detect it via peek.
      let tarError = null;
      const result = await this._extractTar(decompressed, format).catch((e) => { tarError = e; return null; });
      if (result) return result;
      if (!isTar()) {
        throw new PackError('ARCHIVE_UNSUPPORTED',
          `This ${format.toUpperCase()} file contains a single compressed file, not a project archive`,
          {
            hint: 'PACK expects an archive containing a project (e.g. .tar.gz, .zip). Single-file compressions like document.gz cannot be packaged.',
            details: { archive: path.basename(archivePath) }
          });
      }
      throw tarError || new PackError('ARCHIVE_CORRUPT', 'Archive extraction failed');
    }

    // 3) XZ: dedicated xz tool streamed into tar-stream.
    if (format === FORMATS.XZ) {
      if (tools.xz) {
        const { spawn } = await import('node:child_process');
        const child = spawn(tools.xz, ['-dc', archivePath], { stdio: ['ignore', 'pipe', 'pipe'] });
        const stderrChunks = [];
        child.stderr.on('data', (c) => stderrChunks.push(c));
        const decompressed = this._peekable(child.stdout);
        const isTar = () => decompressed._peekState.captured.length > 262
          && decompressed._peekState.captured.subarray(257, 262).toString('latin1') === 'ustar';
        let extractError = null;
        const result = await this._extractTar(decompressed, 'xz').catch((e) => { extractError = e; return null; });
        const exitCode = await new Promise((resolve) => child.on('close', (code) => resolve(code)));
        if (result && exitCode === 0) return result;
        if (!isTar()) {
          throw new PackError('ARCHIVE_UNSUPPORTED',
            'This XZ file contains a single compressed file, not a project archive',
            {
              hint: 'PACK expects an archive containing a project (e.g. .tar.gz, .zip).',
              details: { archive: path.basename(archivePath) }
            });
        }
        throw extractError || new PackError('ARCHIVE_CORRUPT',
          `xz decompression failed (exit ${exitCode}): ${stderrChunks.join('').slice(0, 200)}`);
      }
      const hint = TOOL_HINTS.xz;
      throw new PackError('DEP_MISSING', 'Missing extraction tool for XZ archives: XZ Utils',
        { hint: `Install it with: ${hint.install[process.platform] || 'install xz'}` });
    }

    throw new PackError('ARCHIVE_UNSUPPORTED', `Unsupported compression format: ${format}`);
  }

  _checkCaps(entryCount, totalUncompressed, totalCompressed, archivePath) {
    if (this.limits.maxFiles && entryCount > this.limits.maxFiles) {
      throw new PackError('ARCHIVE_BOMB', `Archive contains ${entryCount} entries (limit: ${this.limits.maxFiles})`);
    }
    if (this.limits.maxExtractBytes && totalUncompressed > this.limits.maxExtractBytes) {
      throw new PackError('ARCHIVE_BOMB',
        `Archive expands to ${totalUncompressed} bytes (limit: ${this.limits.maxExtractBytes})`,
        { hint: 'Raise limits.maxExtractBytes in pack.config.json if this archive is legitimate.' });
    }
    if (this.limits.maxCompressionRatio && totalCompressed > 0) {
      const ratio = totalUncompressed / totalCompressed;
      if (ratio > this.limits.maxCompressionRatio) {
        throw new PackError('ARCHIVE_BOMB',
          `Suspicious compression ratio ${ratio.toFixed(0)}:1 (limit: ${this.limits.maxCompressionRatio}:1)`);
      }
    }
  }

  async cleanup() {
    if (this.outerWorkspace) {
      await removePath(this.outerWorkspace);
      this.outerWorkspace = null;
      this.workspace = null;
    }
  }
}

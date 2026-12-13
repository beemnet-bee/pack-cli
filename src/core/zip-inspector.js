/**
 * PACK — ZIP inspector.
 * Two-pass yauzl scan: pass 1 reads the central directory (entry names,
 * sizes, encryption flags, unix modes) for security decisions; callers then
 * extract with the right strategy. Fully streaming, no full-file load.
 */
import yauzl from 'yauzl';
import { PackError } from './errors.js';

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: false, decodeStrings: false }, (err, zip) => {
      if (err) return reject(err);
      resolve(zip);
    });
  });
}

const closeZip = (zip) => new Promise((resolve) => {
  try { zip.close(); } catch { /* already closed */ }
  resolve();
});

/**
 * @returns {Promise<{
 *   entries: Array<{fileName, uncompressedSize, compressedSize, encrypted, isDir, mode?, unix?}>,
 *   entryCount, totalUncompressed, totalCompressed, encrypted, hasSymlinks, comment
 * }>}
 */
export async function inspectZip(zipPath) {
  let zip;
  try {
    zip = await openZip(zipPath);
  } catch (err) {
    throw new PackError('ARCHIVE_CORRUPT', `Cannot read ZIP archive: ${err.message}`, { cause: err });
  }

  const entries = [];
  let totalUncompressed = 0;
  let totalCompressed = 0;
  let encrypted = false;
  let hasSymlinks = false;

  try {
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      const readNext = () => {
        zip.readEntry();
      };
      zip.on('entry', (entry) => {
        const name = Buffer.isBuffer(entry.fileName) ? entry.fileName.toString('utf8') : String(entry.fileName);
        const isDir = name.endsWith('/');
        const bitFlag = entry.generalPurposeBitFlag || 0;
        const entryEncrypted = (bitFlag & 0x1) !== 0;
        let mode;
        let unix = false;
        if ((entry.versionMadeBy >> 8) === 3) { // host OS = unix
          unix = true;
          mode = (entry.externalFileAttributes >>> 16) & 0xffff;
        }
        const isSymlink = unix && (mode & 0o170000) === 0o120000;
        if (entryEncrypted) encrypted = true;
        if (isSymlink) hasSymlinks = true;
        totalUncompressed += entry.uncompressedSize || 0;
        totalCompressed += entry.compressedSize || 0;
        entries.push({
          fileName: name,
          uncompressedSize: entry.uncompressedSize || 0,
          compressedSize: entry.compressedSize || 0,
          encrypted: entryEncrypted,
          isDir,
          isSymlink,
          mode,
          unix
        });
        readNext();
      });
      zip.on('end', resolve);
      zip.on('error', reject);
      readNext();
    });
  } catch (err) {
    await closeZip(zip);
    throw new PackError('ARCHIVE_CORRUPT', `ZIP archive is corrupted or unreadable: ${err.message}`, { cause: err });
  }

  await closeZip(zip);
  return {
    entries,
    entryCount: entries.length,
    totalUncompressed,
    totalCompressed,
    encrypted,
    hasSymlinks,
    comment: zip.comment || ''
  };
}

/**
 * PACK — build command implementation.
 */
import path from 'node:path';
import fsp from 'node:fs/promises';
import { showBanner } from '../terminal/banner.js';
import { theme } from '../terminal/theme.js';
import { Logger } from '../../utilities/logger.js';
import { BuildEngine } from '../../core/build-engine.js';
import { normalizeTarget } from '../../adapters/index.js';
import { requireExistingPath } from '../../utilities/validation.js';
import { PackError } from '../../core/errors.js';
import { cacheDir } from '../../core/dependency-manager.js';
import { ensureDir } from '../../utilities/fs-utils.js';

function readPasswordFromStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data.replace(/\r?\n$/, '')));
    // If stdin is a TTY and no data is piped, do not hang forever.
    if (process.stdin.isTTY) {
      setTimeout(() => resolve(data || null), 50);
    }
  });
}

export async function buildCommand({ archivePath, target, options, program }) {
  const flags = { ...options };
  const targetInfo = normalizeTarget(target);
  const logger = new Logger({ verbose: !!flags.verbose });

  // Banner (animated on TTY)
  await showBanner({
    version: '1.0.0',
    target: targetInfo.id,
    subtitle: `${path.basename(archivePath)}  ${theme.symbols.arrow}  ${targetInfo.label}`
  });

  // Password handling: stdin > flag > interactive (engine resolves later)
  if (flags.passwordStdin) {
    flags.password = await readPasswordFromStdin();
    if (!flags.password) {
      throw new PackError('INPUT_INVALID',
        '--password-stdin was given but no password was piped to stdin',
        { hint: 'Example:  echo "$ARCHIVE_PASS" | pack build ./app.zip apk --password-stdin' });
    }
    logger.registerSecret(flags.password);
  } else if (flags.password) {
    logger.registerSecret(flags.password);
    logger.info(theme.dim('Warning: passwords passed as CLI arguments may be visible in local process listings. Prefer --password-stdin or interactive entry.'));
  }

  // Validate archive path up front (fast, clear errors)
  const resolvedArchive = requireExistingPath(archivePath, 'archive');
  const stat = await fsp.stat(resolvedArchive);
  if (!stat.isFile()) {
    throw new PackError('ARCHIVE_NOT_FOUND', `Not a regular file: ${archivePath}`);
  }

  // Persistent build log (kept in the cache; cleaned by `pack cache --clean`)
  const logBase = path.join(cacheDir(), 'logs');
  await ensureDir(logBase);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logFile = path.join(logBase, `${stamp}-${targetInfo.id}.log`);
  logger.attachLogFile(logFile);
  logger.detail(`PACK build starting — log: ${logFile}`);

  flags.archive = resolvedArchive;

  const engine = new BuildEngine({ logger, flags });
  await engine.build({
    archivePath: resolvedArchive,
    targetId: targetInfo.id,
    flags
  });
  logger.close();
}

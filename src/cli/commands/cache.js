/**
 * PACK — cache command.
 */
import { showBanner } from '../terminal/banner.js';
import theme from '../terminal/theme.js';
import { cacheDir, cleanCache } from '../../core/dependency-manager.js';
import { dirSize, formatBytes } from '../../utilities/fs-utils.js';

export async function cacheCommand({ options }) {
  await showBanner({ version: '1.0.0', target: 'CACHE' });

  if (options.path) {
    process.stdout.write(`\n  ${theme.label('Cache location')}  ${theme.path(cacheDir())}\n\n`);
    return;
  }

  if (options.clean) {
    const before = await dirSize(cacheDir()).catch(() => 0);
    await cleanCache();
    process.stdout.write(`\n  ${theme.success(theme.symbols.ok + ' Cache cleared')}  ${theme.dim(`(freed ${formatBytes(before)})`)}\n`);
    process.stdout.write(theme.dim(`  Cache location: ${cacheDir()}\n\n`));
    return;
  }

  const size = await dirSize(cacheDir()).catch(() => 0);
  process.stdout.write(`\n  ${theme.label('Cache location')}  ${theme.path(cacheDir())}\n`);
  process.stdout.write(`  ${theme.label('Cache size')}      ${theme.value(formatBytes(size))}\n`);
  process.stdout.write(theme.dim('\n  Usage: pack cache --clean | pack cache --path\n\n'));
}

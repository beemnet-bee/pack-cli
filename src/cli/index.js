/**
 * PACK — CLI wiring (Commander).
 */
import { Command } from 'commander';
import { createRequire } from 'node:module';
import { showBanner } from './terminal/banner.js';
import { caps } from './terminal/theme.js';
import { Logger } from '../utilities/logger.js';
import { PackError } from '../core/errors.js';

const require = createRequire(import.meta.url);
const pkg = require('../../package.json');

const program = new Command();

program
  .name('pack')
  .description('PACK — Universal application packaging engine.\nConvert any supported project archive into any supported output format.')
  .version(pkg.version, '-v, --version', 'show PACK version')
  .helpOption('-h, --help', 'show help');

// ─── build ────────────────────────────────────────────────────────────────
program
  .command('build <archive-path> <target>')
  .description('Build an application deliverable from a project archive')
  .option('--name <name>', 'application display name')
  .option('--id <app-id>', 'application identifier (e.g. com.example.game)')
  .option('--output <path>', 'output file or directory (default: beside the archive)')
  .option('--password <password>', 'archive password (prefer --password-stdin or interactive entry)')
  .option('--password-stdin', 'read the archive password from stdin (recommended for scripts)', false)
  .option('--icon <path>', 'custom application icon (min 512x512 PNG; default: automatic favicon detection)')
  .option('--project <path>', 'project root inside the archive when multiple projects exist')
  .option('--clean', 'remove an existing output file instead of creating a numbered variant', false)
  .option('--release', 'release build (requires signing configuration for Android/iOS)', false)
  .option('--keystore <path>', 'keystore for Android release builds')
  .option('--store-password <pw>', 'keystore password (prefer interactive entry)')
  .option('--key-alias <alias>', 'key alias for Android release signing')
  .option('--key-password <pw>', 'key password (prefer interactive entry)')
  .option('--team-id <team>', 'Apple Developer Team ID for iOS builds')
  .option('--export-method <method>', 'iOS export method (app-store-connect, ad-hoc, development, enterprise)')
  .option('--variant <variant>', 'desktop bundle variant (portable|nsis|msi / appimage|deb|rpm / dmg|pkg|app)')
  .option('--offline', 'install dependencies offline (from cache) where possible', false)
  .option('--ignore-scripts', 'run npm installs with --ignore-scripts (restricted execution mode)', false)
  .option('--report', 'write a JSON build report next to the deliverable', false)
  .option('--keep-workspace', 'preserve the temporary workspace for debugging', false)
  .option('--verbose', 'stream full build output live', false)
  .option('--yes', 'accept defaults non-interactively (best project root, no prompts)', false)
  .action(async (archivePath, target, options, command) => {
    const { buildCommand } = await import('./commands/build.js');
    await buildCommand({ archivePath, target, options, program });
  });

// ─── info ─────────────────────────────────────────────────────────────────
program
  .command('info <archive-path>')
  .description('Analyze an archive: format, encryption, framework, targets, dependencies')
  .option('--password <password>', 'archive password')
  .option('--password-stdin', 'read the archive password from stdin', false)
  .option('--project <path>', 'project root inside the archive')
  .option('--verbose', 'show detailed output', false)
  .action(async (archivePath, options) => {
    const { infoCommand } = await import('./commands/info.js');
    await infoCommand({ archivePath, options });
  });

// ─── targets ──────────────────────────────────────────────────────────────
program
  .command('targets')
  .description('List supported output targets, their requirements and availability')
  .action(async () => {
    const { targetsCommand } = await import('./commands/targets.js');
    await targetsCommand();
  });

// ─── doctor ───────────────────────────────────────────────────────────────
program
  .command('doctor')
  .description('Diagnose system dependencies for every supported target')
  .option('--target <target>', 'only diagnose a specific target (apk, windows, ...)')
  .action(async (options) => {
    const { doctorCommand } = await import('./commands/doctor.js');
    await doctorCommand({ options });
  });

// ─── config ───────────────────────────────────────────────────────────────
program
  .command('config')
  .description('Show, validate or create pack.config.json')
  .option('--init', 'create a pack.config.json template in the current directory', false)
  .option('--path', 'print the config file search paths', false)
  .action(async (options) => {
    const { configCommand } = await import('./commands/config.js');
    await configCommand({ options });
  });

// ─── cache ────────────────────────────────────────────────────────────────
program
  .command('cache')
  .description('Manage the PACK cache')
  .option('--clean', 'clear cached dependencies and workspaces', false)
  .option('--path', 'print the cache location', false)
  .action(async (options) => {
    const { cacheCommand } = await import('./commands/cache.js');
    await cacheCommand({ options });
  });

// ─── default help shows the banner ───────────────────────────────────────
program.hook('preAction', async () => {
  // no-op placeholder for future global setup
});

export async function runCli() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    await showBanner({ version: pkg.version });
    program.outputHelp();
    process.stdout.write('\n');
    return;
  }

  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    const logger = new Logger({ verbose: false });
    if (err instanceof PackError) {
      process.stderr.write(`pack: ${err.message}\n`);
      if (err.hint) process.stderr.write(`hint: ${err.hint}\n`);
      process.exitCode = 1;
    } else if (err && err.code === 'commander.unknownCommand') {
      process.stderr.write(`pack: unknown command\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(`pack: ${err.message || err}\n`);
      if (process.env.PACK_DEBUG) process.stderr.write(err.stack || '');
      process.exitCode = 1;
    }
  }
}

runCli().catch((err) => {
  process.stderr.write(`pack: ${err.message || err}\n`);
  process.exit(1);
});

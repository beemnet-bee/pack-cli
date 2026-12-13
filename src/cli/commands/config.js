/**
 * PACK — config command.
 */
import path from 'node:path';
import fsp from 'node:fs/promises';
import { showBanner } from '../terminal/banner.js';
import theme, { caps } from '../terminal/theme.js';
import { resolveConfig, CONFIG_FILENAME, templateConfig } from '../../config/loader.js';
import { renderInfoPanel } from '../terminal/summary.js';
import boxen from 'boxen';

function mask(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export async function configCommand({ options }) {
  await showBanner({ version: '1.0.0', target: 'CONFIG' });

  if (options.init) {
    const target = path.join(process.cwd(), CONFIG_FILENAME);
    try {
      await fsp.access(target);
      process.stdout.write(theme.warn(`\n${CONFIG_FILENAME} already exists at ${target} — nothing written.\n`));
      return;
    } catch { /* free to create */ }
    await fsp.writeFile(target, JSON.stringify(templateConfig(), null, 2) + '\n', 'utf8');
    process.stdout.write(theme.success(`\n${theme.symbols.ok} Created ${target}\n`));
    process.stdout.write(theme.dim('Edit it to set your app name, ID and default target. CLI flags always override config values.\n'));
    return;
  }

  const config = await resolveConfig({ cwd: process.cwd(), flags: {} });

  if (options.path) {
    const sources = config._sources.length ? config._sources : ['(no pack.config.json found — using defaults)'];
    process.stdout.write(boxen([
      theme.gradient('CONFIG SEARCH PATHS'),
      '',
      ...sources.map((s) => `  ${theme.symbols.dot} ${s}`),
      '',
      theme.dim(`Defaults live in the pack-cli package (src/config/defaults.js).`),
      theme.dim(`Create one here:  pack config --init`)
    ].join('\n'), {
      padding: 1, margin: { top: 1, bottom: 1, left: 2, right: 2 },
      borderStyle: 'round', borderColor: caps.color ? 'cyan' : undefined
    }));
    return;
  }

  process.stdout.write(renderInfoPanel('RESOLVED CONFIGURATION', [
    ['name', mask(config.name)],
    ['appId', mask(config.appId)],
    ['defaultTarget', mask(config.defaultTarget)],
    ['icon', mask(config.icon)],
    ['output', mask(config.output)],
    ['cleanAfterBuild', mask(config.cleanAfterBuild)],
    ['targets.android', JSON.stringify(config.targets.android)],
    ['limits.maxExtractBytes', mask(config.limits.maxExtractBytes)],
    ['sources', config._sources.join(', ') || 'defaults only']
  ]));
}

/**
 * PACK — targets command.
 */
import boxen from 'boxen';
import { showBanner } from '../terminal/banner.js';
import theme, { caps } from '../terminal/theme.js';
import { targetCatalogue } from '../../adapters/index.js';
import { TARGET_REQUIREMENTS, targetReadiness, checkLabel } from '../../core/dependency-manager.js';

export async function targetsCommand() {
  await showBanner({ version: '1.0.0', target: 'TARGETS' });

  const catalogue = targetCatalogue();
  const rows = [];
  for (const entry of catalogue) {
    const req = TARGET_REQUIREMENTS[entry.id];
    const readiness = await targetReadiness(entry.id);
    const status = readiness.ready ? theme.successText('READY') : theme.warn('NEEDS SETUP');
    const checks = req.checks.length ? req.checks.map(checkLabel).join(', ') : 'node/npm only';
    rows.push(
      `  ${theme.value(entry.id.padEnd(9))} ${status}  ${theme.dim(checks)}`,
      `  ${' '.repeat(9)} ${theme.dim(entry.variants && entry.variants.length > 1 ? `variants: ${entry.variants.join(', ')} (default: ${entry.defaultVariant})` : entry.label)}`
    );
    if (!readiness.ready && readiness.missing[0]) {
      rows.push(`  ${' '.repeat(9)} ${theme.dim('missing: ' + readiness.missing.map((m) => m.label).join(', '))}`);
    }
  }

  const content = [
    theme.gradient('SUPPORTED OUTPUT TARGETS'),
    '',
    ...rows,
    '',
    theme.dim('Usage:  pack build ./your-project.zip <target>'),
    theme.dim('Detect-then-build: PACK inspects the archive before choosing a pipeline.'),
    theme.dim('Platforms: Android (apk/aab) builds on any OS with the SDK; iOS requires macOS + Xcode;'),
    theme.dim('Windows EXE cross-builds from Linux/macOS; macOS DMG requires macOS; Linux bundles require Linux.')
  ].join('\n');

  process.stdout.write(boxen(content, {
    padding: 1,
    margin: { top: 1, bottom: 1, left: 2, right: 2 },
    borderStyle: 'round',
    borderColor: caps.color ? 'magenta' : undefined
  }));
}

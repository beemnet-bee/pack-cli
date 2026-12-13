/**
 * PACK — doctor command.
 */
import { showBanner } from '../terminal/banner.js';
import theme, { caps } from '../terminal/theme.js';
import { diagnose, checkLabel, TARGET_REQUIREMENTS, targetReadiness } from '../../core/dependency-manager.js';
import { normalizeTarget } from '../../adapters/index.js';
import boxen from 'boxen';

export async function doctorCommand({ options }) {
  await showBanner({ version: '1.0.0', target: 'DIAGNOSTICS' });

  let scope = null;
  let scopeTarget = null;
  if (options.target) {
    scopeTarget = normalizeTarget(options.target);
    const req = TARGET_REQUIREMENTS[scopeTarget.id];
    scope = ['node', 'npm', 'git', ...req.checks, '7z', 'unzip', 'unrar', 'tar', 'xz', 'bzip2'];
  }

  const results = await diagnose(scope);
  const lines = [theme.gradient('PACK SYSTEM DIAGNOSTICS'), ''];

  for (const [id, r] of Object.entries(results)) {
    const status = r.ok ? theme.successText('INSTALLED') : theme.errorText('NOT AVAILABLE');
    const version = r.version ? theme.dim(` (${String(r.version).split('\n')[0].slice(0, 40)})`) : '';
    lines.push(`  ${checkLabel(id).padEnd(24)}${status}${version}`);
    if (!r.ok && r.hint) {
      lines.push(theme.dim(`      ${String(r.hint).replace(/\n/g, '\n      ')}`));
    }
  }

  // Per-target readiness
  lines.push('');
  lines.push(theme.label('  Target readiness'));
  lines.push('');
  const reqs = TARGET_REQUIREMENTS;
  for (const [targetId, req] of Object.entries(reqs)) {
    if (!req.platforms.includes(process.platform)) {
      lines.push(`  ${targetId.toUpperCase().padEnd(16)}${theme.dim('unavailable on ' + process.platform)}`);
      continue;
    }
    const readiness = await targetReadiness(targetId);
    const status = readiness.ready ? theme.successText('READY') : theme.errorText('NOT AVAILABLE');
    lines.push(`  ${targetId.toUpperCase().padEnd(16)}${status}`);
    if (!readiness.ready) {
      lines.push(theme.dim(`      missing: ${readiness.missing.map((m) => m.label).join(', ')}`));
    }
  }

  lines.push('');
  lines.push(theme.dim('  Tip: PACK only needs the dependencies for the target you are building.'));
  lines.push(theme.dim('  Run: pack doctor --target apk   to scope diagnostics to one target.'));

  process.stdout.write(boxen(lines.join('\n'), {
    padding: 1,
    margin: { top: 1, bottom: 1, left: 2, right: 2 },
    borderStyle: 'round',
    borderColor: caps.color ? 'cyan' : undefined
  }));
}

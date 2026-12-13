/**
 * PACK — success & failure summary panels.
 * Success: gradient headline, artifact summary, timing, next steps.
 * Failure: step, command, reason, fix, output tail, log path.
 */
import boxen from 'boxen';
import theme, { caps } from './theme.js';
import { formatBytes } from '../../utilities/fs-utils.js';
import { formatElapsed } from './dashboard.js';

function panel(content, { borderColor = 'cyan', padding = 1 } = {}) {
  return boxen(content, {
    padding,
    margin: { top: 1, bottom: 1, left: 2, right: 2 },
    borderStyle: 'round',
    borderColor: caps.color ? borderColor : undefined,
    dimBorder: !caps.color
  });
}

export function renderSuccessPanel({ artifactPath, isDirectory = false, size = null, durationMs, targetLabel, framework, iconSource, nextSteps = [] }) {
  const s = theme.symbols;
  const lines = [];
  lines.push(theme.gradient(`${s.star}  BUILD SUCCESSFUL ${s.star}`));
  lines.push('');
  lines.push(theme.kv('TARGET', targetLabel));
  lines.push(theme.kv('FRAMEWORK', framework));
  lines.push(theme.kv('ARTIFACT', isDirectory ? `${artifactPath}/` : artifactPath));
  if (size !== null) lines.push(theme.kv('SIZE', formatBytes(size)));
  lines.push(theme.kv('TIME', formatElapsed(durationMs)));
  if (iconSource) lines.push(theme.kv('ICON', iconSource));
  if (nextSteps.length) {
    lines.push('');
    lines.push(theme.label('  Next steps:'));
    for (const step of nextSteps) lines.push(theme.dim(`    ${s.arrow} `) + step);
  }
  return panel(lines.join('\n'), { borderColor: 'green' });
}

/** Known failure patterns → (likely reason, practical fix). */
const FAILURE_SIGNATURES = [
  [/license.*not.*accepted|accept.*license/i, 'Android SDK licenses were not accepted.',
    'Run: yes | sdkmanager --licenses   (then retry the build)'],
  [/SDK location not found|ANDROID_HOME/i, 'Android SDK location is not configured.',
    'Set ANDROID_HOME (and ANDROID_SDK_ROOT) or create android/local.properties with sdk.dir='],
  [/Unsupported class file major version|requires JDK/i, 'Gradle was run with an incompatible Java version.',
    'Install JDK 21 (https://adoptium.net) and ensure java -version reports it'],
  [/Received status code \d{3}|Could not (GET|HEAD|POST)|Could not resolve host|Could not download/i, 'A network request failed (Gradle/npm/electron download).',
    'Check access to services.gradle.org, dl.google.com and registry.npmjs.org; retry, or configure a mirror/proxy.'],
  [/No toolchains found in the NDK toolchains folder/i, 'Android NDK is missing (only needed for some plugins).',
    'Install the NDK via Android Studio or: sdkmanager "ndk;26.1.10909125"'],
  [/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|network/i, 'A network request failed.',
    'Check connectivity; retry, or use --offline when dependencies are already cached'],
  [/EACCES|permission denied/i, 'A file or directory is not writable.', 'Check permissions of the project and output directories'],
  [/ENOSPC|No space left/i, 'The disk is full.', 'Free disk space and retry'],
  [/Couldn't find the.*icon|icon.*not found/i, 'An icon asset was not found.', 'Provide one with --icon ./my-icon.png (min 512x512)'],
  [/Executable doesn't exist|electron.*download/i, 'The Electron binary cache is missing or corrupted.',
    'Delete the Electron cache (~/.cache/electron) and rebuild'],
  [/Could not find any Python/i, 'Python 3 is required by a native dependency.', 'Install Python 3 and re-run'],
  [/密码|password was rejected|incorrect password/i, 'The archive password was rejected.',
    'Verify the password and retry; prefer --password-stdin']
];

export function analyzeFailure(err) {
  const text = `${err.message || ''} ${JSON.stringify(err.details || {})}`.slice(0, 4000);
  for (const [re, reason, fix] of FAILURE_SIGNATURES) {
    if (re.test(text)) return { reason, fix };
  }
  return { reason: null, fix: err.hint || null };
}

export function renderFailurePanel({ err, step, command, exitCode, logTail = [], logPath = null }) {
  const s = theme.symbols;
  const { reason, fix } = analyzeFailure(err);
  const lines = [];
  lines.push(theme.error(`${s.fail} BUILD FAILED${step ? ` — ${step}` : ''}`));
  lines.push('');
  lines.push(theme.errorText(err.message));
  if (command) lines.push(theme.kv('COMMAND', theme.dim(command), 10));
  if (exitCode !== undefined && exitCode !== null) lines.push(theme.kv('EXIT', String(exitCode), 10));
  if (reason) {
    lines.push('');
    lines.push(theme.label('  Likely reason:'));
    lines.push(`    ${reason}`);
  }
  if (fix) {
    lines.push('');
    lines.push(theme.label('  How to fix:'));
    lines.push(`    ${fix}`);
  }
  if (logTail.length) {
    lines.push('');
    lines.push(theme.label('  Output tail:'));
    for (const line of logTail.slice(-12)) {
      lines.push(theme.dim(`    │ ${String(line).slice(0, 110)}`));
    }
  }
  if (logPath) {
    lines.push('');
    lines.push(theme.dim(`  Full log: ${logPath}`));
  }
  return panel(lines.join('\n'), { borderColor: 'red' });
}

export function renderInfoPanel(title, rows) {
  const lines = [theme.gradient(title), ''];
  for (const [k, v] of rows) {
    const label = k.length > 20 ? k.slice(0, 19) + theme.symbols.ellipsis : k;
    const value = Array.isArray(v) ? v.join(', ') || '—' : String(v || '—');
    lines.push(theme.kv(label.toUpperCase(), value.length > 58 ? value.slice(0, 57) + theme.symbols.ellipsis : value, 20));
  }
  return panel(lines.join('\n'));
}

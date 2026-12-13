/**
 * PACK — startup banner: custom ASCII logo, brand gradient, version, tagline.
 * Animated line-by-line reveal on interactive terminals; static elsewhere.
 */
import theme, { BRAND, caps } from './theme.js';
import { sleep } from '../../utilities/fs-utils.js';

const UNICODE_LOGO = [
  '██████╗  █████╗  ██████╗██╗  ██╗',
  '██╔══██╗██╔══██╗██╔════╝██║ ██╔╝',
  '██████╔╝███████║██║     █████╔╝',
  '██╔═══╝ ██╔══██║██║     ██╔═██╗',
  '██║     ██║  ██║╚██████╗██║  ██╗',
  '╚═╝     ╚═╝  ╚═╝ ╚═════╝╚═╝  ╚═╝'
];

const ASCII_LOGO = [
  ' ____   ___  _    _  ____',
  '|  _ \\ / _ \\| | | |/ ___|',
  '| |_) | (_) | | | | |',
  '|  __/ \\__, | | | | |___',
  '|_|     |_/ |_|_ \\____|'
];

export function renderBanner({ version, target = null, subtitle = null } = {}) {
  const logo = caps.unicode ? UNICODE_LOGO : ASCII_LOGO;
  const lines = [...logo];
  const tagline = 'UNIVERSAL APPLICATION PACKAGING ENGINE';
  lines.push('');
  lines.push(theme.dim(`      ${tagline}`));
  if (target) {
    lines.push('');
    lines.push(`      ${theme.brand('▸ TARGET')}  ${theme.value(target.toUpperCase())}`);
  }
  if (subtitle) {
    lines.push(`      ${theme.dim(subtitle)}`);
  }
  lines.push(theme.dim(`      v${version}  ·  pack-cli`));
  return theme.gradientLines(lines);
}

/** Print the banner (animated when the terminal supports it). */
export async function showBanner(opts = {}) {
  const text = renderBanner(opts);
  const lines = text.split('\n');
  if (caps.interactive && caps.color) {
    for (const line of lines) {
      process.stdout.write(line + '\n');
      await sleep(22);
    }
    await sleep(80);
  } else {
    process.stdout.write(lines.join('\n') + '\n');
  }
  process.stdout.write('\n');
}

export const BRAND_COLORS = BRAND;

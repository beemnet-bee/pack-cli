/**
 * PACK — terminal theme & capability detection.
 * Detects color / unicode / interactivity once and exposes a safe theme that
 * degrades to plain text under NO_COLOR, CI, dumb terminals or redirection.
 */
import chalk from 'chalk';
import figures from 'figures';
import gradient from 'gradient-string';
import { isWindows } from '../../utilities/process-utils.js';

function detect() {
  const noColor = !!process.env.NO_COLOR;
  const forceColor = process.env.FORCE_COLOR;
  const dumbTerm = /(^dumb$)/i.test(process.env.TERM || '');
  const color = noColor
    ? false
    : forceColor !== undefined
      ? forceColor !== '0'
      : process.stdout.isTTY && !dumbTerm;
  const unicode = isWindows
    ? Boolean(process.env.WT_SESSION) // Windows Terminal handles box drawing
    : true;                           // Linux/macOS terminals are UTF-8 by default
  const interactive = Boolean(process.stdout.isTTY) && !process.env.CI && !dumbTerm;
  return { color, unicode, interactive, tty: Boolean(process.stdout.isTTY) };
}

export const caps = detect();

// chalk respects NO_COLOR/FORCE_COLOR itself; force-disable when we detect no color.
if (!caps.color) chalk.level = 0;

export const BRAND = {
  from: '#8B5CF6', // violet
  via: '#6366F1',  // indigo
  to: '#22D3EE'    // cyan
};

const g = gradient(Object.values(BRAND));

const plain = (s) => (caps.color ? s : chalk.reset(s));

export const theme = {
  caps,
  gradient: (text) => (caps.color ? g(text) : text),
  gradientLines: (lines) => (caps.color ? g.multiline(lines) : lines.join('\n')),

  brand: (text) => (caps.color ? chalk.bold.hex(BRAND.from)(text) : text),
  title: (text) => (caps.color ? chalk.bold.white(text) : text),
  dim: (text) => (caps.color ? chalk.dim(text) : text),
  info: (text) => (caps.color ? chalk.cyan(text) : text),
  infoText: (text) => text,
  warn: (text) => (caps.color ? chalk.yellow(text) : text),
  error: (text) => (caps.color ? chalk.bold.red(text) : text),
  errorText: (text) => (caps.color ? chalk.red(text) : text),
  success: (text) => (caps.color ? chalk.bold.green(text) : text),
  successText: (text) => (caps.color ? chalk.green(text) : text),
  running: (text) => (caps.color ? chalk.cyan.bold(text) : text),
  pending: (text) => (caps.color ? chalk.dim(text) : text),
  accent: (text) => (caps.color ? chalk.magenta(text) : text),
  value: (text) => (caps.color ? chalk.bold.white(text) : text),
  label: (text) => (caps.color ? chalk.hex(BRAND.via)(text) : text),
  path: (text) => (caps.color ? chalk.underline.cyan(text) : text),
  step: (text) => (caps.color ? chalk.bold(text) : text),

  symbols: caps.unicode
    ? {
      ok: figures.tick || '✔',
      fail: figures.cross || '✘',
      warn: figures.warning || '▲',
      info: figures.info || 'ℹ',
      arrow: figures.arrowRight || '→',
      dot: figures.bullet || '•',
      star: figures.star || '★',
      pointer: figures.pointer || '❯',
      ellipsis: '…',
      box: figures.line || '─'
    }
    : {
      ok: '√',
      fail: 'x',
      warn: '!',
      info: 'i',
      arrow: '->',
      dot: '*',
      star: '*',
      pointer: '>',
      ellipsis: '...',
      box: '-'
    },

  spinnerFrames: caps.unicode
    ? ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
    : ['|', '/', '-', '\\'],

  section(text) {
    return caps.color ? chalk.bold.hex(BRAND.to)(text) : text;
  },

  /** Small key/value line used by panels and reports. */
  kv(key, value, width = 16) {
    return `  ${this.label(key.padEnd(width))}${this.value(value)}`;
  }
};

export default theme;

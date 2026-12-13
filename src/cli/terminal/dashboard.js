/**
 * PACK — live build dashboard.
 * Renders a structured frame (header panel, step table, progress bar,
 * operation, elapsed timer) and repaints it in place. On non-interactive
 * terminals it degrades to one clean line per completed step.
 */
import theme, { caps } from './theme.js';
import { sleep } from '../../utilities/fs-utils.js';

const BAR_WIDTH = 30;
const STEP_TITLE_WIDTH = 30;

function pad(str, width) {
  const s = String(str);
  return s.length >= width ? s.slice(0, width) : s + ' '.repeat(width - s.length);
}

function truncate(str, width) {
  const s = String(str);
  if (s.length <= width) return s;
  return s.slice(0, Math.max(0, width - 1)) + theme.symbols.ellipsis;
}

export function formatElapsed(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const STATUS_TEXT = {
  pending: 'PENDING',
  running: 'RUNNING',
  complete: 'COMPLETE',
  failed: 'FAILED',
  skipped: 'SKIPPED'
};

export class Dashboard {
  constructor({ logger, target = '', width = 64 } = {}) {
    this.logger = logger;
    this.target = target;
    this.width = width;
    this.steps = [];            // {id, title, status, detail, startedAt, endedAt}
    this.header = {};
    this.operation = '';
    this.active = false;
    this.frameLines = 0;
    this.startedAt = null;
    this.finishedAt = null;
    this.finalFrame = null;
    this.spinnerIdx = 0;
    this.tickTimer = null;
    this.plainMode = !caps.interactive;
  }

  setHeader(header) {
    this.header = { ...this.header, ...header };
  }

  setSteps(steps) {
    const isFirstPlan = this.steps.length === 0;
    this.steps = steps.map((s) => {
      const existing = this.steps.find((x) => x.id === s.id);
      return {
        ...s,
        status: existing ? existing.status : 'pending',
        detail: existing ? existing.detail : '',
        startedAt: existing ? existing.startedAt : null,
        endedAt: existing ? existing.endedAt : null
      };
    });
    if (this.plainMode && isFirstPlan) {
      this.logger.info(theme.dim(`Build plan: ${steps.length} steps`));
    }
  }

  get progressPct() {
    const done = this.steps.filter((s) => s.status === 'complete' || s.status === 'skipped').length;
    const failed = this.steps.filter((s) => s.status === 'failed').length;
    if (failed > 0) return Math.round(((done + 0.5) / Math.max(1, this.steps.length)) * 100);
    return Math.round((done / Math.max(1, this.steps.length)) * 100);
  }

  _bar(pct) {
    const filled = Math.round((pct / 100) * BAR_WIDTH);
    const bar = '█'.repeat(filled) + '░'.repeat(BAR_WIDTH - filled);
    return theme.gradient(bar);
  }

  startStep(index, detail = '') {
    const step = this.steps[index];
    step.status = 'running';
    step.detail = detail;
    step.startedAt = Date.now();
    this.operation = detail || step.title;
    this._repaint();
  }

  completeStep(index, detail = '') {
    const step = this.steps[index];
    step.status = 'complete';
    step.detail = detail || step.detail;
    step.endedAt = Date.now();
    if (this.plainMode) {
      const dur = step.startedAt ? ` (${formatElapsed(step.endedAt - step.startedAt)})` : '';
      this.logger.info(`  [${String(index + 1).padStart(2, '0')}/${this.steps.length}] ${step.title} ... ${theme.successText('done')}${theme.dim(dur)}`);
    } else {
      this._repaint();
    }
  }

  failStep(index, detail = '') {
    const step = this.steps[index];
    step.status = 'failed';
    step.detail = detail || step.detail;
    step.endedAt = Date.now();
    if (this.plainMode) {
      this.logger.info(`  [${String(index + 1).padStart(2, '0')}/${this.steps.length}] ${step.title} ... ${theme.errorText('FAILED')}`);
    }
    this._repaint();
  }

  skipStep(index, detail = '') {
    const step = this.steps[index];
    step.status = 'skipped';
    step.detail = detail || step.detail;
    step.endedAt = Date.now();
    if (this.plainMode) {
      this.logger.info(`  [${String(index + 1).padStart(2, '0')}/${this.steps.length}] ${step.title} ... ${theme.dim('skipped')}`);
    } else {
      this._repaint();
    }
  }

  setOperation(text) {
    this.operation = text;
    this._repaint();
  }

  start() {
    this.active = true;
    this.startedAt = Date.now();
    if (!this.plainMode) {
      process.stdout.write('\x1b[?25l'); // hide cursor
      this.tickTimer = setInterval(() => {
        this.spinnerIdx = (this.spinnerIdx + 1) % theme.spinnerFrames.length;
        this._repaint();
      }, 120);
    }
    this._repaint();
  }

  /** Keep the frame on screen and stop the ticker (for prompting). */
  pause() {
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
    if (!this.plainMode) process.stdout.write('\x1b[?25h');
    this.active = false;
  }

  resume() {
    this.active = true;
    if (!this.plainMode) {
      process.stdout.write('\x1b[?25l');
      this.tickTimer = setInterval(() => {
        this.spinnerIdx = (this.spinnerIdx + 1) % theme.spinnerFrames.length;
        this._repaint();
      }, 120);
    }
    this._repaint();
  }

  /** Finalize: leave a persistent frame / final lines. */
  stop({ finalFrame = null } = {}) {
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
    if (finalFrame) this.finalFrame = finalFrame;
    this.finishedAt = Date.now();
    if (!this.plainMode) {
      this._render();
      process.stdout.write('\x1b[?25h');
    }
    this.frameLines = 0;
    this.active = false;
  }

  /** Print a line above the live frame (used by the logger). */
  printAbove(line) {
    if (this.plainMode) {
      process.stdout.write(line + '\n');
      return;
    }
    if (this.frameLines > 0) {
      process.stdout.write(`\x1b[${this.frameLines}A\x1b[J`);
    }
    process.stdout.write(line + '\n');
    if (this.finalFrame) {
      process.stdout.write(this.finalFrame + '\n');
    } else {
      const frame = this._buildFrame();
      process.stdout.write(frame + '\n');
      this.frameLines = frame.split('\n').length;
    }
  }

  _statusText(status, step) {
    switch (status) {
      case 'running': return theme.running(theme.spinnerFrames[this.spinnerIdx] + ' ' + STATUS_TEXT.running);
      case 'complete': return theme.successText(STATUS_TEXT.complete);
      case 'failed': return theme.errorText(STATUS_TEXT.failed);
      case 'skipped': return theme.warn(STATUS_TEXT.skipped);
      default: return theme.dim(STATUS_TEXT.pending);
    }
  }

  _buildFrame() {
    const w = this.width;
    const lines = [];
    const runningIdx = this.steps.findIndex((s) => s.status === 'running');
    const status = this.steps.some((s) => s.status === 'failed')
      ? 'FAILED'
      : runningIdx >= 0 ? 'COMPILING' : (this.steps.every((s) => s.status === 'complete' || s.status === 'skipped') ? 'COMPLETE' : 'BUILDING');

    // Title row
    lines.push(theme.brand(` PACK v1.0.0`) + theme.dim('  ·  ') + theme.title(this.target.toUpperCase()));

    // Header panel
    const panelWidth = w + 2;
    lines.push(theme.dim(`┌${'─'.repeat(panelWidth)}┐`));
    const headerRows = [
      ['PROJECT', this.header.project || '—'],
      ['FRAMEWORK', this.header.framework || '—'],
      ['TARGET', this.header.target || this.target || '—'],
      ['STATUS', status]
    ];
    for (const [k, v] of headerRows) {
      const label = theme.label(pad(k, 11));
      const val = truncate(v, w - 18);
      lines.push(theme.dim('│') + ` ${label} ${theme.value(val)}` + ' '.repeat(Math.max(0, panelWidth - 15 - String(val).length)) + theme.dim('│'));
    }
    lines.push(theme.dim(`└${'─'.repeat(panelWidth)}┘`));
    lines.push('');

    // Step table
    this.steps.forEach((step, i) => {
      const idx = theme.dim(`[${String(i + 1).padStart(2, '0')}]`);
      const title = pad(truncate(step.title, STEP_TITLE_WIDTH), STEP_TITLE_WIDTH);
      const statusText = this._statusText(step.status, step);
      const detail = step.status === 'running' && this.operation && this.operation !== step.title
        ? theme.dim(`  ${truncate(this.operation, w - STEP_TITLE_WIDTH - 14)}`) : '';
      lines.push(` ${idx} ${theme.step(title)} ${statusText}${detail}`);
    });

    // Progress
    const pct = this.progressPct;
    lines.push('');
    lines.push(theme.label(' Overall Progress'));
    lines.push(` ${this._bar(pct)} ${theme.value(`${String(pct).padStart(3)}%`)}`);

    // Operation + elapsed
    if (this.operation && runningIdx >= 0) {
      lines.push('');
      lines.push(` ${theme.label('Current operation:')} ${theme.info(truncate(this.operation, w - 22))}`);
    }
    const elapsed = formatElapsed((this.finishedAt || Date.now()) - (this.startedAt || Date.now()));
    lines.push('');
    lines.push(theme.dim(` Elapsed: ${elapsed}`));
    return lines.join('\n');
  }

  _render() {
    const frame = this.finalFrame || this._buildFrame();
    if (this.frameLines > 0) {
      process.stdout.write(`\x1b[${this.frameLines}A\x1b[J`);
    }
    process.stdout.write(frame + '\n');
    this.frameLines = frame.split('\n').length;
  }

  _repaint() {
    if (this.plainMode || !this.active) return;
    this._render();
  }

  /** Small async pause for animation smoothness after a state change. */
  async breathe(ms = 90) {
    if (caps.interactive) await sleep(ms);
  }
}

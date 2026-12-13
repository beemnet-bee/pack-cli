/**
 * PACK — logger with secret redaction, log-file persistence, and
 * dashboard-aware routing (lines print above the live dashboard frame).
 */
import fs from 'node:fs';
import path from 'node:path';
import { caps, theme } from '../cli/terminal/theme.js';

const SENSITIVE_PATTERN = /(password|passwd|pass|secret|token|keystore|store-?pass|key-?pass|api[-_]?key)\s*[=:]\s*\S+/gi;

export class Logger {
  constructor(opts = {}) {
    this.verbose = !!opts.verbose;
    this.caps = opts.caps || caps;
    this.theme = opts.theme || theme;
    this.dashboard = null; // attached by the dashboard when active
    this.logFileStream = null;
    this.logFilePath = null;
    this.secrets = new Set();
  }

  attachDashboard(dashboard) {
    this.dashboard = dashboard;
  }

  detachDashboard() {
    this.dashboard = null;
  }

  attachLogFile(filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.logFileStream = fs.createWriteStream(filePath, { flags: 'a' });
    this.logFilePath = filePath;
  }

  get logPath() {
    return this.logFilePath;
  }

  /** Register a secret value so it is replaced everywhere it could appear. */
  registerSecret(value) {
    if (value && typeof value === 'string' && value.length >= 3) {
      this.secrets.add(value);
    }
  }

  /** Strip registered secrets and obvious key=value password patterns. */
  redact(text) {
    let out = String(text);
    for (const secret of this.secrets) {
      out = out.split(secret).join('********');
    }
    out = out.replace(SENSITIVE_PATTERN, '$1=********');
    return out;
  }

  _emit(text, { stream = 'stdout', force = false } = {}) {
    const safe = this.redact(text);
    if (this.logFileStream) this.logFileStream.write(`[${new Date().toISOString()}] ${safe}\n`);
    if (this.dashboard && this.dashboard.active) {
      this.dashboard.printAbove(safe);
      return;
    }
    if (force || !this.dashboard) {
      (stream === 'stderr' ? process.stderr : process.stdout).write(safe + '\n');
    }
  }

  info(msg) { this._emit(msg); }
  success(msg) { this._emit(this.theme.success(msg)); }
  warn(msg) { this._emit(this.theme.warn(msg)); }
  error(msg) { this._emit(this.theme.error(msg), { stream: 'stderr', force: true }); }
  detail(msg) { if (this.verbose) this._emit(this.theme.dim(msg)); }

  /** Verbose-only raw line (subprocess streams use this). */
  verboseLine(msg) { if (this.verbose) this._emit(this.theme.dim(msg)); }

  /** Subprocess line handler — always logged to file; streamed only in verbose. */
  subprocess(line, stream = 'out') {
    const safe = this.redact(line);
    if (this.logFileStream) this.logFileStream.write(`  | ${safe}\n`);
    if (this.verbose) {
      const prefix = stream === 'err' ? this.theme.errorText('  │ ') : this.theme.dim('  │ ');
      this._emit(prefix + safe);
    }
  }

  section(title) {
    this._emit('');
    this._emit(this.theme.section(title));
  }

  blank() { this._emit(''); }

  close() {
    if (this.logFileStream) {
      this.logFileStream.end();
      this.logFileStream = null;
    }
  }
}

/**
 * PACK — PackError: structured error taxonomy.
 * Every user-facing failure in PACK is a PackError carrying:
 *  - code        machine-readable failure class
 *  - message     human-readable summary (no secrets)
 *  - hint        practical next step for the user
 *  - details     optional structured context (never contains secrets)
 *  - cause       original error when wrapping
 */

const CODES = {
  // Archive problems
  ARCHIVE_NOT_FOUND: 'archive file does not exist',
  ARCHIVE_UNSUPPORTED: 'archive format is not supported',
  ARCHIVE_CORRUPT: 'archive appears to be corrupted',
  ARCHIVE_ENCRYPTED: 'archive is encrypted',
  ARCHIVE_ENCRYPTED_NO_PASSWORD: 'archive is encrypted and no password was supplied',
  PASSWORD_INVALID: 'the supplied archive password was rejected',
  ARCHIVE_BOMB: 'archive exceeds configured extraction limits (possible decompression bomb)',
  ARCHIVE_TRAVERSAL: 'archive contains an unsafe path (path traversal attempt)',
  ARCHIVE_UNSAFE_ENTRY: 'archive contains an unsafe entry (symlink/link)',
  ARCHIVE_TOO_LARGE: 'archive exceeds the maximum allowed size',
  // Project problems
  PROJECT_NOT_FOUND: 'no recognizable application project was found in the archive',
  PROJECT_AMBIGUOUS: 'multiple candidate projects found in the archive',
  FRAMEWORK_UNSUPPORTED: 'detected framework is not supported (yet) for this target',
  TARGET_UNSUPPORTED: 'requested output target does not exist',
  TARGET_INCOMPATIBLE: 'detected project cannot be converted to the requested target',
  // Environment problems
  DEP_MISSING: 'required system dependency is missing',
  DEP_INSTALL_FAILED: 'dependency installation failed',
  NETWORK: 'network operation failed',
  DISK_SPACE: 'insufficient disk space',
  PERMISSION: 'insufficient permissions',
  // Build problems
  BUILD_FAILED: 'build step failed',
  ARTIFACT_INVALID: 'generated artifact failed validation',
  OUTPUT_ERROR: 'output path could not be used',
  CONFIG_INVALID: 'configuration is invalid',
  INPUT_INVALID: 'invalid input',
  CANCELLED: 'build cancelled by user',
  INTERNAL: 'unexpected internal error'
};

export class PackError extends Error {
  /**
   * @param {string} code one of CODES keys
   * @param {string} message human summary (secret-free)
   * @param {{hint?: string, details?: object, cause?: Error, step?: string, command?: string}} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message, opts.cause ? { cause: opts.cause } : undefined);
    this.name = 'PackError';
    this.code = code in CODES ? code : 'INTERNAL';
    this.hint = opts.hint || null;
    this.details = opts.details || null;
    this.step = opts.step || null;
    this.command = opts.command || null;
  }

  get codeDescription() {
    return CODES[this.code] || 'unknown error';
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      hint: this.hint,
      step: this.step,
      command: this.command,
      details: this.details
    };
  }
}

/** Wrap an arbitrary thrown value into a PackError. */
export function wrapError(err, code, message, opts = {}) {
  if (err instanceof PackError) return err;
  const cause = err instanceof Error ? err : new Error(String(err));
  return new PackError(code || 'INTERNAL', message || cause.message, { ...opts, cause });
}

export const isPackError = (e) => e instanceof PackError;

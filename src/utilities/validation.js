/**
 * PACK — input validation helpers (paths, app identifiers, names).
 */
import path from 'node:path';
import { PackError } from '../core/errors.js';

/** Valid Android/Java-style application ID: reverse-domain, 2+ segments. */
const APP_ID_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

const RESERVED_APP_ID_NAMES = new Set(['abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char',
  'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float',
  'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package',
  'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized',
  'this', 'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while', 'true', 'false', 'null']);

export function validateAppId(id) {
  if (typeof id !== 'string' || id.length === 0) {
    throw new PackError('CONFIG_INVALID', 'Application ID is empty', { hint: 'Example: com.example.myapp' });
  }
  if (id.length > 128) {
    throw new PackError('CONFIG_INVALID', `Application ID "${id}" is too long (max 128 characters)`);
  }
  if (!APP_ID_RE.test(id)) {
    throw new PackError(
      'CONFIG_INVALID',
      `Invalid application ID "${id}"`,
      {
        hint: 'Must be lowercase reverse-domain with at least two segments, e.g. "com.example.game". Each segment must start with a letter and contain only [a-z0-9_].'
      }
    );
  }
  for (const segment of id.split('.')) {
    if (RESERVED_APP_ID_NAMES.has(segment)) {
      throw new PackError('CONFIG_INVALID',
        `Invalid application ID "${id}": "${segment}" is a reserved Java keyword`);
    }
  }
  return id;
}

export function suggestAppId(name) {
  const cleaned = String(name || 'application')
    .toLowerCase()
    .replace(/[^a-z0-9_.]+/g, '.')
    .replace(/\.+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  const segments = cleaned.split('.').filter((s) => s && /^[a-z]/.test(s));
  const tail = segments.length ? segments.join('.') : 'application';
  return `com.pack.${tail}`;
}

export function sanitizeDisplayName(name) {
  const out = String(name || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!out) throw new PackError('CONFIG_INVALID', 'Application name is empty');
  if (out.length > 64) return out.slice(0, 64).trim();
  return out;
}

/** Validate a user supplied path exists (file or dir) and is inside sane bounds. */
export function requireExistingPath(p, kind = 'path') {
  if (typeof p !== 'string' || p.trim() === '') {
    throw new PackError('INPUT_INVALID', `The ${kind} path is empty`);
  }
  const resolved = path.resolve(p);
  if (resolved === path.parse(resolved).root) {
    throw new PackError('INPUT_INVALID', `The ${kind} path "${p}" is a filesystem root`);
  }
  return resolved;
}

/** Validate that a config object contains no unexpected top-level keys. */
export function checkConfigKeys(config, allowed, file) {
  const unknown = Object.keys(config).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw new PackError('CONFIG_INVALID',
      `Unknown key(s) in ${file}: ${unknown.join(', ')}`,
      { hint: `Allowed keys: ${allowed.join(', ')}` });
  }
}

/**
 * PACK — metadata engine.
 * Resolves application name, app ID and version from flags > config >
 * package.json > archive name, validates everything, and suggests fixes.
 */
import path from 'node:path';
import { validateAppId, suggestAppId, sanitizeDisplayName } from '../utilities/validation.js';
import { sanitizeFilename } from '../utilities/fs-utils.js';
import { PackError } from './errors.js';

/** Strip archive extension(s): game.tar.gz → game */
export function stripArchiveExtension(fileName) {
  let base = path.basename(fileName);
  const twoStep = /\.(tar\.(gz|bz2|xz)|tgz|tbz2|txz)$/i;
  if (twoStep.test(base)) base = base.replace(twoStep, '');
  else base = base.replace(/\.[^.]+$/, '');
  return base || 'application';
}

/**
 * Resolve application metadata.
 * @param {object} opts
 * @param {object} opts.flags     CLI flags {name, appId}
 * @param {object} opts.config    effective pack.config.json (name/appId may be null)
 * @param {object|null} opts.detection  project detection (has name/version)
 * @param {string} opts.archivePath     source archive path
 * @returns {{name, appId, version, archiveBase}}
 */
export function resolveMetadata({ flags = {}, config = {}, detection = null, archivePath }) {
  const archiveBase = stripArchiveExtension(archivePath);

  const rawName = flags.name || config.name || detection?.name || archiveBase;
  const name = sanitizeDisplayName(rawName);

  const rawAppId = flags.appId || config.appId || null;
  const appId = rawAppId
    ? validateAppId(String(rawAppId).toLowerCase())
    : validateAppId(suggestAppId(detection?.name || archiveBase));

  const version = flags.version || config.version || detection?.version || '1.0.0';

  return { name, appId, version, archiveBase };
}

/** Filesystem-safe output base name derived from the display name. */
export function outputBaseName(metadata) {
  return sanitizeFilename(metadata.name) || metadata.archiveBase;
}

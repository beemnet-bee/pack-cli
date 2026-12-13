/**
 * PACK — configuration loader.
 * Resolution order (later wins):
 *   defaults < pack.config.json next to the archive < pack.config.json in cwd < CLI flags
 */
import path from 'node:path';
import { DEFAULT_CONFIG, deepMerge } from './defaults.js';
import { readJson, isFile } from '../utilities/fs-utils.js';
import { PackError } from '../core/errors.js';
import { checkConfigKeys } from '../utilities/validation.js';

export const CONFIG_FILENAME = 'pack.config.json';
export const CONFIG_KEYS = [
  'name', 'appId', 'defaultTarget', 'icon', 'output',
  'cleanAfterBuild', 'targets', 'limits', 'android', 'gradle'
];

/**
 * Find and parse one pack.config.json.
 * Returns null when absent. Throws CONFIG_INVALID on malformed files.
 */
export async function loadConfigFile(searchDir) {
  const file = path.join(searchDir, CONFIG_FILENAME);
  if (!(await isFile(file))) return null;
  const parsed = await readJson(file);
  if (!parsed.ok) {
    throw new PackError('CONFIG_INVALID', `${CONFIG_FILENAME} at ${searchDir} is not valid JSON`, {
      hint: 'Validate the JSON syntax of your pack.config.json.',
      cause: parsed.error
    });
  }
  if (parsed.data === null || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
    throw new PackError('CONFIG_INVALID', `${CONFIG_FILENAME} must contain a JSON object`);
  }
  checkConfigKeys(parsed.data, CONFIG_KEYS, CONFIG_FILENAME);
  return { file, data: parsed.data };
}

/**
 * Build the effective configuration.
 * @param {object} opts
 * @param {string|null} opts.archiveDir  directory containing the source archive
 * @param {string|null} opts.projectDir  detected project root inside the workspace
 * @param {object}      opts.flags       CLI flag overrides (already camelCased)
 * @param {string}      opts.cwd
 */
export async function resolveConfig({ archiveDir = null, projectDir = null, flags = {}, cwd = process.cwd() } = {}) {
  const sources = [];
  let config = { ...DEFAULT_CONFIG, targets: structuredClone(DEFAULT_CONFIG.targets), limits: { ...DEFAULT_CONFIG.limits } };

  const layers = [];
  if (archiveDir) layers.push(archiveDir);
  if (projectDir && projectDir !== archiveDir) layers.push(projectDir);
  layers.push(cwd);

  for (const dir of layers) {
    const loaded = await loadConfigFile(dir);
    if (loaded) {
      sources.push(loaded.file);
      config = deepMerge(config, loaded.data);
    }
  }

  // CLI flags override everything (only when explicitly provided).
  const flagMap = {
    name: 'name',
    appId: 'appId',
    icon: 'icon',
    output: 'output'
  };
  for (const [flag, key] of Object.entries(flagMap)) {
    if (flags[flag] !== undefined && flags[flag] !== null) config[key] = flags[flag];
  }
  if (flags.clean !== undefined) config.cleanAfterBuild = true;
  if (flags.noClean !== undefined) config.cleanAfterBuild = false;
  if (flags.defaultTarget) config.defaultTarget = flags.defaultTarget;

  config._sources = sources;
  return config;
}

export function templateConfig() {
  return {
    name: 'My Application',
    appId: 'com.example.application',
    defaultTarget: 'apk',
    icon: 'auto',
    output: './releases',
    cleanAfterBuild: true,
    targets: {
      android: { buildType: 'debug' }
    }
  };
}

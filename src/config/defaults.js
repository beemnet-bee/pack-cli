/**
 * PACK — default configuration and target registry defaults.
 */
export const DEFAULT_CONFIG = Object.freeze({
  name: null,                 // resolved later from archive/package.json
  appId: null,                // resolved later from name/package.json
  defaultTarget: null,
  icon: 'auto',               // 'auto' | path to image
  output: null,               // null = beside the source archive
  cleanAfterBuild: true,      // remove the temp workspace after the build
  targets: {
    android: { buildType: 'debug' },
    windows: { variant: 'portable' },
    linux: { variant: 'appimage' },
    macos: { variant: 'dmg' }
  },
  limits: {
    maxArchiveBytes: 4 * 1024 * 1024 * 1024,   // 4 GiB source archive
    maxExtractBytes: 2 * 1024 * 1024 * 1024,   // 2 GiB uncompressed
    maxFiles: 25000,
    maxCompressionRatio: 2000
  }
});

/** Deep-merge plain objects; arrays and non-objects are replaced. */
export function deepMerge(base, override) {
  if (override === undefined || override === null) return base;
  if (Array.isArray(override) || typeof override !== 'object') return override;
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)
      && base && typeof base === 'object' && !Array.isArray(base[key])) {
      out[key] = deepMerge(base[key] ?? {}, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

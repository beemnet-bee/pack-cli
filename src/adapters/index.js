/**
 * PACK — adapter registry & target resolution.
 * Target id → adapter class. Aliases make the CLI friendly:
 *   win, exe → windows ; mac, dmg → macos ; appimage → linux ...
 */
import { WebAdapter } from './web/web-adapter.js';
import { AndroidAdapter } from './android/android-adapter.js';
import { IosAdapter } from './ios/ios-adapter.js';
import { WindowsAdapter, MsiWindowsAdapter } from './windows/windows-adapter.js';
import { LinuxAdapter, DebLinuxAdapter, RpmLinuxAdapter } from './linux/linux-adapter.js';
import { MacOsAdapter } from './macos/macos-adapter.js';
import { PackError } from '../core/errors.js';

export const ADAPTERS = [
  AndroidAdapter,
  IosAdapter,
  WindowsAdapter,
  MsiWindowsAdapter,
  LinuxAdapter,
  DebLinuxAdapter,
  RpmLinuxAdapter,
  MacOsAdapter,
  WebAdapter
];

const ALIASES = {
  apk: 'apk', aab: 'aab',
  android: 'apk',
  ios: 'ios', ipa: 'ios',
  windows: 'windows', win: 'windows', exe: 'windows',
  msi: 'msi',
  macos: 'macos', mac: 'macos', dmg: 'macos',
  linux: 'linux', appimage: 'linux',
  deb: 'deb', rpm: 'rpm',
  web: 'web'
};

/** Normalize a user-supplied target string. */
export function normalizeTarget(input) {
  const id = ALIASES[String(input || '').toLowerCase().trim()];
  if (!id) {
    const known = Object.keys(ALIASES).filter((k) => !['android', 'win', 'exe', 'mac', 'dmg', 'appimage', 'ipa'].includes(k));
    throw new PackError('TARGET_UNSUPPORTED',
      `Unknown output target: "${input}"`,
      { hint: `Supported targets: ${known.join(', ')}. Run \`pack targets\` for details.` });
  }
  return { id, label: id.toUpperCase() };
}

export function getAdapter(targetId) {
  return ADAPTERS.find((A) => A.targets.includes(targetId)) || null;
}

/** All registered target ids with labels and their adapter. */
export function targetCatalogue() {
  const rows = [];
  for (const A of ADAPTERS) {
    for (const t of A.targets) {
      rows.push({
        id: t,
        label: A.label,
        adapterId: A.id,
        variants: A.variants || null,
        defaultVariant: A.defaultVariant || null
      });
    }
  }
  return rows;
}

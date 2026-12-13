import { DesktopAdapter } from '../desktop/desktop-adapter.js';

export class MacOsAdapter extends DesktopAdapter {
  static id = 'macos';
  static targets = ['macos'];
  static label = 'macOS Application (DMG)';
  static platformId = 'macos';
  static platformTarget = '--mac';
  static defaultVariant = 'dmg';
  static variants = ['dmg', 'pkg', 'app'];
  static requiresPlatform = ['darwin'];
}

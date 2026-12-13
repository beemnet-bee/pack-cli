import { DesktopAdapter } from '../desktop/desktop-adapter.js';

export class LinuxAdapter extends DesktopAdapter {
  static id = 'linux';
  static targets = ['linux'];
  static label = 'Linux AppImage';
  static platformId = 'linux';
  static platformTarget = '--linux';
  static defaultVariant = 'appimage';
  static variants = ['appimage', 'deb', 'rpm'];
  static requiresPlatform = ['linux'];
}

export class DebLinuxAdapter extends LinuxAdapter {
  static id = 'linux-deb';
  static targets = ['deb'];
  static label = 'Linux DEB Package';
  static defaultVariant = 'deb';
  static pinnedVariant = true;
}

export class RpmLinuxAdapter extends LinuxAdapter {
  static id = 'linux-rpm';
  static targets = ['rpm'];
  static label = 'Linux RPM Package';
  static defaultVariant = 'rpm';
  static pinnedVariant = true;
}

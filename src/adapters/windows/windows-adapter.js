import { DesktopAdapter } from '../desktop/desktop-adapter.js';

export class WindowsAdapter extends DesktopAdapter {
  static id = 'windows';
  static targets = ['windows'];
  static label = 'Windows Executable';
  static platformId = 'windows';
  static platformTarget = '--win';
  static defaultVariant = 'portable';
  static variants = ['portable', 'nsis', 'msi'];
  static requiresPlatform = ['win32', 'linux', 'darwin']; // exe builds cross-compile; msi requires win32
}

export class MsiWindowsAdapter extends WindowsAdapter {
  static id = 'windows-msi';
  static targets = ['msi'];
  static label = 'Windows MSI Installer';
  static defaultVariant = 'msi';
  static pinnedVariant = true;
  static requiresPlatform = ['win32']; // WiX toolset is Windows-only
}

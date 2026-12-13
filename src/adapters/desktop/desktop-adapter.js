/**
 * PACK — shared desktop adapter logic (windows/macos/linux).
 * Handles three project classes:
 *   1. web frameworks / vanilla → Electron wrapper → platform bundle
 *   2. native Electron projects → project's electron-builder
 *   3. Tauri projects           → cargo tauri build
 */
import path from 'node:path';
import { BuildAdapter, step } from '../base-adapter.js';
import { buildWebProject, ensurePackageJson } from '../web/web-build.js';
import { buildElectronWrapper, buildNativeElectron, buildNativeTauri } from './electron-wrapper.js';
import { targetReadiness, checkLabel } from '../../core/dependency-manager.js';
import { PackError } from '../../core/errors.js';
import { resolveTools, TOOL_HINTS } from '../../core/archive-engine.js';
import { commandExists, isMac, isWindows, isLinux } from '../../utilities/process-utils.js';
import { buildIconAssets } from '../../core/icon-engine.js';

const WEB_CAPABLE = new Set([
  'react-vite', 'vue-vite', 'react-cra', 'react', 'vue', 'vite-generic',
  'nuxt', 'svelte', 'sveltekit', 'astro', 'solid-vite', 'angular', 'vanilla',
  'capacitor-existing', 'capacitor-config', 'next'
]);

export class DesktopAdapter extends BuildAdapter {
  static platformId = '';       // 'windows' | 'linux' | 'macos'
  static platformTarget = '';   // '--win' | '--linux' | '--mac'
  static defaultVariant = '';   // 'portable' | 'appimage' | 'dmg'
  static variants = [];         // ['portable','nsis','msi']
  static requiresPlatform = []; // ['win32'] ...

  get variant() {
    const ctor = this.constructor;
    const wanted = this.ctx.flags.variant;
    const lower = wanted ? String(wanted).toLowerCase() : null;
    if (lower && (!ctor.variants || ctor.variants.includes(lower))) return lower;
    // Dedicated variant adapters (deb/rpm/msi) always build their own format
    if (ctor.pinnedVariant) return ctor.defaultVariant;
    const configVariant = this.ctx.config?.targets?.[ctor.platformId]?.variant;
    const cfgLower = configVariant ? String(configVariant).toLowerCase() : null;
    if (cfgLower && (!ctor.variants || ctor.variants.includes(cfgLower))) return cfgLower;
    return ctor.defaultVariant;
  }

  async checkCompatibility(detection) {
    if (!detection) return { ok: true };
    const fw = detection.framework.id;
    const suggestions = [];
    for (const t of ['apk', 'web', 'windows', 'linux', 'macos']) {
      if (!this.constructor.targets.includes(t)) suggestions.push(t);
    }
    if (fw === 'flutter' || fw === 'react-native' || fw === 'cordova') {
      return {
        ok: false,
        planned: true,
        reason: `${detection.framework.name} → ${this.constructor.platformId} conversion is planned but not implemented yet`,
        suggestions: ['web', 'apk']
      };
    }
    if (fw === 'electron' || fw === 'tauri') return { ok: true };
    if (WEB_CAPABLE.has(fw)) {
      if (fw === 'next') {
        return {
          ok: false,
          reason: 'Next.js desktop packaging needs static export first (add `output: "export"` to next.config.js)',
          suggestions
        };
      }
      return { ok: true };
    }
    return {
      ok: false,
      reason: `No ${this.constructor.platformId} packaging pipeline for "${detection.framework.name}" projects`,
      suggestions
    };
  }

  async checkEnvironment() {
    const platformId = this.constructor.platformId;
    const missing = [];

    // Host platform gate (macOS target requires macOS, etc.)
    if (!this.constructor.requiresPlatform.includes(process.platform)) {
      missing.push({
        id: 'host-platform',
        label: `${this.constructor.label} builds run on: ${this.constructor.requiresPlatform.join(', ')}`,
        hint: `${this.constructor.label} compilation requires ${this.constructor.requiresPlatform.join(' or ')}. Cross-compilation is not supported by the underlying toolchain.`
      });
      return { ok: false, missing };
    }

    if (this.ctx.detection?.framework?.id === 'tauri') {
      if (!commandExists('cargo')) {
        missing.push({ id: 'cargo', label: 'Rust toolchain (cargo)', hint: 'Install from https://rustup.rs' });
      }
      return { ok: missing.length === 0, missing };
    }

    // Web→desktop wrapper needs node/npm only; native electron needs the project's devDeps.
    const wine = commandExists('wine') || commandExists('wine64');
    if (platformId === 'windows' && isLinux && !wine) {
      this.ctx.logger.detail('wine not found: Windows EXE metadata stamping will be skipped (artifact still valid).');
    }
    return { ok: true, missing: [] };
  }

  getSteps() {
    const ctx = this.ctx;
    const self = this;
    const platformId = this.constructor.platformId;
    const platformTarget = this.constructor.platformTarget;

    return [
      step('web-build', 'Web production build', async (stepApi) => {
        const { detection, flags, config } = ctx;
        if (detection.framework.id === 'electron' || detection.framework.id === 'tauri') {
          stepApi.setOperation('Native desktop project — skipping web wrapper build');
          return { native: true };
        }
        if (!detection.hasPackageJson) {
          const { pkg, created } = await ensurePackageJson(detection.root, {
            name: (ctx.metadata?.appId || 'application').split('.').pop()
          });
          if (created) Object.assign(detection, { hasPackageJson: true, packageManager: 'npm' });
        }
        const result = await buildWebProject(detection.root, detection, {
          logger: ctx.logger, flags, config, step: stepApi
        });
        self.webDir = result.webDir;
        return result;
      }),
      step('icons', 'Icon generation', async (stepApi) => {
        stepApi.setOperation('Selecting and generating application icons...');
        const { detection, metadata, flags } = ctx;
        if (detection.framework.id === 'electron' || detection.framework.id === 'tauri') {
          this.iconResult = { source: 'project-defined' };
          return { skipped: 'native project defines its own icons' };
        }
        const icons = await buildIconAssets(detection.root, {
          iconOverride: flags.icon || (ctx.config?.icon !== 'auto' ? ctx.config?.icon : null),
          appName: metadata?.name || 'Application'
        });
        this.iconResult = { source: icons.source || 'generated fallback', master: icons.master };
        return { source: icons.source, note: icons.sourceNote };
      }),
      step('bundle', `${this.constructor.label} bundling`, async (stepApi) => {
        const { detection, flags, metadata, config, logger } = ctx;
        const builderTarget = this.variant;
        stepApi.setOperation(`Bundling for ${platformId} (${builderTarget})...`);

        if (detection.framework.id === 'tauri') {
          this.artifactPath = await buildNativeTauri(detection.root, detection, {
            builderTarget, logger, onOperation: stepApi.setOperation, flags
          });
        } else if (detection.framework.id === 'electron') {
          this.artifactPath = await buildNativeElectron(detection.root, detection, {
            platformTarget, builderTarget, logger, onOperation: stepApi.setOperation, flags
          });
        } else {
          if (!self.webDir) throw new PackError('BUILD_FAILED', 'Web build step did not produce an output directory');
          this.artifactPath = await buildElectronWrapper({
            workspaceDir: ctx.engine.workspace,
            webDir: self.webDir,
            appName: metadata?.name || 'Application',
            appId: metadata?.appId || 'com.pack.application',
            version: metadata?.version || '1.0.0',
            icons: { master: this.iconResult?.master },
            platformTarget,
            builderTarget,
            platformId,
            logger,
            onOperation: stepApi.setOperation
          });
        }
        return { artifact: this.artifactPath };
      })
    ];
  }

  async locateArtifact() {
    if (!this.artifactPath) {
      throw new PackError('ARTIFACT_INVALID', 'Bundle step did not report an artifact path');
    }
    return { path: this.artifactPath, isDirectory: false, kind: this.constructor.platformId };
  }

  nextSteps(artifactInfo) {
    const platformId = this.constructor.platformId;
    if (platformId === 'windows') {
      return ['Run the EXE on any Windows 10/11 machine (x64)', 'Distribute via your website or store'];
    }
    if (platformId === 'linux') {
      return ['Install locally: ' + (artifactInfo.path.endsWith('.deb') ? `sudo dpkg -i "${artifactInfo.path}"` : artifactInfo.path.endsWith('.rpm') ? `sudo rpm -i "${artifactInfo.path}"` : `chmod +x "${artifactInfo.path}" && "${artifactInfo.path}"`), 'Publish to Flathub/AppStore as desired'];
    }
    return ['Open the DMG and drag the app to Applications'];
  }
}

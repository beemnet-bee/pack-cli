/**
 * PACK — iOS adapter (IPA / .app).
 * Converts web projects into native iOS apps through Capacitor:
 *   web build → Capacitor scaffold → icons (AppIcon.appiconset) →
 *   CocoaPods → Xcode archive → export (requires signing) or simulator build.
 * Requires macOS + Xcode + CocoaPods. IPA export requires signing
 * configuration (team ID); PACK never fabricates signing identities.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { BuildAdapter, step } from '../base-adapter.js';
import { buildWebProject, ensurePackageJson, stageWebOutput } from '../web/web-build.js';
import { npmInstallPackages } from '../../core/dependency-manager.js';
import { buildIconAssets } from '../../core/icon-engine.js';
import { run, commandExists, isMac } from '../../utilities/process-utils.js';
import { ensureDir, isDir, isFile, readJson, writeJson } from '../../utilities/fs-utils.js';
import { PackError } from '../../core/errors.js';

const WEB_CAPABLE = new Set([
  'react-vite', 'vue-vite', 'react-cra', 'react', 'vue', 'vite-generic',
  'nuxt', 'svelte', 'sveltekit', 'astro', 'solid-vite', 'angular', 'vanilla',
  'capacitor-existing', 'capacitor-config', 'next'
]);
const NOT_YET = new Set(['flutter', 'react-native', 'cordova']);

export class IosAdapter extends BuildAdapter {
  static id = 'ios';
  static targets = ['ios'];
  static label = 'iOS Application';

  async checkCompatibility(detection) {
    if (!detection) return { ok: true };
    const fw = detection.framework.id;
    if (NOT_YET.has(fw)) {
      return {
        ok: false,
        planned: true,
        reason: `${detection.framework.name} → iOS conversion is planned but not implemented yet`,
        suggestions: ['web', 'apk']
      };
    }
    if (WEB_CAPABLE.has(fw)) return { ok: true };
    return {
      ok: false,
      reason: `No iOS pipeline for "${detection.framework.name}" projects`,
      suggestions: ['web', 'apk', 'windows']
    };
  }

  async checkEnvironment() {
    const missing = [];
    if (!isMac) {
      missing.push({
        id: 'host-platform',
        label: 'macOS host',
        hint: 'Native iOS compilation requires macOS with Xcode. PACK runs this target only on Mac.'
      });
      return { ok: false, missing };
    }
    if (!commandExists('xcodebuild')) {
      missing.push({
        id: 'xcode',
        label: 'Xcode (xcodebuild)',
        hint: 'Install Xcode from the App Store, then: xcode-select --install'
      });
    }
    if (!commandExists('pod')) {
      missing.push({
        id: 'pod',
        label: 'CocoaPods',
        hint: 'Install CocoaPods: sudo gem install cocoapods  or  brew install cocoapods'
      });
    }
    return { ok: missing.length === 0, missing };
  }

  getSteps() {
    const ctx = this.ctx;
    const self = this;

    return [
      step('web-build', 'Web production build', async (stepApi) => {
        const { detection, flags, config } = ctx;
        if (!detection.hasPackageJson) {
          const { created } = await ensurePackageJson(detection.root, {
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
      step('capacitor', 'Capacitor configuration', async (stepApi) => {
        const { detection, metadata, logger } = ctx;
        stepApi.setOperation('Writing Capacitor configuration...');
        await writeJson(path.join(detection.root, 'capacitor.config.json'), {
          appId: metadata?.appId || 'com.pack.application',
          appName: metadata?.name || 'Application',
          webDir: 'www'
        });
        stepApi.setOperation('Installing Capacitor packages...');
        await npmInstallPackages(detection.root, ['@capacitor/cli', '@capacitor/core', '@capacitor/ios'], { dev: true, logger });
        if (!(await isDir(path.join(detection.root, 'ios')))) {
          stepApi.setOperation('Adding native iOS platform (cap add ios)...');
          const res = await run('npx', ['cap', 'add', 'ios'], { cwd: detection.root, timeoutMs: 10 * 60 * 1000, logger });
          if (!res.ok) {
            throw new PackError('BUILD_FAILED', `cap add ios failed (exit ${res.code})`, {
              details: { stderrTail: res.stderr.tail(12), command: 'npx cap add ios' }
            });
          }
        }
        return {};
      }),
      step('icons', 'iOS icon generation', async (stepApi) => {
        const { detection, metadata, flags } = ctx;
        stepApi.setOperation('Generating AppIcon.appiconset...');
        const appIconSet = path.join(detection.root, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
        await ensureDir(path.dirname(appIconSet));
        const icons = await buildIconAssets(detection.root, {
          iconOverride: flags.icon || (ctx.config?.icon !== 'auto' ? ctx.config?.icon : null),
          appName: metadata?.name || 'Application',
          resDirs: { ios: appIconSet }
        });
        this.iconResult = { source: icons.source || 'generated fallback' };
        return { source: icons.source };
      }),
      step('sync', 'Capacitor sync', async (stepApi) => {
        const { detection, logger } = ctx;
        stepApi.setOperation('Copying web assets into the iOS project (cap sync)...');
        const wwwDir = path.join(detection.root, 'www');
        await stageWebOutput(self.webDir, wwwDir);
        const res = await run('npx', ['cap', 'sync', 'ios'], { cwd: detection.root, timeoutMs: 10 * 60 * 1000, logger });
        if (!res.ok) {
          throw new PackError('BUILD_FAILED', `cap sync failed (exit ${res.code})`, {
            details: { stderrTail: res.stderr.tail(12), command: 'npx cap sync ios' }
          });
        }
        return {};
      }),
      step('pod', 'CocoaPods install', async (stepApi) => {
        const { detection, logger } = ctx;
        stepApi.setOperation('Running pod install...');
        const res = await run('pod', ['install'], {
          cwd: path.join(detection.root, 'ios', 'App'), timeoutMs: 20 * 60 * 1000, logger
        });
        if (!res.ok) {
          throw new PackError('BUILD_FAILED', `pod install failed (exit ${res.code})`, {
            details: { stderrTail: res.stderr.tail(12), command: 'pod install' }
          });
        }
        return {};
      }),
      step('xcode', 'Xcode archive & export', async (stepApi) => {
        const { detection, metadata, flags, logger } = ctx;
        const iosDir = path.join(detection.root, 'ios', 'App');
        const teamId = flags.teamId || ctx.config?.targets?.ios?.teamId;

        if (!teamId) {
          // Without signing we cannot produce an installable IPA.
          // Build a simulator .app instead (useful for testing) and explain.
          stepApi.setOperation('Building for iOS Simulator (unsigned)...');
          await ensureDir(path.join(iosDir, 'build'));
          const res = await run('xcodebuild', [
            '-workspace', 'App.xcworkspace', '-scheme', 'App',
            '-configuration', 'Debug', '-sdk', 'iphonesimulator',
            '-derivedDataPath', 'build', 'build'
          ], { cwd: iosDir, timeoutMs: 30 * 60 * 1000, logger });
          if (!res.ok) {
            throw new PackError('BUILD_FAILED', `Xcode simulator build failed (exit ${res.code})`, {
              details: { stderrTail: res.stderr.tail(12), command: 'xcodebuild ... iphonesimulator' }
            });
          }
          const appPath = path.join(iosDir, 'build', 'Build', 'Products', 'Debug-iphonesimulator', 'App.app');
          if (!(await isDir(appPath))) {
            throw new PackError('ARTIFACT_INVALID', 'Simulator build completed but App.app was not found');
          }
          this.simulatorOnly = true;
          return { simulator: true, appPath };
        }

        stepApi.setOperation('Archiving with Xcode (requires signing)...');
        const archivePath = path.join(iosDir, 'build', 'App.xcarchive');
        await ensureDir(path.dirname(archivePath));
        const res = await run('xcodebuild', [
          '-workspace', 'App.xcworkspace', '-scheme', 'App',
          '-configuration', 'Release', '-archivePath', archivePath,
          `DEVELOPMENT_TEAM=${teamId}`, 'archive'
        ], { cwd: iosDir, timeoutMs: 40 * 60 * 1000, logger });
        if (!res.ok) {
          throw new PackError('BUILD_FAILED', `Xcode archive failed (exit ${res.code})`, {
            hint: 'Verify your signing certificates and provisioning profile for the team.',
            details: { stderrTail: res.stderr.tail(12), command: 'xcodebuild archive' }
          });
        }

        stepApi.setOperation('Exporting IPA...');
        const exportOptions = {
          method: flags.exportMethod || 'app-store-connect',
          teamID: teamId,
          signingStyle: 'automatic'
        };
        const exportOptionsPath = path.join(iosDir, 'packExportOptions.plist');
        await fsp.writeFile(exportOptionsPath,
          `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>method</key><string>${exportOptions.method}</string>\n  <key>teamID</key><string>${exportOptions.teamID}</string>\n  <key>signingStyle</key><string>${exportOptions.signingStyle}</string>\n</dict>\n</plist>\n`, 'utf8');
        const exportRes = await run('xcodebuild', [
          '-exportArchive', '-archivePath', archivePath,
          '-exportOptionsPlist', exportOptionsPath,
          '-exportPath', path.join(iosDir, 'build')
        ], { cwd: iosDir, timeoutMs: 20 * 60 * 1000, logger });
        if (!exportRes.ok) {
          throw new PackError('BUILD_FAILED', 'IPA export failed — check signing certificates', {
            details: { stderrTail: exportRes.stderr.tail(12), command: 'xcodebuild -exportArchive' }
          });
        }
        return { ipa: true };
      })
    ];
  }

  async locateArtifact() {
    const iosDir = path.join(this.ctx.detection.root, 'ios', 'App');
    if (this.simulatorOnly) {
      // Simulator artifacts are not distributable; surface a clear error instead.
      throw new PackError('ARTIFACT_INVALID',
        'Only an unsigned simulator build was produced — an IPA requires signing',
        {
          hint: 'Re-run with --team-id <your-apple-team-id> (or set targets.ios.teamId in pack.config.json) to archive and export an installable IPA.'
        });
    }
    const entries = await fsp.readdir(path.join(iosDir, 'build')).catch(() => []);
    const ipa = entries.find((e) => e.endsWith('.ipa'));
    if (!ipa) {
      throw new PackError('ARTIFACT_INVALID', 'No .ipa was produced by the export step');
    }
    return { path: path.join(iosDir, 'build', ipa), isDirectory: false, kind: 'ios' };
  }

  nextSteps() {
    return ['Install on a registered device via Xcode Devices window',
      'Or upload the IPA to TestFlight / App Store Connect'];
  }
}

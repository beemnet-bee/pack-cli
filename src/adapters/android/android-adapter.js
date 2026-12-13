/**
 * PACK — Android adapter (APK / AAB).
 * Converts web projects into native Android apps through Capacitor:
 *   web build → Capacitor scaffold → Android platform → icons (adaptive) →
 *   sync → Gradle (wrapper) → validation → export.
 * Requires: JDK 21, Android SDK (ANDROID_HOME), Gradle wrapper (generated).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { BuildAdapter, step } from '../base-adapter.js';
import { buildWebProject, ensurePackageJson, stageWebOutput } from '../web/web-build.js';
import { npmInstallPackages } from '../../core/dependency-manager.js';
import { buildIconAssets } from '../../core/icon-engine.js';
import { run, commandExists, isWindows, compareVersions } from '../../utilities/process-utils.js';
import { ensureDir, isDir, isFile, readJson, writeJson } from '../../utilities/fs-utils.js';
import { PackError } from '../../core/errors.js';
import { javaVersion, SIGNING_GRADLE_BLOCK } from '../../core/android-env.js';

const WEB_CAPABLE = new Set([
  'react-vite', 'vue-vite', 'react-cra', 'react', 'vue', 'vite-generic',
  'nuxt', 'svelte', 'sveltekit', 'astro', 'solid-vite', 'angular', 'vanilla',
  'capacitor-existing', 'capacitor-config', 'next'
]);

const NOT_YET = new Set(['flutter', 'react-native', 'cordova']);

export class AndroidAdapter extends BuildAdapter {
  static id = 'android';
  static targets = ['apk', 'aab'];
  static label = 'Android Application';

  get buildType() {
    // apk|aab × debug|release
    const targetId = this.ctx.targetId;
    const configured = this.ctx.config?.targets?.android?.buildType || 'debug';
    return configured === 'release' || this.ctx.flags.release ? 'release' : 'debug';
  }

  async checkCompatibility(detection) {
    if (!detection) return { ok: true };
    const fw = detection.framework.id;
    if (NOT_YET.has(fw)) {
      return {
        ok: false,
        planned: true,
        reason: `${detection.framework.name} → Android conversion is planned but not implemented yet`,
        suggestions: ['web', 'windows', 'linux'],
        details: { frameworkNote: detection.frameworkNote }
      };
    }
    if (WEB_CAPABLE.has(fw)) return { ok: true };
    return {
      ok: false,
      reason: `No Android pipeline for "${detection.framework.name}" projects`,
      suggestions: ['web', 'windows', 'linux']
    };
  }

  async checkEnvironment() {
    const missing = [];
    const java = await javaVersion();
    if (!java) {
      missing.push({ id: 'java', label: 'Java (JDK 21)', hint: 'Install Temurin JDK 21: https://adoptium.net' });
    } else if (compareVersions(java, '21.0.0') < 0) {
      missing.push({ id: 'java', label: `JDK 21+ (found Java ${java})`, hint: 'Android/Capacitor builds need JDK 21. Install from https://adoptium.net and update JAVA_HOME.' });
    }
    if (!commandExists('javac') && !process.env.JAVA_HOME) {
      missing.push({ id: 'javac', label: 'JDK compiler (javac)', hint: 'A JRE alone is not enough — install the full JDK 21.' });
    }
    const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
    if (!home) {
      missing.push({
        id: 'android-sdk',
        label: 'Android SDK (ANDROID_HOME)',
        hint: 'Install Android Studio or cmdline-tools, then export ANDROID_HOME pointing at the SDK.'
      });
    } else {
      const platforms = (await fsp.readdir(path.join(home, 'platforms')).catch(() => []));
      const buildTools = (await fsp.readdir(path.join(home, 'build-tools')).catch(() => []));
      if (platforms.length === 0 || buildTools.length === 0) {
        missing.push({
          id: 'android-sdk',
          label: 'Android SDK platforms/build-tools',
          hint: `SDK found at ${home} but incomplete. Run:\n  sdkmanager "platforms;android-35" "build-tools;35.0.0" "platform-tools"`
        });
      }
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
        const { detection, metadata, flags, config, logger } = ctx;
        const projectDir = detection.root;

        stepApi.setOperation('Writing Capacitor configuration...');
        // Honor an existing capacitor.config.(json|ts) when present.
        const existingConfig = await readJson(path.join(projectDir, 'capacitor.config.json'));
        const appId = metadata?.appId || 'com.pack.application';
        const appName = metadata?.name || 'Application';
        if (existingConfig.ok && detection.framework.id.startsWith('capacitor')) {
          this.capacitorConfig = existingConfig.data;
          this.usingExistingCapacitor = true;
          await writeJson(path.join(projectDir, 'capacitor.config.json'), {
            ...existingConfig.data,
            appId: existingConfig.data.appId || appId,
            appName: existingConfig.data.appName || appName,
            webDir: existingConfig.data.webDir || 'www'
          });
        } else {
          this.capacitorConfig = { appId, appName, webDir: 'www' };
          await writeJson(path.join(projectDir, 'capacitor.config.json'), this.capacitorConfig);
        }

        stepApi.setOperation('Installing Capacitor packages...');
        const pkgs = ['@capacitor/cli', '@capacitor/core', '@capacitor/android'];
        const version = config?.targets?.android?.capacitorVersion;
        await npmInstallPackages(projectDir, version ? pkgs.map((p) => `${p}@${version}`) : pkgs, {
          dev: true, logger
        });

        if (!(await isDir(path.join(projectDir, 'android')))) {
          stepApi.setOperation('Adding native Android platform (cap add android)...');
          const res = await run('npx', ['cap', 'add', 'android'], {
            cwd: projectDir, timeoutMs: 10 * 60 * 1000, logger
          });
          if (!res.ok) {
            throw new PackError('BUILD_FAILED', `cap add android failed (exit ${res.code})`, {
              hint: 'Ensure the project name in package.json is a valid npm name (lowercase, no spaces).',
              details: { stderrTail: res.stderr.tail(12), command: 'npx cap add android' }
            });
          }
        } else {
          this.usingExistingAndroid = true;
        }
        return { appId, appName };
      }),
      step('icons', 'Android icon generation', async (stepApi) => {
        const { detection, metadata, flags } = ctx;
        stepApi.setOperation('Generating launcher + adaptive icons...');
        const resDir = path.join(detection.root, 'android', 'app', 'src', 'main', 'res');
        await ensureDir(resDir);
        const icons = await buildIconAssets(detection.root, {
          iconOverride: flags.icon || (ctx.config?.icon !== 'auto' ? ctx.config?.icon : null),
          appName: metadata?.name || 'Application',
          resDirs: { android: resDir }
        });
        this.iconResult = { source: icons.source || 'generated fallback', note: icons.sourceNote };
        return { source: icons.source, files: icons.files.android?.length || 0 };
      }),
      step('sync', 'Capacitor sync', async (stepApi) => {
        const { detection, logger } = ctx;
        stepApi.setOperation('Copying web assets into the Android project (cap sync)...');
        // Refresh www with the built web output before sync
        const capConfig = this.capacitorConfig || { webDir: 'www' };
        const wwwDir = path.join(detection.root, capConfig.webDir || 'www');
        await stageWebOutput(self.webDir, wwwDir);
        const res = await run('npx', ['cap', 'sync', 'android'], {
          cwd: detection.root, timeoutMs: 10 * 60 * 1000, logger
        });
        if (!res.ok) {
          throw new PackError('BUILD_FAILED', `cap sync failed (exit ${res.code})`, {
            details: { stderrTail: res.stderr.tail(12), command: 'npx cap sync android' }
          });
        }
        return { www: capConfig.webDir || 'www' };
      }),
      step('gradle', 'Gradle compilation', async (stepApi) => {
        const { detection, metadata, flags, logger, config } = ctx;
        const androidDir = path.join(detection.root, 'android');
        const gradlew = isWindows ? 'gradlew.bat' : './gradlew';
        const buildType = this.buildType;
        const isAab = ctx.targetId === 'aab';
        const task = isAab
          ? (buildType === 'release' ? 'bundleRelease' : 'bundleDebug')
          : (buildType === 'release' ? 'assembleRelease' : 'assembleDebug');

        // Release signing via environment variables (never process args).
        const env = {};
        if (buildType === 'release') {
          const keystore = flags.keystore || config?.targets?.android?.keystore;
          if (!keystore) {
            throw new PackError('INPUT_INVALID',
              'Release builds require a signing keystore',
              {
                hint: 'Pass --keystore ./release.keystore (PACK will prompt for passwords) or build a debug APK first: pack build ./app.zip apk'
              });
          }
          if (!(await isFile(keystore))) {
            throw new PackError('INPUT_INVALID', `Keystore not found: ${keystore}`);
          }
          // Inject the signing config into the generated android project once.
          const gradleFile = path.join(detection.root, 'android', 'app', 'build.gradle');
          const gradleSrc = await fsp.readFile(gradleFile, 'utf8');
          if (!gradleSrc.includes('packStoreFile')) {
            await fsp.writeFile(gradleFile, gradleSrc + SIGNING_GRADLE_BLOCK, 'utf8');
          }
          const { promptPassword } = await import('../../cli/terminal/prompts.js');
          env.ORG_GRADLE_PROJECT_packStoreFile = path.resolve(keystore);
          env.ORG_GRADLE_PROJECT_packStoreType = flags.keystoreType || 'JKS';
          const storePassword = flags.storePassword || await promptPassword('keystore');
          const keyAlias = flags.keyAlias || config?.targets?.android?.keyAlias || 'pack';
          const keyPassword = flags.keyPassword || storePassword;
          if (storePassword) ctx.logger.registerSecret(storePassword);
          if (keyPassword) ctx.logger.registerSecret(keyPassword);
          env.ORG_GRADLE_PROJECT_packStorePassword = storePassword || '';
          env.ORG_GRADLE_PROJECT_packKeyAlias = keyAlias;
          env.ORG_GRADLE_PROJECT_packKeyPassword = keyPassword || '';
        }

        stepApi.setOperation(`Compiling Android ${isAab ? 'App Bundle' : 'APK'} (${buildType})...`);
        const res = await run(gradlew, [task, '--no-daemon', '--stacktrace'], {
          cwd: androidDir, timeoutMs: 40 * 60 * 1000, logger, env: buildType === 'release' ? env : undefined
        });
        if (!res.ok) {
          const errText = res.stderr.toString();
          if (/license.*not.*accepted|You have not accepted/i.test(errText)) {
            throw new PackError('BUILD_FAILED', 'Android SDK licenses were not accepted', {
              hint: 'Run: yes | sdkmanager --licenses   then retry the build.',
              details: { stderrTail: res.stderr.tail(12), command: `${gradlew} ${task}` }
            });
          }
          throw new PackError('BUILD_FAILED', `Gradle build failed (exit ${res.code})`, {
            hint: 'Run `pack doctor` to verify the Android toolchain, and try the failing task inside the workspace with --keep-workspace.',
            details: { stderrTail: res.stderr.tail(15), command: `${gradlew} ${task}` }
          });
        }
        this.buildTypeUsed = buildType;
        return { task };
      })
    ];
  }

  async locateArtifact() {
    const androidDir = path.join(this.ctx.detection.root, 'android');
    const isAab = this.ctx.targetId === 'aab';
    const buildType = this.buildTypeUsed || this.buildType;
    const candidates = isAab
      ? [path.join(androidDir, 'app', 'build', 'outputs', 'bundle', buildType, 'app-release.aab'),
        path.join(androidDir, 'app', 'build', 'outputs', 'bundle', buildType, 'app-debug.aab')]
      : [path.join(androidDir, 'app', 'build', 'outputs', 'apk', buildType, 'app-release.apk'),
        path.join(androidDir, 'app', 'build', 'outputs', 'apk', buildType, 'app-release-unsigned.apk'),
        path.join(androidDir, 'app', 'build', 'outputs', 'apk', buildType, 'app-debug.apk')];
    for (const candidate of candidates) {
      if (await isFile(candidate)) return { path: candidate, isDirectory: false, kind: 'android' };
    }
    throw new PackError('ARTIFACT_INVALID',
      `Gradle completed but no ${isAab ? 'AAB' : 'APK'} was produced`,
      { hint: 'Re-run with --verbose and --keep-workspace to inspect the Gradle output.' });
  }

  nextSteps(artifactInfo) {
    const isAab = this.ctx.targetId === 'aab';
    if (isAab) {
      return ['Upload the AAB to Google Play Console (internal testing first)', `Note: the bundle may need Play App Signing (release builds)`];
    }
    return [
      `Install on a connected device:  adb install -r "${path.basename(artifactInfo.path)}"`,
      'Share the APK directly (debug builds are installable side-by-side)',
      'For Play Store distribution build an AAB:  pack build <archive> aab'
    ];
  }
}

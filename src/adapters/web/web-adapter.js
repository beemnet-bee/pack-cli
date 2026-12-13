/**
 * PACK — Web adapter.
 * Produces the framework's clean production web output as a deliverable
 * directory. Fully self-contained: no platform SDKs required.
 */
import path from 'node:path';
import { BuildAdapter, step } from '../base-adapter.js';
import { buildWebProject, ensurePackageJson } from './web-build.js';
import { PackError } from '../../core/errors.js';

const WEB_CAPABLE = new Set([
  'react-vite', 'vue-vite', 'react-cra', 'react', 'vue', 'vite-generic', 'next',
  'nuxt', 'svelte', 'sveltekit', 'astro', 'solid-vite', 'angular', 'vanilla',
  'capacitor-existing', 'capacitor-config'
]);

export class WebAdapter extends BuildAdapter {
  static id = 'web';
  static targets = ['web'];
  static label = 'Web Production Build';

  async checkCompatibility(detection) {
    if (!detection) return { ok: true };
    const fwId = detection.framework.id;
    if (WEB_CAPABLE.has(fwId)) {
      if (fwId === 'next' && !detection.scripts.build?.includes('export') && detection.frameworkNote) {
        // Next without static export is still buildable — build produces .next,
        // not a static site. Web export requires output: 'export'.
        return {
          ok: false,
          reason: 'Next.js projects need static export for the web target (add `output: "export"` to next.config.js and a matching build script)',
          suggestions: ['apk', 'windows', 'linux']
        };
      }
      return { ok: true };
    }
    if (['flutter', 'react-native'].includes(fwId)) {
      return {
        ok: false,
        reason: `${detection.framework.name} projects do not produce web output through PACK's pipeline`,
        suggestions: ['web (manual export via framework tooling)', 'apk (planned for these frameworks)'],
        planned: true
      };
    }
    if (['electron', 'tauri'].includes(fwId)) {
      return {
        ok: false,
        reason: 'Electron/Tauri desktop projects are packaged as desktop deliverables, not web exports',
        suggestions: ['windows', 'linux', 'macos'],
        planned: false
      };
    }
    return {
      ok: false,
      reason: `No web build pipeline for "${detection.framework.name}" projects`,
      suggestions: ['apk', 'windows', 'linux', 'web']
    };
  }

  async checkEnvironment() {
    return { ok: true, missing: [] }; // web target needs only node/npm (checked globally)
  }

  getSteps() {
    const ctx = this.ctx;
    return [
      step('web-build', 'Web production build', async (stepApi) => {
        const { detection, flags, config } = ctx;
        if (!detection.hasPackageJson) {
          // Vanilla: keep the project pristine, no package.json created for export
          const { webDir } = await buildWebProject(detection.root, detection, { logger: ctx.logger, flags, config, step: stepApi });
          this.webDir = webDir;
          return { webDir, vanilla: true };
        }
        const { pkg, created } = await ensurePackageJson(detection.root, {
          name: (ctx.metadata?.appId || 'application').split('.').pop()
        });
        if (created) {
          ctx.detection.hasPackageJson = true;
          ctx.detection.packageManager = 'npm';
        }
        const result = await buildWebProject(detection.root, { ...ctx.detection }, {
          logger: ctx.logger, flags, config, step: stepApi
        });
        this.webDir = result.webDir;
        return result;
      }),
      step('web-stage', 'Assemble deliverable', async (stepApi) => {
        // The engine exports the artifact directory; staging happens in locateArtifact.
        stepApi.setOperation('Preparing clean deliverable directory...');
        return { staged: true };
      })
    ];
  }

  async locateArtifact() {
    return {
      path: this.webDir,
      isDirectory: true,
      kind: 'web'
    };
  }

  nextSteps(artifactInfo) {
    return [
      `Serve locally:  npx serve "${artifactInfo.path}"`,
      'Deploy to any static host (Netlify, Vercel, GitHub Pages...)',
      `Wrap as a native app:  pack build ${this.ctx.flags.archive || './archive.zip'} apk`
    ];
  }
}

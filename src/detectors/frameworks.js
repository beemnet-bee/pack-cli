/**
 * PACK — framework signature tables.
 * Ordered: more specific frameworks are tested first.
 */
export const FRAMEWORKS = [
  {
    id: 'flutter', name: 'Flutter', category: 'mobile-native', language: 'Dart',
    detect: async (ctx) => ctx.hasFile('pubspec.yaml') && ctx.hasFile('lib/main.dart'),
    note: 'Flutter projects are packaged by the Flutter toolchain; not yet supported by PACK.'
  },
  {
    id: 'react-native', name: 'React Native', category: 'mobile-native', language: 'JavaScript',
    detect: async (ctx) => ctx.hasDep('react-native'),
    note: 'React Native projects require the RN toolchain; not yet supported by PACK.'
  },
  {
    id: 'tauri', name: 'Tauri', category: 'desktop', language: 'Rust + JavaScript',
    detect: async (ctx) => ctx.hasDep('@tauri-apps/cli') || ctx.hasFile('src-tauri/tauri.conf.json')
  },
  {
    id: 'electron', name: 'Electron', category: 'desktop', language: 'JavaScript',
    detect: async (ctx) => ctx.hasDep('electron')
  },
  {
    id: 'capacitor-existing', name: 'Capacitor (existing project)', category: 'hybrid', language: 'JavaScript',
    detect: async (ctx) => (ctx.hasDep('@capacitor/cli') || ctx.hasDep('@capacitor/core')
      || ctx.hasFile('capacitor.config.json') || ctx.hasFile('capacitor.config.ts'))
      && (ctx.hasDir('android') || ctx.hasDir('ios') || ctx.hasDep('@capacitor/android') || ctx.hasDep('@capacitor/ios'))
  },
  {
    id: 'capacitor-config', name: 'Capacitor (web project)', category: 'hybrid', language: 'JavaScript',
    detect: async (ctx) => ctx.hasFile('capacitor.config.json') || ctx.hasFile('capacitor.config.ts')
  },
  {
    id: 'cordova', name: 'Cordova', category: 'hybrid', language: 'JavaScript',
    detect: async (ctx) => ctx.hasDep('cordova') || ctx.hasFile('config.xml'),
    note: 'Cordova builds use the Cordova CLI; not yet supported by PACK.'
  },
  {
    id: 'next', name: 'Next.js', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('next'),
    webDir: (pkg) => (pkg?.config?.output === 'export' ? 'out' : null),
    buildScript: 'build'
  },
  {
    id: 'nuxt', name: 'Nuxt', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('nuxt') || ctx.hasDep('@nuxt/kit'),
    webDir: () => '.output/public',
    buildScript: 'build'
  },
  {
    id: 'sveltekit', name: 'SvelteKit', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('@sveltejs/kit'),
    webDir: () => 'build',
    buildScript: 'build'
  },
  {
    id: 'astro', name: 'Astro', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('astro'),
    webDir: () => 'dist',
    buildScript: 'build'
  },
  {
    id: 'angular', name: 'Angular', category: 'web', language: 'TypeScript',
    detect: async (ctx) => ctx.hasDep('@angular/core') || ctx.hasDep('@angular/cli'),
    webDir: () => 'dist',
    buildScript: 'build'
  },
  {
    id: 'react-vite', name: 'React + Vite', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('react') && ctx.hasDep('vite'),
    webDir: () => 'dist',
    buildScript: 'build'
  },
  {
    id: 'vue-vite', name: 'Vue + Vite', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('vue') && ctx.hasDep('vite'),
    webDir: () => 'dist',
    buildScript: 'build'
  },
  {
    id: 'solid-vite', name: 'SolidJS + Vite', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('solid-js'),
    webDir: () => 'dist',
    buildScript: 'build'
  },
  {
    id: 'svelte', name: 'Svelte', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('svelte'),
    webDir: () => 'dist',
    buildScript: 'build'
  },
  {
    id: 'react-cra', name: 'React (Create React App)', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('react-scripts'),
    webDir: () => 'build',
    buildScript: 'build'
  },
  {
    id: 'vue', name: 'Vue', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('vue'),
    webDir: () => 'dist',
    buildScript: 'build'
  },
  {
    id: 'react', name: 'React', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('react'),
    webDir: () => 'build',
    buildScript: 'build'
  },
  {
    id: 'vite-generic', name: 'Vite', category: 'web', language: 'JavaScript/TypeScript',
    detect: async (ctx) => ctx.hasDep('vite') || ctx.hasFile('vite.config.js') || ctx.hasFile('vite.config.ts'),
    webDir: () => 'dist',
    buildScript: 'build'
  },
  {
    id: 'vanilla', name: 'Vanilla HTML/CSS/JS', category: 'web', language: 'HTML/JavaScript',
    detect: async (ctx) => ctx.hasFile('index.html'),
    webDir: () => null, // static root itself
    buildScript: null
  }
];

export const PACKAGE_MANAGERS = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'yarn.lock': 'yarn',
  'pnpm-lock.yaml': 'pnpm',
  'bun.lockb': 'bun',
  'bun.lock': 'bun'
};

/** Entries that are never scanned when hunting for project roots. */
export const WALK_SKIP = ['node_modules', '.git', '.svn', '.hg', 'Pods', '__MACOSX', 'build', 'dist', '.next', 'out', '.gradle', 'vendor'];

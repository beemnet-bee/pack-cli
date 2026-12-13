# PACK — Universal Application Packaging Engine

```text
██████╗  █████╗  ██████╗██╗  ██╗
██╔══██╗██╔══██╗██╔════╝██║ ██╔╝
██████╔╝███████║██║     █████╔╝
██╔═══╝ ██╔══██║██║     ██╔═██╗
██║     ██║  ██║╚██████╗██║  ██╗
╚═╝     ╚═╝  ╚═╝ ╚═════╝╚═╝  ╚═╝
      UNIVERSAL APPLICATION PACKAGING ENGINE
```

**PACK** (`pack-cli`, command `pack`) turns a compressed project archive into a
finished application deliverable — with one command:

```bash
pack build ./game.zip apk        # → ./game.apk
pack build ./website.zip web     # → ./website/
pack build ./game.zip windows    # → ./game.exe
pack build ./project.7z linux    # → ./project.AppImage
```

PACK extracts the archive (safely), detects the framework automatically, wires
up the platform toolchain, generates application icons from your favicon, and
compiles — streaming real build output the whole way. No Android Studio, no
manual configuration.

> **One command. Any supported archive. Any supported project. Any supported
> platform. One unified build experience.**

---

## Contents

- [Installation](#installation)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Supported archive formats](#supported-archive-formats)
- [Supported frameworks](#supported-frameworks)
- [Supported output formats](#supported-output-formats)
- [Command reference](#command-reference)
- [Password-protected archives](#password-protected-archives)
- [Automatic icons](#automatic-icons)
- [Configuration](#configuration)
- [Project detection](#project-detection)
- [Real-time logs](#real-time-logs)
- [Security model](#security-model)
- [Platform-specific limitations](#platform-specific-limitations)
- [Troubleshooting](#troubleshooting)
- [Implemented vs planned](#implemented-vs-planned)
- [Development & contributing](#development--contributing)

---

## Installation

```bash
npm install -g pack-cli
pack --version
```

Or run without installing:

```bash
npx pack-cli build ./game.zip apk
```

From a local checkout:

```bash
git clone <this repo> && cd pack-cli
npm install
npm link          # exposes `pack` globally
```

## Requirements

- **Node.js ≥ 18.17** (20+ recommended)
- Platform tools **per target** — PACK only needs the tools for the target you
  are building (see [`pack doctor`](#command-reference)):

| Target | Needs |
| --- | --- |
| `apk` / `aab` | JDK 21, Android SDK (`ANDROID_HOME`), Gradle wrapper (auto-generated) |
| `ios` | macOS, Xcode, CocoaPods, signing identity |
| `windows` | Node/npm only for web projects (cross-builds from Linux/macOS); WiX for `.msi` on Windows |
| `macos` | macOS host |
| `linux` | Linux host |
| `web` | Node/npm only |

## Quick start

```bash
# 1. Zip any web project (React, Vue, Svelte, Astro, vanilla HTML…)
zip -r game.zip ./my-game

# 2. Build an Android APK — PACK does the rest
pack build ./game.zip apk
# → ./game.apk
```

PACK prints a live build dashboard (project panel, step table, progress bar,
elapsed timer), streams detailed output with `--verbose`, and finishes with a
summary panel containing the artifact path and next steps.

## Supported archive formats

| Format | Extensions | Extraction | Encrypted |
| --- | --- | --- | --- |
| ZIP | `.zip` | pure-JS (yauzl) or 7-Zip/unzip | ZipCrypto (unzip), AES-256 (7-Zip) |
| RAR | `.rar` | 7-Zip or UnRAR | ✓ |
| 7Z | `.7z` | 7-Zip (p7zip) | ✓ |
| TAR | `.tar` | pure-JS (tar-stream) or system tar | — |
| TAR.GZ | `.tar.gz`, `.tgz` | system tar or zlib + tar-stream | — |
| TAR.BZ2 | `.tar.bz2`, `.tbz2` | system tar or unbzip2-stream + tar-stream | — |
| TAR.XZ | `.tar.xz`, `.txz` | system tar / xz | — |
| GZ | `.gz` | only if the payload is a tar archive | — |
| BZ2 | `.bz2` | only if the payload is a tar archive | — |
| XZ | `.xz` | only if the payload is a tar archive | — |

Formats are detected by **file signature**, not just extension. Missing tools
are reported by `pack doctor` with copy-paste install commands.

## Supported frameworks

Detected automatically from `package.json`, lockfiles, config files and
project structure:

- **Web**: React (Vite), Vue (Vite), Create React App, Next.js (static export),
  Nuxt, Angular, Svelte, SvelteKit, Astro, SolidJS, Vite (generic), vanilla
  HTML/CSS/JS
- **Desktop**: Electron, Tauri
- **Hybrid**: existing Capacitor projects (config + platform folders are reused)
- **Detected but not yet supported**: Flutter, React Native, Cordova (PACK
  reports them and refuses to build rather than guessing)

If an archive contains several projects, PACK picks the strongest candidate,
asks interactively, or accepts `--project <path-inside-archive>`.

## Supported output formats

| Command | Deliverable | Pipeline |
| --- | --- | --- |
| `pack build app.zip apk` | `app.apk` | web build → Capacitor → Android res + adaptive icons → `cap sync` → Gradle |
| `pack build app.zip aab` | `app.aab` | same, `bundleRelease`/`bundleDebug` |
| `pack build app.zip ios` | `app.ipa` | web build → Capacitor → AppIcon → CocoaPods → Xcode archive/export (macOS only) |
| `pack build app.zip windows` | `app.exe` | web build → Electron wrapper → electron-builder (portable/nsis) |
| `pack build app.zip msi` | `app.msi` | electron-builder MSI (Windows + WiX only) |
| `pack build app.zip macos` | `app.dmg` | web build → Electron wrapper → electron-builder (macOS only) |
| `pack build app.zip linux` | `app.AppImage` | web build → Electron wrapper → electron-builder |
| `pack build app.zip deb` | `app.deb` | electron-builder deb |
| `pack build app.zip rpm` | `app.rpm` | electron-builder rpm |
| `pack build app.zip web` | `app/` directory | framework production build, exported clean |

Native Electron projects build through **their own** electron-builder config;
Tauri projects build through `tauri build`. Both are detected and routed
automatically.

## Command reference

```text
pack build <archive-path> <target>   Build a deliverable from an archive
  --name <name>            Application display name
  --id <app-id>            Application identifier (com.example.game)
  --output <path>          Output file/dir (default: beside the archive)
  --password <password>    Archive password (prefer stdin/interactive)
  --password-stdin         Read archive password from stdin
  --icon <path>            Custom icon (min 512×512; default: auto-detect)
  --project <path>         Project root inside the archive (multi-project)
  --clean                  Overwrite an existing deliverable
  --release                Release build (Android/iOS need signing config)
  --keystore <path>        Android release keystore
  --store-password <pw>    Keystore password (prefer interactive entry)
  --key-alias <alias>      Android signing key alias
  --key-password <pw>      Android signing key password
  --team-id <team>         Apple Developer Team ID (iOS)
  --export-method <m>      iOS export method (app-store-connect, ad-hoc…)
  --variant <variant>      Desktop bundle variant (portable|nsis|appimage|deb|rpm|dmg|pkg)
  --offline                Install dependencies offline where possible
  --ignore-scripts         npm install with --ignore-scripts (restricted mode)
  --report                 Write a JSON build report next to the deliverable
  --keep-workspace         Preserve the temp workspace for debugging
  --verbose                Stream full build output live
  --yes                    Accept defaults non-interactively

pack info <archive-path>             Analyze without building
pack targets                         Supported targets + availability
pack doctor [--target apk]           System dependency diagnostics
pack config [--init|--path]          Show/create/locate pack.config.json
pack cache [--clean|--path]          Manage the PACK cache
pack --version / pack --help
```

Default output location — always beside the source archive, never touching it:

```text
Projects/
├── game.zip
└── game.apk
```

Existing outputs are auto-suffixed (`game-1.apk`) unless `--clean` is passed.
Use `--output ./releases/` to redirect, or `--output ./out/custom.apk` to
rename.

## Password-protected archives

Interactive (recommended):

```bash
pack build ./game.zip apk
# PACK detects encryption and prompts — input is hidden
```

Scripts / CI:

```bash
echo "$ARCHIVE_PASSWORD" | pack build ./game.zip apk --password-stdin
```

Explicit flag (works, but the password may appear in local process listings —
PACK prints a warning):

```bash
pack build ./game.zip apk --password "my-password"
```

Security rules PACK enforces:

- passwords are never written to logs, configs, or error reports (redacted
  everywhere, including failure panels and build logs)
- AES-encrypted ZIPs need [7-Zip](https://www.7-zip.org) installed (`p7zip-full`)
- clear typed errors: `PASSWORD_INVALID` vs `ARCHIVE_ENCRYPTED_NO_PASSWORD`

## Automatic icons

PACK finds your icon automatically — no manual step. Search order:

1. `<link rel="icon">` / `apple-touch-icon` in `index.html`
2. web app manifest icons (`manifest.json` / `site.webmanifest`)
3. existing platform icons (`resources/icon.png`, Android mipmaps…)
4. well-known files: `favicon.*`, `icon.*`, `logo.*` in root/`public`/`static`/`assets`

The best candidate (metadata-preferred, highest resolution) becomes the app
icon. ICO files are decoded frame-by-frame (PNG + BMP/DIB), SVGs are rendered
at 1024px with `sharp`, non-square logos are contained — never stretched.

From the master 1024px icon PACK generates:

- Android launcher densities (mdpi→xxxhdpi) **plus adaptive icon** foreground
  layers + background color + `mipmap-anydpi-v26` XML
- iOS `AppIcon.appiconset` (1024)
- Desktop `icon.png` (512) + multi-size `icon.ico` + `icon.icns`

No icon in the project? PACK generates a professional branded fallback with
your app's initial — the stock Capacitor icon is never silently used. Override
anytime:

```bash
pack build ./game.zip apk --icon ./custom-icon.png
```

## Configuration

`pack.config.json` (cwd or project root; CLI flags always win):

```json
{
  "name": "My Application",
  "appId": "com.example.application",
  "defaultTarget": "apk",
  "icon": "auto",
  "output": "./releases",
  "cleanAfterBuild": true,
  "targets": {
    "android": { "buildType": "debug", "capacitorVersion": null },
    "windows": { "variant": "portable" },
    "linux": { "variant": "appimage" },
    "macos": { "variant": "dmg" },
    "ios": { "teamId": null }
  },
  "limits": {
    "maxArchiveBytes": 4294967296,
    "maxExtractBytes": 2147483648,
    "maxFiles": 25000,
    "maxCompressionRatio": 2000
  }
}
```

```bash
pack config          # show resolved configuration
pack config --init   # write a template
pack config --path   # where configs are searched
```

## Project detection

`pack info ./game.zip` prints the full analysis without building:

```text
╭──────────────────────────────────────────╮
│   PROJECT DETECTED                       │
│                                          │
│   FRAMEWORK        React + Vite          │
│   LANGUAGE         JavaScript/TypeScript │
│   PACKAGE MANAGER  npm (default)         │
│   BUILD SCRIPT     npm run build         │
│   WEB DIRECTORY    dist                  │
│   PROJECT ROOT     ./react-game          │
│   ICONS FOUND      1 (app-icon.svg)      │
│   …                                      │
╰──────────────────────────────────────────╯
```

plus a per-target availability matrix (READY / MISSING DEPS / INCOMPATIBLE /
PLANNED) and the exact missing dependencies.

## Real-time logs

- **Normal mode**: clean step table + progress; subprocess output is captured
  to a persistent log (`~/.pack/cache/logs/<date>-<target>.log`).
- **`--verbose`**: live streaming of npm / npx / Capacitor / Gradle /
  electron-builder output, organized under each step.
- On failure, the panel shows the failed step, the command (passwords
  redacted), the likely reason, and a practical fix — plus an output tail.

## Security model

- ZIP-slip / absolute-path / traversal entries are rejected by name validation
- symlinks and hardlinks are never materialized (removed + reported)
- decompression-bomb caps: max files, max extracted bytes, max compression
  ratio (configurable via `limits`)
- extraction happens in an isolated `0700` temp workspace; nothing extracted
  is ever executed
- the original archive and your real project are never modified
- subprocesses run with array arguments (no shell-string injection); child
  process groups are torn down on Ctrl-C (SIGINT → exit 130, temp cleaned)
- passwords are redacted from all logs, panels and reports; Android release
  signing uses `ORG_GRADLE_PROJECT_*` environment variables, not argv
- project build scripts run only as part of an explicit build; `--ignore-scripts`
  provides a restricted npm mode
- one build at a time per machine (advisory lock); stale locks are reclaimed

## Platform-specific limitations

- **iOS**: requires macOS + Xcode + CocoaPods. IPA export requires a signing
  team (`--team-id`); without it PACK explains the requirement rather than
  producing a fake artifact.
- **macOS**: DMG/PKG builds require a macOS host.
- **Windows MSI**: requires Windows + WiX. Portable/NSIS EXEs cross-build from
  Linux/macOS; without wine the EXE metadata stamp is skipped (still a valid,
  working EXE).
- **Linux deb/rpm/AppImage**: require a Linux host.
- **Android release**: requires a keystore; PACK never fabricates signing
  identities. Debug APKs are the default and install side-by-side.
- **Next.js**: static export (`output: 'export'`) is required for web/desktop
  targets.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Missing dependencies for APK: …` | no JDK 21 / no `ANDROID_HOME` | `pack doctor`, install [Temurin](https://adoptium.net), set `ANDROID_HOME` |
| `Android SDK licenses were not accepted` | license agreements pending | `yes | sdkmanager --licenses` |
| `Unsupported archive format` | signature not recognized | verify the file; PACK supports ZIP/RAR/7Z/TAR/… |
| `p7zip` missing | RAR/7Z/AES-zip need 7-Zip | `sudo apt install p7zip-full` / `brew install p7zip` |
| `Another PACK build is already running` | stale lock after a crash | remove `~/.pack/cache/pack.lock` |
| npm install fails | network / proxy | `--offline` if cached, fix proxy env |
| Gradle download fails | restricted network | check access to `services.gradle.org`, `dl.google.com` |
| Wrong deliverable produced | ambiguous project root | `pack info` → `--project <path>` |

More: run any command with `--verbose`, and inspect the persistent build log
printed at the bottom of every failure panel.

## Implemented vs planned

**Implemented and tested** (this release):

- Archive engine: signature detection for 10 formats, encryption probing,
  layered extraction (pure-JS + system tools), full security model
- Project detection: 20+ framework signatures, multi-root resolution,
  package-manager detection
- Icon engine: favicon/manifest/HTML detection, ICO/BMP/SVG decoding,
  Android adaptive + iOS + desktop icon generation, branded fallbacks
- Build engine: dashboard UI, real subprocess streaming, typed errors,
  cleanup, signals, lock, reports
- **Web adapter** — end-to-end (vanilla + React/Vite verified)
- **Android adapter** — full pipeline; Gradle compile requires a real Android
  SDK (pipeline verified up to the Gradle invocation)
- **Windows/Linux desktop adapters** — end-to-end AppImage, DEB, portable EXE
  (cross-built from Linux, verified)
- macOS/iOS adapters — implemented, gated on macOS hosts (not verifiable in a
  Linux CI environment; honest platform gates instead of fake artifacts)

**Planned (adapter architecture is ready for them):**

- Flutter → apk/ipa/windows (adapter slot exists; reports `PLANNED` today)
- React Native → apk/ipa
- Cordova → apk
- Windows Store / MSIX, Flatpak, Snap targets

## Development & contributing

```bash
git clone <this repo> && cd pack-cli
npm install
npm test          # node:test suite (72 tests: units + integration)
npm link          # try your changes globally
```

Architecture:

```text
pack-cli/
├── bin/pack.js                  # executable entry
├── src/
│   ├── cli/
│   │   ├── commands/            # build, info, targets, doctor, config, cache
│   │   └── terminal/            # theme, banner, dashboard, prompts, summary
│   ├── core/
│   │   ├── archive-engine.js    # format sniffing, tools, encryption probe
│   │   ├── zip-inspector.js     # yauzl central-directory scanner
│   │   ├── extraction-engine.js # secure layered extraction
│   │   ├── project-detector.js  # framework/root detection
│   │   ├── build-engine.js      # pipeline orchestration
│   │   ├── dependency-manager.js# doctor checks + npm orchestration
│   │   ├── icon-engine.js       # detection, ICO/ICNS codecs, generation
│   │   ├── metadata-engine.js   # name/appId/version resolution
│   │   ├── output-manager.js    # naming, conflicts, artifact validation
│   │   └── errors.js            # PackError taxonomy
│   ├── adapters/
│   │   ├── base-adapter.js      # adapter contract
│   │   ├── web/                 # web adapter + shared web build
│   │   ├── android/             # Capacitor → Gradle
│   │   ├── ios/                 # Capacitor → Xcode
│   │   ├── desktop/             # shared Electron wrapper logic
│   │   ├── windows/ linux/ macos/
│   │   └── index.js             # target registry + aliases
│   ├── detectors/frameworks.js  # framework signature tables
│   ├── config/                  # defaults + pack.config.json loader
│   └── utilities/               # logger, fs, process, validation
├── templates/                   # electron main, pack.config template
├── assets/                      # fallback icon template
└── test/                        # node:test units + integration
```

Every adapter implements the same interface (`checkCompatibility`,
`checkEnvironment`, `getSteps`, `locateArtifact`, `nextSteps`) — adding a new
target means adding one adapter file and registering it in `adapters/index.js`.

PRs: keep `npm test` green, add tests for new behavior, and never claim an
adapter works until its pipeline actually builds and validates an artifact.

## License

MIT — see [LICENSE](LICENSE).

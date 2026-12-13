/**
 * PACK — icon engine.
 * Automatic application icon detection + generation:
 *  - searches favicon/logo/icon candidates, HTML <link> tags and manifests
 *  - selects the highest-quality, metadata-preferred source
 *  - decodes ICO (incl. embedded PNG and BMP/DIB frames) and rasterizes SVG
 *  - generates Android launcher densities + adaptive icons, iOS AppIcon,
 *    desktop PNG/ICO/ICNS sets, and a branded fallback icon when none found
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { walk } from '../utilities/fs-utils.js';
import { PackError } from '../core/errors.js';

const ICON_NAMES = [
  'favicon.ico', 'favicon.png', 'favicon.svg',
  'apple-touch-icon.png', 'apple-touch-icon-precomposed.png',
  'icon.png', 'icon.svg', 'logo.png', 'logo.svg',
  'android-chrome-512x512.png', 'safari-pinned-tab.svg'
];

const ICON_SEARCH_DIRS = ['', 'public', 'static', 'src', 'src/assets', 'assets', 'www', 'src/static'];

/** Scan a project root for icon candidates. */
export async function findIconCandidates(projectRoot) {
  const candidates = [];
  const seen = new Set();

  const add = (file, source) => {
    if (!file || seen.has(file)) return;
    seen.add(file);
    candidates.push({ path: file, source });
  };

  // 1) Well-known names in conventional directories.
  for (const dir of ICON_SEARCH_DIRS) {
    for (const name of ICON_NAMES) {
      const file = path.join(projectRoot, dir, name);
      try {
        const stat = await fsp.stat(file);
        if (stat.isFile()) {
          const sourceDir = dir === '' ? 'root' : dir;
          add(file, `well-known:${sourceDir}`);
        }
      } catch { /* absent */ }
    }
  }

  // 2) HTML <link> references (metadata-referenced icons rank higher).
  const htmlFiles = [];
  for (const rel of ['index.html', 'public/index.html', 'src/index.html', 'www/index.html']) {
    const file = path.join(projectRoot, rel);
    if (await fsp.stat(file).then((s) => s.isFile(), () => false)) htmlFiles.push(file);
  }
  for (const htmlFile of htmlFiles) {
    const html = await fsp.readFile(htmlFile, 'utf8').catch(() => '');
    const linkRe = /<link[^>]+>/gi;
    let match;
    while ((match = linkRe.exec(html)) !== null) {
      const tag = match[0];
      if (!/(rel\s*=\s*["'][^"']*(icon|apple-touch-icon|shortcut)[^"']*["'])/i.test(tag)) continue;
      const hrefMatch = tag.match(/href\s*=\s*["']([^"']+)["']/i);
      if (!hrefMatch) continue;
      const href = hrefMatch[1];
      if (/^(https?:)?\/\//i.test(href) || href.startsWith('data:')) continue; // remote/data icons skipped
      const clean = href.split('?')[0].split('#')[0];
      // Vite/webpack apps reference root-absolute paths ("/favicon.svg").
      // Resolve those against the project root and its asset directories.
      const searchBases = clean.startsWith('/')
        ? ['', 'public', 'static', 'www', 'src/public'].map((d) => path.join(projectRoot, d, clean.slice(1)))
        : [path.resolve(path.dirname(htmlFile), clean)];
      for (const resolved of searchBases) {
        if (resolved.startsWith(projectRoot)) add(resolved, 'html-link');
      }
    }
  }

  // 3) Web app manifests.
  for (const manifestRel of ['manifest.json', 'site.webmanifest', 'public/manifest.json', 'static/manifest.json']) {
    const file = path.join(projectRoot, manifestRel);
    const raw = await fsp.readFile(file, 'utf8').catch(() => null);
    if (!raw) continue;
    try {
      const manifest = JSON.parse(raw);
      for (const icon of manifest.icons || []) {
        if (!icon.src || /^(https?:)?\/\//i.test(icon.src)) continue;
        const resolved = path.resolve(path.dirname(file), icon.src);
        if (resolved.startsWith(projectRoot)) add(resolved, 'manifest');
      }
    } catch { /* malformed manifest ignored */ }
  }

  // 4) Existing platform icons (high fidelity for their platform).
  const platformIcons = [
    ['resources/icon.png', 'electron-resources'],
    ['build/icon.png', 'electron-build'],
    ['android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', 'android-existing'],
    ['ios/App/App/Assets.xcassets/AppIcon.appiconset/icon-1024.png', 'ios-existing']
  ];
  for (const [rel, source] of platformIcons) {
    const file = path.join(projectRoot, rel);
    if (await fsp.stat(file).then((s) => s.isFile(), () => false)) add(file, source);
  }

  return candidates;
}

const SOURCE_PRIORITY = {
  'html-link': 100,
  'manifest': 90,
  'android-existing': 85,
  'ios-existing': 85,
  'electron-resources': 80,
  'electron-build': 80
};

/** Score one candidate with real image metadata. Returns null when unreadable. */
async function scoreCandidate(candidate) {
  try {
    const metadata = await sharp(candidate.path).metadata();
    const width = metadata.width || 0;
    const height = metadata.height || 0;
    if (!width || !height) return null;
    const format = metadata.format || path.extname(candidate.path).slice(1).toLowerCase();
    let score = SOURCE_PRIORITY[candidate.source] ?? 40;
    score += Math.min(50, Math.round((width * height) / 4096)); // resolution bonus
    if (format === 'svg') score += 30;                          // scalable → sharp output
    if (format === 'ico') score += 5;                           // often multi-size
    const aspect = width / height;
    if (aspect < 0.8 || aspect > 1.25) score -= 25;             // penalize non-square
    return { ...candidate, width, height, format, score };
  } catch {
    return null;
  }
}

/**
 * Select the best icon among candidates.
 * @param {{path: string}|null} override explicit --icon override
 */
export async function selectIcon(candidates, { override = null } = {}) {
  if (override) {
    const metadata = await sharp(override).metadata()
      .catch(() => { throw new PackError('INPUT_INVALID', `Icon override is not a readable image: ${override}`); });
    return {
      path: override, source: 'override', width: metadata.width, height: metadata.height,
      format: metadata.format || 'png', score: Infinity
    };
  }
  const scored = (await Promise.all(candidates.map(scoreCandidate))).filter(Boolean);
  scored.sort((a, b) => b.score - a.score);
  return scored[0] || null;
}

// ─── ICO decoding ─────────────────────────────────────────────────────────

/** Parse an ICO file into its directory entries. */
export function parseIco(buffer) {
  if (buffer.length < 6 || buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1) {
    return null;
  }
  const count = buffer.readUInt16LE(4);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    if (off + 16 > buffer.length) break;
    const width = buffer[off] || 256;
    const height = buffer[off + 1] || 256;
    const size = buffer.readUInt32LE(off + 8);
    const dataOffset = buffer.readUInt32LE(off + 12);
    if (dataOffset + size <= buffer.length) {
      entries.push({ width, height, size, dataOffset, format: buffer[dataOffset] === 0x89 ? 'png' : 'bmp' });
    }
  }
  return entries.length ? entries : null;
}

/** Decode one BMP/DIB frame from an ICO (32bpp BGRA, 24bpp BGR, 8bpp palette). */
export function decodeIcoBmp(buffer, entry) {
  const data = buffer.subarray(entry.dataOffset, entry.dataOffset + entry.size);
  if (data.length < 40) return null;
  const headerSize = data.readUInt32LE(0);
  const width = data.readInt32LE(4);
  const rawHeight = data.readInt32LE(8) / 2; // XOR + AND masks
  const bitCount = data.readUInt16LE(14);
  const clrUsed = data.readUInt32LE(32) || (bitCount <= 8 ? 1 << bitCount : 0);
  const pixelStart = headerSize + (bitCount <= 8 ? clrUsed * 4 : 0);
  if (width <= 0 || rawHeight <= 0) return null;

  const channels = 4;
  const out = Buffer.alloc(width * rawHeight * channels);
  const bytesPerRowIn = Math.floor((bitCount * width + 31) / 32) * 4;

  for (let y = 0; y < rawHeight; y += 1) {
    const rowIn = data.subarray(pixelStart + y * bytesPerRowIn, pixelStart + (y + 1) * bytesPerRowIn);
    const rowOut = rawHeight - 1 - y; // BMP rows are bottom-up
    for (let x = 0; x < width; x += 1) {
      const o = (rowOut * width + x) * channels;
      if (bitCount === 32) {
        out[o] = rowIn[x * 4 + 2];     // R
        out[o + 1] = rowIn[x * 4 + 1]; // G
        out[o + 2] = rowIn[x * 4 + 0]; // B
        const a = rowIn[x * 4 + 3];
        out[o + 3] = a;                // A
      } else if (bitCount === 24) {
        out[o] = rowIn[x * 3 + 2];
        out[o + 1] = rowIn[x * 3 + 1];
        out[o + 2] = rowIn[x * 3 + 0];
        out[o + 3] = 255;
      } else if (bitCount === 8) {
        const idx = rowIn[x];
        const p = headerSize + idx * 4;
        out[o] = data[p + 2];
        out[o + 1] = data[p + 1];
        out[o + 2] = data[p + 0];
        out[o + 3] = 255;
      } else {
        return null; // 1/4/16bpp legacy icons are not worth supporting
      }
    }
  }
  // Fully transparent alpha with real pixel data → treat as opaque.
  let anyAlpha = false;
  for (let i = 3; i < out.length; i += 4) { if (out[i] !== 0) { anyAlpha = true; break; } }
  if (!anyAlpha) for (let i = 3; i < out.length; i += 4) out[i] = 255;

  return { width, height: rawHeight, data: out };
}

/** Extract the best (largest) usable frame of an ICO as PNG bytes. */
export async function extractIcoBest(buffer) {
  const entries = parseIco(buffer);
  if (!entries) return null;
  const sorted = [...entries].sort((a, b) => (b.width * b.height) - (a.width * a.height));
  for (const entry of sorted) {
    if (entry.format === 'png') {
      return { buffer: buffer.subarray(entry.dataOffset, entry.dataOffset + entry.size), format: 'png', width: entry.width, height: entry.height };
    }
    const decoded = decodeIcoBmp(buffer, entry);
    if (decoded) {
      const png = await sharp(decoded.data, { raw: { width: decoded.width, height: decoded.height, channels: 4 } })
        .png().toBuffer();
      return { buffer: png, format: 'png', width: decoded.width, height: decoded.height };
    }
  }
  return null;
}

// ─── Master icon preparation ──────────────────────────────────────────────

const MASTER_SIZE = 1024;

/** Load any supported source (png/svg/ico/webp/jpeg) into PNG bytes ≥1024. */
async function loadSourcePng(selection) {
  if (selection.format === 'ico') {
    const buffer = await fsp.readFile(selection.path);
    const best = await extractIcoBest(buffer);
    if (best) return { png: best.buffer, width: best.width, height: best.height };
    throw new PackError('INPUT_INVALID', `Could not decode any frame of icon: ${selection.path}`);
  }
  if (selection.format === 'svg') {
    const metadata = await sharp(selection.path).metadata();
    const base = metadata.width || 512;
    const density = Math.min(2400, Math.max(72, Math.ceil((72 * MASTER_SIZE) / base)));
    const png = await sharp(selection.path, { density }).resize(MASTER_SIZE, MASTER_SIZE, { fit: 'inside' }).png().toBuffer();
    return { png, width: MASTER_SIZE, height: MASTER_SIZE };
  }
  const png = await sharp(selection.path).png().toBuffer();
  return { png, width: selection.width, height: selection.height };
}

/**
 * Produce a 1024×1024 master PNG plus the dominant background color.
 * Non-square sources are contained (never stretched) preserving branding.
 */
export async function prepareMasterIcon(selection) {
  let source;
  if (selection) {
    source = await loadSourcePng(selection).catch((err) => {
      if (err instanceof PackError) throw err;
      throw new PackError('INPUT_INVALID', `Icon "${selection.path}" could not be decoded`, { cause: err });
    });
  } else {
    source = null;
  }

  if (!source) {
    return null; // caller generates fallback
  }

  const image = sharp(source.png);
  const meta = await image.metadata();
  const width = meta.width || MASTER_SIZE;
  const height = meta.height || MASTER_SIZE;
  const aspect = width / height;

  let master;
  if (Math.abs(aspect - 1) <= 0.02 && Math.min(width, height) >= 512) {
    // already square & large enough — direct resize
    master = await sharp(source.png).resize(MASTER_SIZE, MASTER_SIZE, { fit: 'cover' }).png().toBuffer();
  } else {
    // contain with transparent padding (no distortion)
    const inner = Math.round(MASTER_SIZE * 0.86);
    master = await sharp(source.png)
      .resize(inner, inner, { fit: 'inside', withoutEnlargement: false })
      .png().toBuffer()
      .then((buf) => sharp({
        create: { width: MASTER_SIZE, height: MASTER_SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
      }).composite([{ input: buf, gravity: 'center' }]).png().toBuffer());
  }

  const stats = await sharp(source.png).stats();
  const dom = stats.dominant || { r: 107, g: 114, b: 128 };
  const backgroundColor = `#${[dom.r, dom.g, dom.b].map((c) => Math.max(24, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;

  return { master, backgroundColor };
}

/** Professional branded fallback icon (gradient tile + monogram). */
export async function generateFallbackIcon({ name }) {
  const letter = String(name || 'P').trim().charAt(0).toUpperCase() || 'P';
  const svg = `<svg width="1024" height="1024" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#8B5CF6"/>
      <stop offset="55%" stop-color="#6366F1"/>
      <stop offset="100%" stop-color="#22D3EE"/>
    </linearGradient>
    <linearGradient id="shine" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.25"/>
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.02"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.10"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="1024" height="1024" rx="216" fill="url(#bg)"/>
  <rect x="0" y="0" width="1024" height="1024" rx="216" fill="url(#shine)"/>
  <text x="512" y="512" font-family="DejaVu Sans, Arial, sans-serif" font-size="520" font-weight="bold"
        fill="#ffffff" text-anchor="middle" dominant-baseline="central">${letter}</text>
</svg>`;
  const master = await sharp(Buffer.from(svg)).png().toBuffer();
  return { master, backgroundColor: '#6366F1' };
}

// ─── Output generators ────────────────────────────────────────────────────

async function renderPng(masterBuffer, size) {
  return sharp(masterBuffer).resize(size, size, { fit: 'cover' }).png().toBuffer();
}

/** Android launcher icon densities + adaptive icon layers. */
export async function generateAndroidIcons(master, resDir, { backgroundColor = '#6366F1', adaptive = true } = {}) {
  const densities = [
    ['mipmap-mdpi', 48], ['mipmap-hdpi', 72], ['mipmap-xhdpi', 96],
    ['mipmap-xxhdpi', 144], ['mipmap-xxxhdpi', 192]
  ];
  const written = [];
  for (const [dir, size] of densities) {
    const out = path.join(resDir, dir);
    await fsp.mkdir(out, { recursive: true });
    const png = await renderPng(master, size);
    await fsp.writeFile(path.join(out, 'ic_launcher.png'), png);
    await fsp.writeFile(path.join(out, 'ic_launcher_round.png'), png);
    written.push(path.join(dir, 'ic_launcher.png'));
  }

  if (adaptive) {
    const fgDensities = [
      ['mipmap-mdpi', 108], ['mipmap-hdpi', 162], ['mipmap-xhdpi', 216],
      ['mipmap-xxhdpi', 324], ['mipmap-xxxhdpi', 432]
    ];
    for (const [dir, size] of fgDensities) {
      const out = path.join(resDir, dir);
      await fsp.mkdir(out, { recursive: true });
      // content occupies the 66dp safe zone of the 108dp layer (~61%)
      const inner = Math.round(size * 0.61);
      const content = await sharp(master).resize(inner, inner, { fit: 'inside' }).png().toBuffer();
      const layer = await sharp({
        create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
      }).composite([{ input: content, gravity: 'center' }]).png().toBuffer();
      await fsp.writeFile(path.join(out, 'ic_launcher_foreground.png'), layer);
      written.push(path.join(dir, 'ic_launcher_foreground.png'));
    }
    // adaptive icon definition + background color
    const anyDpiDir = path.join(resDir, 'mipmap-anydpi-v26');
    await fsp.mkdir(anyDpiDir, { recursive: true });
    const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
    await fsp.writeFile(path.join(anyDpiDir, 'ic_launcher.xml'), adaptiveXml);
    await fsp.writeFile(path.join(anyDpiDir, 'ic_launcher_round.xml'), adaptiveXml);
    const valuesDir = path.join(resDir, 'values');
    await fsp.mkdir(valuesDir, { recursive: true });
    const colorsPath = path.join(valuesDir, 'ic_launcher_background.xml');
    const colorsXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">${backgroundColor}</color>
</resources>
`;
    await fsp.writeFile(colorsPath, colorsXml);
    written.push('mipmap-anydpi-v26/ic_launcher.xml');
  }
  return written;
}

/** iOS AppIcon.appiconset — single 1024 icon (modern Xcode). */
export async function generateIosIcons(master, appIconSetDir) {
  await fsp.mkdir(appIconSetDir, { recursive: true });
  const png = await renderPng(master, 1024);
  await fsp.writeFile(path.join(appIconSetDir, 'icon-1024.png'), png);
  const contents = {
    images: [{ filename: 'icon-1024.png', idi: 'universal', platform: 'ios', size: '1024x1024' }],
    info: { author: 'pack-cli', version: 1 }
  };
  await fsp.writeFile(path.join(appIconSetDir, 'Contents.json'), JSON.stringify(contents, null, 2));
  return ['icon-1024.png'];
}

/** Encode a set of PNGs into a multi-size .ico (PNG-compressed entries). */
export function encodeIco(pngs) {
  // pngs: [{size, data}] sorted ascending
  const count = pngs.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  const entries = [];
  let offset = 6 + count * 16;
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;  // palette
    entry[3] = 0;  // reserved
    entry.writeUInt16LE(1, 4);  // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

/** Encode a set of PNGs into an Apple .icns. */
export function encodeIcns(pngs) {
  const TYPE_BY_SIZE = { 16: 'icp4', 32: 'icp5', 128: 'ic07', 256: 'ic08', 512: 'ic09', 1024: 'ic10' };
  const chunks = [];
  for (const { size, data } of pngs) {
    const type = TYPE_BY_SIZE[size];
    if (!type) continue;
    const chunkHeader = Buffer.alloc(8);
    chunkHeader.write(type, 0, 'latin1');
    chunkHeader.writeUInt32LE(8 + data.length, 4);
    chunks.push(chunkHeader, data);
  }
  const total = 8 + chunks.reduce((sum, c) => sum + c.length, 0);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 'latin1');
  header.writeUInt32LE(total, 4);
  return Buffer.concat([header, ...chunks]);
}

/** Desktop icon set: 512 PNG + .ico (win) + .icns (mac). */
export async function generateDesktopIcons(master, outDir) {
  await fsp.mkdir(outDir, { recursive: true });
  const written = [];
  const png512 = await renderPng(master, 512);
  await fsp.writeFile(path.join(outDir, 'icon.png'), png512);
  written.push('icon.png');

  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = [];
  for (const size of sizes) {
    pngs.push({ size, data: await renderPng(master, size) });
  }
  const ico = encodeIco(pngs.slice(-5)); // 48..256 fit; PNG entries require ≤256
  await fsp.writeFile(path.join(outDir, 'icon.ico'), ico);
  written.push('icon.ico');

  const icnsSizes = [16, 32, 128, 256, 512, 1024];
  const icnsPngs = [];
  for (const size of icnsSizes) {
    icnsPngs.push({ size, data: await renderPng(master, size) });
  }
  const icns = encodeIcns(icnsPngs);
  await fsp.writeFile(path.join(outDir, 'icon.icns'), icns);
  written.push('icon.icns');

  return written;
}

/**
 * One-call icon pipeline used by adapters.
 * @returns {{master, backgroundColor, source: string|null, files: string[]}}
 */
export async function buildIconAssets(projectRoot, { iconOverride = null, appName = 'Application', resDirs = {} } = {}) {
  const candidates = iconOverride ? [] : await findIconCandidates(projectRoot);
  const selection = await selectIcon(candidates, { override: iconOverride });
  const prepared = await prepareMasterIcon(selection);
  const master = prepared?.master || (await generateFallbackIcon({ name: appName })).master;
  const backgroundColor = prepared?.backgroundColor || '#6366F1';

  const files = {};
  if (resDirs.android) files.android = await generateAndroidIcons(master, resDirs.android, { backgroundColor });
  if (resDirs.ios) files.ios = await generateIosIcons(master, resDirs.ios);
  if (resDirs.desktop) files.desktop = await generateDesktopIcons(master, resDirs.desktop);

  return {
    master,
    backgroundColor,
    source: selection ? path.relative(projectRoot, selection.path) || selection.path : null,
    sourceNote: selection ? null : 'no icon found in project — PACK generated a branded fallback',
    files
  };
}

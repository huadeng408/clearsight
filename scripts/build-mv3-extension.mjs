#!/usr/bin/env node
/**
 * Builds the standalone Chrome MV3 Extension (`dist-ext/`) with ZERO remote-script URLs
 * (`firebase/auth/web-extension` isolated from Web App Check) and packages `clearsight-mv3-extension.zip`.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { zipSync } from 'fflate';

const ROOT = process.cwd();
const DIST_WEB = path.join(ROOT, 'dist');
const DIST_EXT = path.join(ROOT, 'dist-ext');
const PUBLIC_ICONS = path.join(ROOT, 'public', 'icons');
const HANDOFF_DIR = path.join(ROOT, 'handoff');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcVal = crc32(Buffer.concat([typeBuf, data]));
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crcVal, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateCrispLensIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const center = (size - 1) / 2;
  const outerR = size * 0.36;
  const innerR = size * 0.14;
  const cornerR = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowOffset + 1 + x * 4;
      const dx = Math.max(Math.abs(x - center) - (size / 2 - cornerR), 0);
      const dy = Math.max(Math.abs(y - center) - (size / 2 - cornerR), 0);
      if (Math.hypot(dx, dy) > cornerR) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const dist = Math.hypot(x - center, y - center);
      const onRing = Math.abs(dist - outerR) <= Math.max(1.2, size * 0.075);
      const inPupil = dist <= innerR;

      if (inPupil) {
        raw[px] = 13;
        raw[px + 1] = 122;
        raw[px + 2] = 95;
        raw[px + 3] = 255;
      } else if (onRing) {
        raw[px] = 255;
        raw[px + 1] = 255;
        raw[px + 2] = 255;
        raw[px + 3] = 255;
      } else {
        raw[px] = 18;
        raw[px + 1] = 19;
        raw[px + 2] = 22;
        raw[px + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function collectFilesForZip(baseDir, relPrefix = '', map = {}) {
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const full = path.join(baseDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectFilesForZip(full, rel, map);
    } else {
      map[rel] = new Uint8Array(fs.readFileSync(full));
    }
  }
  return map;
}

function assertZeroMv3RemoteScriptUrls(dir) {
  const banned = [
    /apis\.google\.com\/js\/api\.js/,
    /google\.com\/recaptcha\/enterprise\.js/,
    /fonts\.googleapis\.com/,
  ];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      assertZeroMv3RemoteScriptUrls(full);
    } else if (/\.(js|html)$/.test(entry.name)) {
      const txt = fs.readFileSync(full, 'utf8');
      for (const re of banned) {
        if (re.test(txt)) {
          throw new Error(`MV3 remote-code policy violation in ${entry.name}: matched ${re}`);
        }
      }
    }
  }
}

async function main() {
  // 1. Ensure crisp icons exist in public/icons
  fs.mkdirSync(PUBLIC_ICONS, { recursive: true });
  for (const sz of [16, 32, 48, 128]) {
    fs.writeFileSync(path.join(PUBLIC_ICONS, `icon-${sz}.png`), generateCrispLensIconPng(sz));
  }
  if (fs.existsSync(DIST_WEB)) {
    copyDirRecursive(PUBLIC_ICONS, path.join(DIST_WEB, 'icons'));
  }

  // 2. Build clean MV3 Side Panel (`sidepanel.html` -> `dist-ext/`) isolated from Web App Check & public/judge-kit
  fs.rmSync(DIST_EXT, { recursive: true, force: true });
  await build({
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    plugins: [react()],
    base: './',
    build: {
      emptyOutDir: true,
      outDir: DIST_EXT,
      target: 'es2022',
      rollupOptions: {
        input: {
          sidepanel: path.join(ROOT, 'sidepanel.html'),
        },
      },
    },
  });

  copyDirRecursive(PUBLIC_ICONS, path.join(DIST_EXT, 'icons'));

  // 3. Bundle self-contained MV3 background.js & contentScript.js
  for (const entry of [
    { name: 'background', src: 'src/extension/background.ts', fileName: 'background.js' },
    { name: 'contentScript', src: 'src/extension/contentScript.ts', fileName: 'contentScript.js' },
  ]) {
    await build({
      configFile: false,
      logLevel: 'warn',
      publicDir: false,
      build: {
        emptyOutDir: false,
        outDir: DIST_EXT,
        target: 'es2022',
        lib: {
          entry: path.join(ROOT, entry.src),
          name: entry.name,
          formats: ['iife'],
          fileName: () => entry.fileName,
        },
      },
    });
  }

  // 4. Write MV3 manifest.json (synced dynamically with package.json version)
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const manifest = {
    manifest_version: 3,
    name: 'ClearSight — Hybrid AI Dark-Pattern & Contract Cliff X-Ray',
    version: pkgVersion,
    description:
      'Unmasks deceptive subscription UI traps on-device via Gemini Nano and verifies fine-print billing cliffs via Cloud Python.',
    permissions: ['sidePanel', 'activeTab', 'scripting', 'storage'],
    host_permissions: ['http://*/*', 'https://*/*'],
    background: {
      service_worker: 'background.js',
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
    action: {
      default_title: 'Open ClearSight Hybrid X-Ray',
      default_icon: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
        128: 'icons/icon-128.png',
      },
    },
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
    content_scripts: [
      {
        matches: ['http://*/*', 'https://*/*'],
        js: ['contentScript.js'],
        run_at: 'document_idle',
      },
    ],
    commands: {
      _execute_action: {
        suggested_key: {
          default: 'Alt+Shift+S',
        },
        description: 'Toggle ClearSight Hybrid X-Ray Side Panel',
      },
    },
  };

  fs.writeFileSync(path.join(DIST_EXT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  // 5. Hard MV3 zero-remote-code & zero-fixture-bloat compliance audit
  assertZeroMv3RemoteScriptUrls(DIST_EXT);
  if (fs.existsSync(path.join(DIST_EXT, 'judge-kit'))) {
    throw new Error('MV3 bundle contamination: public/judge-kit leaked into dist-ext/');
  }

  // 6. Package clearsight-mv3-extension.zip into handoff/
  const zipEntries = collectFilesForZip(DIST_EXT);
  const zipped = zipSync(zipEntries, { level: 9 });
  fs.mkdirSync(HANDOFF_DIR, { recursive: true });
  fs.writeFileSync(path.join(HANDOFF_DIR, 'clearsight-mv3-extension.zip'), zipped);

  console.log(
    `[build-mv3-extension] Verified MV3 zero-remote-code & packaged dist-ext/ (${Object.keys(zipEntries).length} files, ${zipped.byteLength} bytes).`,
  );
}

main().catch((err) => {
  console.error('[build-mv3-extension] FAILED:', err);
  process.exit(1);
});

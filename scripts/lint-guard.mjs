#!/usr/bin/env node
/**
 * Local CI Secret & Code Hygiene Scanner (`npm run lint`).
 * Fails closed if any tracked/source file contains hardcoded Google API keys,
 * private keys, build-time App Check debug token env vars, forbidden number-flow imports,
 * localhost deadlinks, or `.value` reads in `domClusterResolver.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SCAN_DIRS = ['src', 'tests', 'scripts', 'public'];
const ROOT_FILES = [
  '.env.example',
  'index.html',
  'sidepanel.html',
  'package.json',
  'firebase.json',
  'firestore.rules',
];

const FORBIDDEN_PATTERNS = [
  { name: 'Hardcoded Google API Key', regex: /AIza[0-9A-Za-z_-]{33}/ },
  { name: 'Private Key Header', regex: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/ },
  {
    name: 'Build-time bundled App Check Debug Token env',
    regex: new RegExp('VITE_FIREBASE_APPCHECK_' + 'DEBUG_TOKEN'),
  },
  { name: 'Forbidden number-flow package', regex: new RegExp('@number-flow' + '/react') },
  { name: 'Hardcoded 127.0.0.1 UI Deadlink', regex: /http:\/\/127\.0\.0\.1:\d+/ },
];

const VALUE_READ_REGEX = /\.(?:value|defaultValue)\b/;

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx|js|mjs|json|html|css|rules|example)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const files = [
  ...ROOT_FILES.map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f)),
  ...SCAN_DIRS.flatMap((d) => walkFiles(path.join(ROOT, d))),
];

let violations = 0;
for (const file of files) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (rel === 'scripts/lint-guard.mjs') continue;
  const content = fs.readFileSync(file, 'utf8');
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.regex.test(content)) {
      console.error(`[LINT FAIL] ${rel}: matched ${rule.name}`);
      violations++;
    }
  }
  if (rel === 'src/core/domClusterResolver.ts' && VALUE_READ_REGEX.test(stripComments(content))) {
    console.error(`[LINT FAIL] ${rel}: forbidden .value read in zero-PII DOM cluster resolver`);
    violations++;
  }
}

if (violations > 0) {
  process.exit(1);
}
console.log(`[lint-guard] Scanned ${files.length} files: 0 secret/hygiene violations.`);

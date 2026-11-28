import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Seam S3.4: domClusterResolver source enforces zero .value / .defaultValue reads on user inputs', () => {
  const resolverPath = path.resolve(process.cwd(), 'src/core/domClusterResolver.ts');
  const raw = fs.readFileSync(resolverPath, 'utf8');
  const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/\.(?:value|defaultValue)\b/.test(codeOnly), false);
});

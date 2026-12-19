/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('clientDelete.ts does not import xlsx or clientImport directly', () => {
  const sourcePath = path.resolve(process.cwd(), 'src/utils/clientDelete.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');

  assert.doesNotMatch(source, /from\s+['"]xlsx['"]/);
  assert.doesNotMatch(source, /import\s*\(\s*['"]xlsx['"]\s*\)/);
  assert.doesNotMatch(source, /clientImport/);
});

test('clientDelete.ts only imports type-only definitions', () => {
  const sourcePath = path.resolve(process.cwd(), 'src/utils/clientDelete.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const importLines = source.match(/^\s*import\b.+$/gm) || [];

  for (const line of importLines) {
    assert.match(line, /^\s*import\s+type\b/, `Expected type-only import, found: ${line}`);
  }
});

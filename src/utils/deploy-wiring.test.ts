/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { normalizeApiBase, apiUrl } from '../lib/apiBase.ts';
import {
  DEFAULT_ALLOWED_ORIGINS,
  REQUIRED_PRODUCTION_ENV_VARS,
  createExpressApp,
  getAllowedOrigins,
  getMissingProductionEnv,
  resetServerState,
  validateProductionEnv,
} from '../../server.ts';

const GITHUB_PAGES_BASE = '/Syst-me-de-Gestion-Interne-ERP/';
const CHECK_SCRIPT_PATH = path.resolve(process.cwd(), 'scripts/check-api-url.mjs');
const DIST_INDEX_PATH = path.resolve(process.cwd(), 'dist/index.html');

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let savedAllowedOrigins: string | undefined;

test.before(async () => {
  savedAllowedOrigins = process.env.ALLOWED_ORIGINS;
  delete process.env.ALLOWED_ORIGINS;

  tempStorePath = path.join(os.tmpdir(), `devnapp-deploy-test-${process.pid}-${Date.now()}.json`);
  resetServerState({ storePath: tempStorePath });
  const app = await createExpressApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (savedAllowedOrigins === undefined) {
    delete process.env.ALLOWED_ORIGINS;
  } else {
    process.env.ALLOWED_ORIGINS = savedAllowedOrigins;
  }
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

test('normalizeApiBase and apiUrl handle unset, trailing slashes, and absolute URLs', () => {
  assert.equal(normalizeApiBase(undefined), '');
  assert.equal(normalizeApiBase(null), '');
  assert.equal(normalizeApiBase(''), '');
  assert.equal(normalizeApiBase('   '), '');
  assert.equal(normalizeApiBase('https://api.example.com'), 'https://api.example.com');
  assert.equal(normalizeApiBase('https://api.example.com/'), 'https://api.example.com');
  assert.equal(normalizeApiBase('  https://api.example.com///  '), 'https://api.example.com');

  assert.equal(apiUrl('/api/users', ''), '/api/users');
  assert.equal(apiUrl('api/users', ''), '/api/users');
  assert.equal(apiUrl('/api/users', 'https://api.example.com///'), 'https://api.example.com/api/users');
  assert.equal(apiUrl('api/users', 'https://api.example.com/'), 'https://api.example.com/api/users');
  assert.equal(apiUrl('https://other.example/hook', 'https://api.example.com'), 'https://other.example/hook');
});

test('check-api-url.mjs fails when VITE_API_URL is empty or invalid and succeeds when set', () => {
  const emptyRun = spawnSync(process.execPath, [CHECK_SCRIPT_PATH], {
    env: { ...process.env, VITE_API_URL: '' },
    encoding: 'utf8',
  });
  assert.notEqual(emptyRun.status, 0);

  const missingEnv = { ...process.env };
  delete missingEnv.VITE_API_URL;
  const missingRun = spawnSync(process.execPath, [CHECK_SCRIPT_PATH], {
    env: missingEnv,
    encoding: 'utf8',
  });
  assert.notEqual(missingRun.status, 0);

  const invalidRun = spawnSync(process.execPath, [CHECK_SCRIPT_PATH], {
    env: { ...process.env, VITE_API_URL: 'ftp://invalid.example' },
    encoding: 'utf8',
  });
  assert.notEqual(invalidRun.status, 0);

  const validRun = spawnSync(process.execPath, [CHECK_SCRIPT_PATH], {
    env: { ...process.env, VITE_API_URL: 'https://api.example.com/' },
    encoding: 'utf8',
  });
  assert.equal(validRun.status, 0);
});

test('getAllowedOrigins defaults cleanly and strips wildcard entries', () => {
  assert.deepEqual(getAllowedOrigins(''), DEFAULT_ALLOWED_ORIGINS);
  assert.deepEqual(getAllowedOrigins('   '), DEFAULT_ALLOWED_ORIGINS);
  assert.deepEqual(
    getAllowedOrigins('https://a.example/, *, http://localhost:8085///'),
    ['https://a.example', 'http://localhost:8085']
  );
  assert.equal(getAllowedOrigins('*,https://a.example').includes('*'), false);
});

test('CORS allows configured origins on preflight OPTIONS without credentials', async () => {
  const allowed = [
    'https://abdelilahibba.github.io',
    'http://localhost:8085',
    'http://localhost:9000',
  ];

  for (const origin of allowed) {
    const res = await fetch(`${baseUrl}/api/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization, Content-Type',
      },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
    const allowMethods = res.headers.get('access-control-allow-methods') || '';
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.ok(allowMethods.includes(method), `Expected ${method} in ${allowMethods}`);
    }
    const allowHeaders = (res.headers.get('access-control-allow-headers') || '').toLowerCase();
    assert.ok(allowHeaders.includes('authorization'));
    assert.ok(allowHeaders.includes('content-type'));
  }
});

test('CORS rejects unlisted origins by omitting Allow-Origin header', async () => {
  const preflight = await fetch(`${baseUrl}/api/health`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://evil.example',
      'Access-Control-Request-Method': 'GET',
    },
  });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);

  const getRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(getRes.headers.get('access-control-allow-origin'), null);
});

test('Production fail-fast rejects missing required env vars without leaking secret values', async () => {
  const secretValue = 'super-secret-value-should-never-appear';
  assert.doesNotThrow(() => validateProductionEnv({ NODE_ENV: 'development' }));

  const partialEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    SQL_PASSWORD: secretValue,
  };
  const missing = getMissingProductionEnv(partialEnv);
  assert.deepEqual(missing, ['SQL_HOST', 'SQL_USER', 'SQL_DB_NAME', 'SESSION_SECRET']);

  assert.throws(
    () => validateProductionEnv(partialEnv),
    (err: Error) => {
      assert.ok(err.message.includes('SQL_HOST'));
      assert.ok(err.message.includes('SQL_USER'));
      assert.ok(err.message.includes('SQL_DB_NAME'));
      assert.ok(err.message.includes('SESSION_SECRET'));
      assert.ok(!err.message.includes(secretValue));
      return true;
    }
  );

  const fullEnv: NodeJS.ProcessEnv = { NODE_ENV: 'production' };
  for (const name of REQUIRED_PRODUCTION_ENV_VARS) {
    fullEnv[name] = 'configured';
  }
  assert.deepEqual(getMissingProductionEnv(fullEnv), []);
  assert.doesNotThrow(() => validateProductionEnv(fullEnv));

  const savedNodeEnv = process.env.NODE_ENV;
  const savedVars = Object.fromEntries(
    REQUIRED_PRODUCTION_ENV_VARS.map((k) => [k, process.env[k]])
  );
  try {
    process.env.NODE_ENV = 'production';
    for (const k of REQUIRED_PRODUCTION_ENV_VARS) delete process.env[k];
    await assert.rejects(() => createExpressApp(), /Missing required production environment variables/);
  } finally {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    for (const k of REQUIRED_PRODUCTION_ENV_VARS) {
      if (savedVars[k] === undefined) delete process.env[k];
      else process.env[k] = savedVars[k];
    }
  }
});

test('Built dist/index.html references local assets under GitHub Pages base path', () => {
  assert.ok(
    fs.existsSync(DIST_INDEX_PATH),
    'dist/index.html not found — run npm run build before npm test'
  );
  const html = fs.readFileSync(DIST_INDEX_PATH, 'utf8');
  const assetRefs = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].map((m) => m[1]);
  const localRefs = assetRefs.filter(
    (ref) => !/^https?:\/\//i.test(ref) && !ref.startsWith('data:') && !ref.startsWith('#')
  );
  assert.ok(localRefs.length > 0, 'Expected at least one local asset reference in dist/index.html');
  for (const ref of localRefs) {
    assert.ok(
      ref.startsWith(GITHUB_PAGES_BASE),
      `Expected asset "${ref}" to start with "${GITHUB_PAGES_BASE}"`
    );
  }
});

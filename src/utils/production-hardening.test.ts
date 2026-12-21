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
import {
  REQUIRED_PRODUCTION_ENV_VARS,
  createExpressApp,
  resetServerState,
} from '../../server.ts';
import { parseClientImportRows } from './clientImport.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-prod-hardening-${process.pid}-${Date.now()}.json`);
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
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

test('Security headers are set, X-Powered-By is disabled, and HSTS is omitted over plain HTTP', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(res.headers.get('x-dns-prefetch-control'), 'off');
  assert.equal(
    res.headers.get('permissions-policy'),
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  );
  assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-frame-options'), null);
  assert.equal(res.headers.get('strict-transport-security'), null);
});

test('Unknown /api routes return JSON 404 instead of SPA HTML', async () => {
  const res = await fetch(`${baseUrl}/api/does-not-exist-check`);
  assert.equal(res.status, 404);
  assert.ok((res.headers.get('content-type') || '').includes('application/json'));
  const body = (await res.json()) as { success: boolean; error: string };
  assert.equal(body.success, false);
  assert.equal(typeof body.error, 'string');
});

test('GET /api/auth/bootstrap-status does not expose envConfigured', async () => {
  const res = await fetch(`${baseUrl}/api/auth/bootstrap-status`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.success, true);
  assert.equal('envConfigured' in body, false);
});

test('Production mode omits internal health metadata, disables default localhost CORS, and enables HSTS on HTTPS', async () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedOrigins = process.env.ALLOWED_ORIGINS;
  const savedSql = Object.fromEntries(REQUIRED_PRODUCTION_ENV_VARS.map((k) => [k, process.env[k]]));

  let prodServer: http.Server | undefined;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOWED_ORIGINS;
    for (const k of REQUIRED_PRODUCTION_ENV_VARS) {
      process.env[k] = 'placeholder-for-unit-test';
    }
    const prodApp = await createExpressApp();
    prodServer = http.createServer(prodApp);
    await new Promise<void>((resolve) => prodServer!.listen(0, '127.0.0.1', () => resolve()));
    const prodUrl = `http://127.0.0.1:${(prodServer.address() as { port: number }).port}`;

    // Health omits storage and updatedAt in production and sets HSTS when forwarded proto is https
    const healthRes = await fetch(`${prodUrl}/api/health`, {
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(
      healthRes.headers.get('strict-transport-security'),
      'max-age=31536000; includeSubDomains'
    );
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthBody.status, 'ok');
    assert.equal('storage' in healthBody, false);
    assert.equal('updatedAt' in healthBody, false);

    // Localhost default origins are excluded in production when ALLOWED_ORIGINS is unset
    const localhostCors = await fetch(`${prodUrl}/api/health`, {
      headers: { Origin: 'http://localhost:8085' },
    });
    assert.equal(localhostCors.headers.get('access-control-allow-origin'), null);

    // Production HTTPS default origin remains allowed
    const allowedCors = await fetch(`${prodUrl}/api/health`, {
      headers: { Origin: 'https://abdelilahibba.github.io' },
    });
    assert.equal(allowedCors.headers.get('access-control-allow-origin'), 'https://abdelilahibba.github.io');
  } finally {
    if (prodServer) {
      await new Promise<void>((resolve) => prodServer!.close(() => resolve()));
    }
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    if (savedOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = savedOrigins;
    for (const k of REQUIRED_PRODUCTION_ENV_VARS) {
      if (savedSql[k] === undefined) delete process.env[k];
      else process.env[k] = savedSql[k];
    }
  }
});

test('parseClientImportRows ignores prototype-polluting spreadsheet header keys', () => {
  const row = JSON.parse(
    '{"company":"Safe Corp","__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2}}'
  );
  const preview = parseClientImportRows([row], []);
  assert.equal(preview.valid.length, 1);
  assert.equal(preview.valid[0].data.raison_sociale, 'Safe Corp');
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

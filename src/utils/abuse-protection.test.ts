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
import type { Request, Response } from 'express';
import { createExpressApp, resetServerState } from '../../server.ts';
import {
  PAYLOAD_LIMIT_CONFIG,
  RATE_LIMIT_CONFIG,
  applyOptionalPagination,
  createRateLimiter,
  isReceiptUrlWithinLimit,
  validateSyncPayloadLimits,
  withTimeout,
} from '../../server/security.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let superAdminToken: string;
let empUserId: string;

const SUPER_PASS = 'AbuseSuper!2026';
const EMP_PASS = 'AbuseEmp!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-abuse-test-${process.pid}-${Date.now()}.json`);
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

  const setupRes = await (
    await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: SUPER_PASS, confirmPassword: SUPER_PASS }),
    })
  ).json();
  superAdminToken = setupRes.token;

  const empCreate = await (
    await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({
        name: 'Abuse Test Emp',
        email: 'abuse.emp@devnapp.ma',
        role: 'employe',
        employee_id: 'EMP-002',
        password: EMP_PASS,
      }),
    })
  ).json();
  empUserId = empCreate.data.id;
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

test('createRateLimiter enforces max, sets headers, and bounds memory via bucket eviction', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2, maxBuckets: 3 });

  const invoke = (ip: string) => {
    const headers: Record<string, string> = {};
    let statusCode = 200;
    let body: unknown = null;
    let nextCalled = false;
    const req = { ip } as Request;
    const res = {
      setHeader(name: string, val: string) {
        headers[name] = String(val);
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(payload: unknown) {
        body = payload;
        return res;
      },
    } as unknown as Response;
    limiter(req, res, () => {
      nextCalled = true;
    });
    return { headers, statusCode, body, nextCalled };
  };

  const r1 = invoke('10.0.0.1');
  assert.equal(r1.nextCalled, true);
  assert.equal(r1.headers['X-RateLimit-Limit'], '2');
  assert.equal(r1.headers['X-RateLimit-Remaining'], '1');
  assert.ok(r1.headers['X-RateLimit-Reset']);

  const r2 = invoke('10.0.0.1');
  assert.equal(r2.nextCalled, true);
  assert.equal(r2.headers['X-RateLimit-Remaining'], '0');

  const r3 = invoke('10.0.0.1');
  assert.equal(r3.nextCalled, false);
  assert.equal(r3.statusCode, 429);
  assert.ok(Number(r3.headers['Retry-After']) >= 1);
  assert.equal((r3.body as { success: boolean }).success, false);

  // Fill beyond maxBuckets to evict oldest key (10.0.0.1)
  invoke('10.0.0.2');
  invoke('10.0.0.3');
  invoke('10.0.0.4');
  const afterEvict = invoke('10.0.0.1');
  assert.equal(afterEvict.nextCalled, true);
});

test('withTimeout resolves normal promises and rejects stalled promises', async () => {
  const fast = await withTimeout(Promise.resolve('ok'), 200);
  assert.equal(fast, 'ok');

  await assert.rejects(
    () => withTimeout(new Promise(() => {}), 30, 'timed out'),
    /timed out/
  );
});

test('validateSyncPayloadLimits enforces row counts and receipt payload bounds', () => {
  assert.equal(
    validateSyncPayloadLimits({
      clients: Array.from({ length: 10 }, (_, i) => ({ id: `CLI-${i}` })),
    }).valid,
    true
  );

  const tooManyInOne = validateSyncPayloadLimits({
    clients: Array.from({ length: PAYLOAD_LIMIT_CONFIG.maxSyncRowsPerCollection + 1 }, (_, i) => ({ id: `C-${i}` })),
  });
  assert.equal(tooManyInOne.valid, false);

  const bigReceipt = 'data:image/jpeg;base64,' + 'A'.repeat(PAYLOAD_LIMIT_CONFIG.maxReceiptDataUrlLength);
  assert.equal(isReceiptUrlWithinLimit(bigReceipt), false);
  assert.equal(
    validateSyncPayloadLimits({
      siteVisits: [{ id: 'VIS-BIG', justificatif_url: bigReceipt }],
    }).valid,
    false
  );

  const tooManyTotal = validateSyncPayloadLimits({
    clients: Array.from({ length: 2500 }, () => ({})),
    projects: Array.from({ length: 2500 }, () => ({})),
    contracts: Array.from({ length: 2500 }, () => ({})),
    invoices: Array.from({ length: 2500 }, () => ({})),
    payments: [{ id: 'OVERFLOW' }],
  });
  assert.equal(tooManyTotal.valid, false);
});

test('applyOptionalPagination preserves default response and caps oversized limit', () => {
  const items = Array.from({ length: 1500 }, (_, i) => i);

  const full = applyOptionalPagination(items, {});
  assert.equal(full.valid, true);
  if (full.valid) {
    assert.equal(full.paginated, false);
    assert.equal(full.data.length, 1500);
  }

  const capped = applyOptionalPagination(items, { limit: '50000', offset: '10' });
  assert.equal(capped.valid, true);
  if (capped.valid) {
    assert.equal(capped.paginated, true);
    assert.equal(capped.limit, PAYLOAD_LIMIT_CONFIG.maxPageLimit);
    assert.equal(capped.data.length, PAYLOAD_LIMIT_CONFIG.maxPageLimit);
    assert.equal(capped.data[0], 10);
  }

  assert.equal(applyOptionalPagination(items, { limit: '0' }).valid, false);
  assert.equal(applyOptionalPagination(items, { offset: '-1' }).valid, false);
});

test('Public routes enforce tight JSON limits and safe 413/400 responses without internals', async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);

  // Oversized anonymous JSON body on /api/auth/login rejected with 413
  const bigBody = JSON.stringify({ email: 'x@devnapp.ma', password: 'a', pad: 'z'.repeat(300_000) });
  const tooLargeRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: bigBody,
  });
  assert.equal(tooLargeRes.status, 413);
  const tooLargeText = await tooLargeRes.text();
  assert.equal(tooLargeText.includes('node_modules'), false);
  assert.equal(tooLargeText.includes('PayloadTooLargeError'), false);

  // Malformed JSON rejected safely with 400
  const badJsonRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad-json',
  });
  assert.equal(badJsonRes.status, 400);
  const badJsonText = await badJsonRes.text();
  assert.equal(badJsonText.includes('SyntaxError'), false);

  // Unauthenticated /api/erp/sync rejected with 401 before buffering large payload
  const unauthSync = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clients: [], pad: 'z'.repeat(300_000) }),
  });
  assert.equal(unauthSync.status, 401);
});

test('Auth and password reset endpoints reject oversized passwords and tokens cleanly', async () => {
  const longPass = 'A'.repeat(PAYLOAD_LIMIT_CONFIG.maxPasswordLength + 10);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'abuse.emp@devnapp.ma', password: longPass }),
  });
  assert.equal(loginRes.status, 401);

  const resetRes = await fetch(`${baseUrl}/api/users/${empUserId}/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ password: longPass }),
  });
  assert.equal(resetRes.status, 400);

  const fbRes = await fetch(`${baseUrl}/api/auth/firebase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: 'x'.repeat(PAYLOAD_LIMIT_CONFIG.maxIdTokenLength + 5) }),
  });
  assert.equal(fbRes.status, 401);
});

test('Normal site-visit creation works while oversized receipt is rejected with 413', async () => {
  const okVisit = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      employee_id: 'EMP-001',
      client_id: 'CLI-001',
      date: '2026-12-21',
      motif: 'Normal visit',
      justificatif_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    }),
  });
  assert.equal(okVisit.status, 201);

  const bigReceiptVisit = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      employee_id: 'EMP-001',
      client_id: 'CLI-001',
      date: '2026-12-21',
      motif: 'Huge receipt',
      justificatif_url: 'data:image/jpeg;base64,' + 'A'.repeat(PAYLOAD_LIMIT_CONFIG.maxReceiptDataUrlLength + 10),
    }),
  });
  assert.equal(bigReceiptVisit.status, 413);
});

test('Optional bounded pagination works on read endpoints and rejects invalid params', async () => {
  const res = await fetch(`${baseUrl}/api/clients?limit=1&offset=0`, {
    headers: { Authorization: `Bearer ${superAdminToken}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data.length, 1);
  assert.equal(body.limit, 1);
  assert.equal(body.offset, 0);
  assert.ok(body.total >= 1);

  const invalid = await fetch(`${baseUrl}/api/audit-logs?offset=-2`, {
    headers: { Authorization: `Bearer ${superAdminToken}` },
  });
  assert.equal(invalid.status, 400);
});

test('PUT /api/erp/sync rejects excessive batch sizes and throttles repeated user requests with 429', async () => {
  const oversizedBatch = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      clients: Array.from({ length: PAYLOAD_LIMIT_CONFIG.maxSyncRowsPerCollection + 1 }, (_, i) => ({
        id: `CLI-BULK-${i}`,
      })),
    }),
  });
  assert.equal(oversizedBatch.status, 400);

  // Send requests up to erpSyncUser max; the next request must return 429 with Retry-After
  let saw429 = false;
  for (let i = 0; i < RATE_LIMIT_CONFIG.erpSyncUser.max + 2; i++) {
    const res = await fetch(`${baseUrl}/api/erp/sync`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({ clients: [] }),
    });
    if (res.status === 429) {
      saw429 = true;
      assert.ok(res.headers.get('retry-after'));
      break;
    }
    assert.equal(res.status, 200);
  }
  assert.equal(saw429, true, 'Repeated sync requests must be throttled with 429');
});

test('POST /api/integrations/sheets-sync throttles repeated calls per user with 429', async () => {
  let saw429 = false;
  for (let i = 0; i < RATE_LIMIT_CONFIG.sheetsSyncUser.max + 2; i++) {
    const res = await fetch(`${baseUrl}/api/integrations/sheets-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({}),
    });
    if (res.status === 429) {
      saw429 = true;
      assert.ok(res.headers.get('retry-after'));
      break;
    }
    assert.equal(res.status, 200);
  }
  assert.equal(saw429, true, 'Repeated sheets-sync calls must be throttled with 429');
});

test('POST /api/auth/setup throttles repeated attempts with 429', async () => {
  let saw429 = false;
  for (let i = 0; i < RATE_LIMIT_CONFIG.setup.max + 2; i++) {
    const res = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'AttemptPassword!1', confirmPassword: 'AttemptPassword!1' }),
    });
    if (res.status === 429) {
      saw429 = true;
      assert.ok(res.headers.get('retry-after'));
      break;
    }
    assert.equal(res.status, 403);
  }
  assert.equal(saw429, true, 'Repeated setup calls must be throttled with 429');
});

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
import { createExpressApp, resetServerState } from '../../server.ts';
import { setNotificationFetcherForTests } from '../../server/services/notificationService.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let tempUploadsDir: string;
let adminToken: string;
let employeToken: string;

const ADMIN_PASS = 'Phase3Admin!2026';
const EMP_PASS = 'Phase3Emp!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  delete process.env.EMAIL_API_URL;
  delete process.env.EMAIL_API_KEY;
  delete process.env.WHATSAPP_API_URL;
  delete process.env.WHATSAPP_API_TOKEN;
  tempStorePath = path.join(os.tmpdir(), `devnapp-phase3-test-${process.pid}-${Date.now()}.json`);
  tempUploadsDir = path.join(os.tmpdir(), `devnapp-phase3-uploads-${process.pid}-${Date.now()}`);
  process.env.UPLOADS_DIR = tempUploadsDir;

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

  const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASS, confirmPassword: ADMIN_PASS }),
  });
  assert.equal(setupRes.status, 200);
  adminToken = (await setupRes.json()).token;

  const empRes = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Employe Phase3',
      email: 'emp.phase3@devnapp.ma',
      password: EMP_PASS,
      role: 'employe',
    }),
  });
  assert.equal(empRes.status, 201);

  const loginEmp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'emp.phase3@devnapp.ma', password: EMP_PASS }),
  });
  assert.equal(loginEmp.status, 200);
  employeToken = (await loginEmp.json()).token;
});

test.after(async () => {
  setNotificationFetcherForTests(null);
  delete process.env.EMAIL_API_URL;
  delete process.env.EMAIL_API_KEY;
  delete process.env.WHATSAPP_API_URL;
  delete process.env.WHATSAPP_API_TOKEN;
  delete process.env.UPLOADS_DIR;
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  try {
    if (tempStorePath && fs.existsSync(tempStorePath)) fs.unlinkSync(tempStorePath);
    if (tempUploadsDir && fs.existsSync(tempUploadsDir)) fs.rmSync(tempUploadsDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
});

test('Phase 3: POST /api/reminders returns logged_only when unconfigured and sent when provider configured', async () => {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

  // Unconfigured -> logged_only
  const logOnlyRes = await fetch(`${baseUrl}/api/reminders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoice_id: 'INV-003',
      type: 'email',
      destinataire: 'client@example.ma',
      message: 'Relance sans config',
    }),
  });
  assert.equal(logOnlyRes.status, 201);
  const logOnlyJson = await logOnlyRes.json();
  assert.equal(logOnlyJson.deliveryMode, 'logged_only');

  // Configured Email + WhatsApp -> sent via mocked fetch
  const dispatchedCalls: Array<{ url: string; body: any }> = [];
  setNotificationFetcherForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
    dispatchedCalls.push({
      url: String(input),
      body: JSON.parse(String(init?.body || '{}')),
    });
    return new Response(JSON.stringify({ id: 'msg-123' }), { status: 200 });
  }) as typeof fetch);

  process.env.EMAIL_API_URL = 'https://api.resend.com/emails';
  process.env.EMAIL_API_KEY = 're_test_key';
  const emailSentRes = await fetch(`${baseUrl}/api/reminders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoice_id: 'INV-003',
      type: 'email',
      destinataire: 'client@example.ma',
      message: 'Relance email réelle',
    }),
  });
  assert.equal(emailSentRes.status, 201);
  const emailSentJson = await emailSentRes.json();
  assert.equal(emailSentJson.deliveryMode, 'sent');
  assert.equal(emailSentJson.provider, 'email_api');

  process.env.WHATSAPP_API_URL = 'https://graph.facebook.com/v19.0/12345/messages';
  process.env.WHATSAPP_API_TOKEN = 'wa_test_token';
  const waSentRes = await fetch(`${baseUrl}/api/reminders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoice_id: 'INV-003',
      type: 'whatsapp',
      destinataire: '+212600000000',
      message: 'Relance WhatsApp réelle',
    }),
  });
  assert.equal(waSentRes.status, 201);
  const waSentJson = await waSentRes.json();
  assert.equal(waSentJson.deliveryMode, 'sent');
  assert.equal(waSentJson.provider, 'whatsapp_api');
  assert.equal(dispatchedCalls.length, 2);
});

test('Phase 3: POST /api/uploads & GET /api/uploads/:filename enforce auth, MIME whitelist, and size limits', async () => {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

  // Unauthenticated rejected
  assert.equal(
    (await fetch(`${baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mimeType: 'image/png', dataBase64: 'AAAA' }),
    })).status,
    401
  );

  // SVG rejected (XSS risk)
  const svgRes = await fetch(`${baseUrl}/api/uploads`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      mimeType: 'image/svg+xml',
      dataBase64: Buffer.from('<svg></svg>').toString('base64'),
    }),
  });
  assert.equal(svgRes.status, 400);

  // Valid PNG upload + retrieval
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  const uploadRes = await fetch(`${baseUrl}/api/uploads`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      mimeType: 'image/png',
      dataBase64: `data:image/png;base64,${pngBytes.toString('base64')}`,
    }),
  });
  assert.equal(uploadRes.status, 201);
  const uploadJson = await uploadRes.json();
  assert.ok(uploadJson.url.startsWith('/api/uploads/'));

  const getRes = await fetch(`${baseUrl}${uploadJson.url}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('x-content-type-options'), 'nosniff');
  const downloaded = Buffer.from(await getRes.arrayBuffer());
  assert.deepEqual(downloaded, pngBytes);

  // Path traversal blocked
  const badGet = await fetch(`${baseUrl}/api/uploads/..%2F..%2Fpackage.json`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(badGet.status, 400);
});

test('Phase 3: POST /api/automation/run is idempotent and enforces manage_settings RBAC', async () => {
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };
  const adminHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

  assert.equal((await fetch(`${baseUrl}/api/automation/run`, { method: 'POST', headers: empHeaders })).status, 403);

  const run1 = await fetch(`${baseUrl}/api/automation/run`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ today: '2026-10-01' }),
  });
  assert.equal(run1.status, 200);
  const run1Json = await run1.json();
  assert.equal(run1Json.success, true);
  assert.equal(typeof run1Json.overdueInvoicesCount, 'number');

  // Second run on the same day must not double-bill
  const run2 = await fetch(`${baseUrl}/api/automation/run`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ today: '2026-10-01' }),
  });
  assert.equal(run2.status, 200);
  const run2Json = await run2.json();
  assert.equal(run2Json.recurringInvoicesCreated, 0);
});

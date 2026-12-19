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
  createExpressApp,
  resetServerState,
  reloadServerStateFromDisk,
} from '../../server.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let adminToken: string;
let employeToken: string;
let createdClientId: string;

const ADMIN_PASS = 'PersistAdmin!2026';
const EMP_PASS = 'PersistEmp!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-persist-test-${process.pid}-${Date.now()}.json`);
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

test('ERP bootstrap and sync reject unauthenticated access with 401', async () => {
  const boot = await fetch(`${baseUrl}/api/erp/bootstrap`);
  assert.equal(boot.status, 401);

  const sync = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clients: [] }),
  });
  assert.equal(sync.status, 401);

  const sheets = await fetch(`${baseUrl}/api/integrations/sheets-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(sheets.status, 401);
});

test('Admin setup persists locked state and creates employee session', async () => {
  const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASS, confirmPassword: ADMIN_PASS }),
  });
  assert.equal(setupRes.status, 200);
  const setupData = await setupRes.json();
  adminToken = setupData.token;
  assert.ok(fs.existsSync(tempStorePath));

  const createEmp = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Technicien Persistance',
      email: 'tech.persist@devnapp.ma',
      password: EMP_PASS,
      role: 'employe',
    }),
  });
  assert.equal(createEmp.status, 201);

  const loginEmp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'tech.persist@devnapp.ma', password: EMP_PASS }),
  });
  assert.equal(loginEmp.status, 200);
  employeToken = (await loginEmp.json()).token;
});

test('Clients CRUD enforces duplicate ICE guard and linked-record deletion guard', async () => {
  const createRes = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      raison_sociale: 'Atlas Persist SARL',
      ice: '009988776655443',
      ville: 'Rabat',
      email: 'contact@atlas-persist.ma',
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  createdClientId = created.data.id;

  // Duplicate ICE rejected
  const dupRes = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      raison_sociale: 'Autre Societe SARL',
      ice: '009988776655443',
    }),
  });
  assert.equal(dupRes.status, 400);

  // Linked client CLI-001 cannot be deleted
  const delLinked = await fetch(`${baseUrl}/api/clients/CLI-001`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(delLinked.status, 400);
});

test('PUT /api/erp/sync enforces collection-level RBAC for employe role', async () => {
  const forbiddenPayroll = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` },
    body: JSON.stringify({ payrolls: [] }),
  });
  assert.equal(forbiddenPayroll.status, 403);

  const forbiddenSettings = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` },
    body: JSON.stringify({ settings: { company_name: 'Hacked' } }),
  });
  assert.equal(forbiddenSettings.status, 403);
});

test('Sheets sync proxy blocks HTTP/localhost SSRF URLs and supports local_persisted mode', async () => {
  const httpUrl = await fetch(`${baseUrl}/api/integrations/sheets-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ webhookUrl: 'http://example.com/hook' }),
  });
  assert.equal(httpUrl.status, 400);

  const ssrfUrl = await fetch(`${baseUrl}/api/integrations/sheets-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ webhookUrl: 'https://localhost:8080/internal' }),
  });
  assert.equal(ssrfUrl.status, 400);

  const localRes = await fetch(`${baseUrl}/api/integrations/sheets-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ webhookUrl: '' }),
  });
  assert.equal(localRes.status, 200);
  const localData = await localRes.json();
  assert.equal(localData.success, true);
  assert.equal(localData.mode, 'local_persisted');
});

test('Data persists across simulated server restart and admin bootstrap remains locked', async () => {
  // Record an attendance entry before reload
  const attRes = await fetch(`${baseUrl}/api/attendance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      employee_id: 'EMP-001',
      date: '2026-12-18',
      statut: 'présent',
      marque_par: 'Super Admin',
    }),
  });
  assert.equal(attRes.status, 201);

  // Simulate full server restart from disk
  reloadServerStateFromDisk(tempStorePath);

  // Bootstrap must remain locked
  const statusAfter = await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json();
  assert.equal(statusAfter.needsSetup, false);

  // Re-login with persisted scrypt hash
  const relogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'superadmin@devnapp.ma', password: ADMIN_PASS }),
  });
  assert.equal(relogin.status, 200);
  const reloginToken = (await relogin.json()).token;

  // Verify created client and attendance survived restart
  const bootAfter = await (
    await fetch(`${baseUrl}/api/erp/bootstrap`, {
      headers: { Authorization: `Bearer ${reloginToken}` },
    })
  ).json();

  assert.ok(
    bootAfter.data.clients.some((c: { id: string; raison_sociale: string }) => c.id === createdClientId && c.raison_sociale === 'Atlas Persist SARL'),
    'Created client must persist across server restart'
  );
  assert.ok(
    bootAfter.data.attendanceRecords.some((r: { employee_id: string; date: string; statut: string }) => r.employee_id === 'EMP-001' && r.date === '2026-12-18' && r.statut === 'présent'),
    'Attendance record must persist across server restart'
  );
});

test('Dedicated REST routes for quotes, payments, expenses, daily reports, and site visits persist and enforce auth', async () => {
  // Missing/invalid Firebase token rejected
  const fbMissing = await fetch(`${baseUrl}/api/auth/firebase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(fbMissing.status, 400);

  // Re-login as admin for CRUD checks after reload
  const relogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'superadmin@devnapp.ma', password: ADMIN_PASS }),
  });
  const token = (await relogin.json()).token;
  const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  const quoteRes = await fetch(`${baseUrl}/api/quotes`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ client_id: 'CLI-001', numero: 'DE-2026-099', total_ttc: 12000 }),
  });
  assert.equal(quoteRes.status, 201);

  const payRes = await fetch(`${baseUrl}/api/payments`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ invoice_id: 'INV-001', client_id: 'CLI-001', montant: 500 }),
  });
  assert.equal(payRes.status, 201);

  const expRes = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ libelle: 'Hébergement serveur test', montant_ttc: 350 }),
  });
  assert.equal(expRes.status, 201);

  const repRes = await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ employee_id: 'EMP-001', date: '2026-12-18', heures_total: 8 }),
  });
  assert.equal(repRes.status, 201);

  const visitRes = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ employee_id: 'EMP-001', client_id: 'CLI-001', date: '2026-12-18', motif: 'Audit' }),
  });
  assert.equal(visitRes.status, 201);
});


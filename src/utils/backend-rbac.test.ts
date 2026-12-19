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
import { createExpressApp, resetServerState, hashPassword, verifyPassword } from '../../server.ts';

let server: http.Server;
let baseUrl: string;
let adminToken: string;
let employeToken: string;
let cashierToken: string;
let tempStorePath: string;

const ADMIN_PASS = 'Str0ngAdmin!2026';
const EMP_PASS = 'EmployePass!2026';
const CASHIER_PASS = 'CashierPass!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-rbac-test-${process.pid}-${Date.now()}.json`);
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

test('Password hashing uses salted scrypt and timing-safe verification', () => {
  const hash1 = hashPassword('MySecurePass123');
  const hash2 = hashPassword('MySecurePass123');
  assert.notEqual(hash1, hash2); // unique random salt per hash
  assert.equal(verifyPassword('MySecurePass123', hash1), true);
  assert.equal(verifyPassword('WrongPassword', hash1), false);
  assert.equal(verifyPassword('MySecurePass123', undefined), false);
});

test('Bootstrap setup enforces minimum length, locks after first use, and never leaks passwordHash', async () => {
  const statusBefore = await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json();
  assert.equal(statusBefore.success, true);
  assert.equal(statusBefore.needsSetup, true);

  // Reject short password
  const shortRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'short', confirmPassword: 'short' }),
  });
  assert.equal(shortRes.status, 400);

  // Reject mismatched passwords
  const mismatchRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASS, confirmPassword: 'DifferentPassword1!' }),
  });
  assert.equal(mismatchRes.status, 400);

  // Complete first-run setup
  const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASS, confirmPassword: ADMIN_PASS }),
  });
  assert.equal(setupRes.status, 200);
  const setupData = await setupRes.json();
  assert.equal(setupData.success, true);
  assert.ok(setupData.token);
  assert.equal(setupData.user.role, 'super_admin');
  assert.equal('passwordHash' in setupData.user, false);
  assert.equal('password' in setupData.user, false);
  adminToken = setupData.token;

  // Bootstrap is now locked
  const statusAfter = await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json();
  assert.equal(statusAfter.needsSetup, false);

  const replayRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'AnotherPassword!99', confirmPassword: 'AnotherPassword!99' }),
  });
  assert.equal(replayRes.status, 403);
});

test('Rejects unauthenticated requests and spoofed x-user-role headers with 401', async () => {
  const endpoints: Array<{ url: string; method: string; body?: object }> = [
    { url: '/api/users', method: 'GET' },
    { url: '/api/roles', method: 'GET' },
    { url: '/api/users', method: 'POST', body: { name: 'Spoof', email: 'spoof@devnapp.ma', role: 'employe', password: 'ValidPassword1!' } },
    { url: '/api/actions/cancel-pack', method: 'POST', body: { contractId: 'CTR-001' } },
    { url: '/api/actions/cancel-extras', method: 'POST', body: { invoiceId: 'FA-001' } },
  ];

  for (const ep of endpoints) {
    const resNoAuth = await fetch(`${baseUrl}${ep.url}`, {
      method: ep.method,
      headers: { 'Content-Type': 'application/json' },
      ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
    });
    assert.equal(resNoAuth.status, 401, `${ep.method} ${ep.url} should require auth`);

    const resSpoof = await fetch(`${baseUrl}${ep.url}`, {
      method: ep.method,
      headers: {
        'Content-Type': 'application/json',
        'x-user-role': 'super_admin',
        'x-user-id': 'USR-001',
      },
      ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
    });
    assert.equal(resSpoof.status, 401, `${ep.method} ${ep.url} must reject forged role headers`);
  }
});

test('Login rejects wrong password and uninitialized accounts', async () => {
  const badAdmin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'abdelilah@devnapp.ma', password: 'WrongPassword!123' }),
  });
  assert.equal(badAdmin.status, 401);

  const uninitUser = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'caisse@devnapp.ma', password: 'SomeOldPassword!' }),
  });
  assert.equal(uninitUser.status, 401);
});

test('Super Admin creates hashed users and authenticates Employee & Cashier sessions', async () => {
  const createEmp = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      name: 'Salarié Test',
      email: 'salarie.test@devnapp.ma',
      password: EMP_PASS,
      role: 'employe',
    }),
  });
  assert.equal(createEmp.status, 201);
  const empCreatedData = await createEmp.json();
  assert.equal('passwordHash' in empCreatedData.data, false);
  assert.equal('password' in empCreatedData.data, false);

  const createCashier = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      name: 'Caissier Test',
      email: 'caissier.test@devnapp.ma',
      password: CASHIER_PASS,
      role: 'cashier',
    }),
  });
  assert.equal(createCashier.status, 201);

  // Login as Employee
  const empLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'salarie.test@devnapp.ma', password: EMP_PASS }),
  });
  assert.equal(empLogin.status, 200);
  const empData = await empLogin.json();
  assert.equal(empData.user.role, 'employe');
  employeToken = empData.token;

  // Login as Cashier
  const cashierLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'caissier.test@devnapp.ma', password: CASHIER_PASS }),
  });
  assert.equal(cashierLogin.status, 200);
  const cashierData = await cashierLogin.json();
  assert.equal(cashierData.user.role, 'cashier');
  assert.ok(cashierData.permissions.includes('cancel_extras'));
  assert.ok(cashierData.permissions.includes('cancel_pack'));
  cashierToken = cashierData.token;
});

test('RBAC blocks Employee with 403 and permits Cashier workflows with 200', async () => {
  const empCreate = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${employeToken}`,
    },
    body: JSON.stringify({ name: 'Unauthorized', email: 'unauth@devnapp.ma', password: 'ValidPassword1!', role: 'employe' }),
  });
  assert.equal(empCreate.status, 403);

  const empExtras = await fetch(`${baseUrl}/api/actions/cancel-extras`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${employeToken}`,
    },
    body: JSON.stringify({ invoiceId: 'FA-2026-0001' }),
  });
  assert.equal(empExtras.status, 403);

  const empPack = await fetch(`${baseUrl}/api/actions/cancel-pack`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${employeToken}`,
    },
    body: JSON.stringify({ contractId: 'CTR-2026-001' }),
  });
  assert.equal(empPack.status, 403);

  const cashierExtras = await fetch(`${baseUrl}/api/actions/cancel-extras`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cashierToken}`,
    },
    body: JSON.stringify({ invoiceId: 'FA-2026-0001', extraId: 'EXTRA-01', motif: 'Ajustement caisse' }),
  });
  assert.equal(cashierExtras.status, 200);

  const cashierPack = await fetch(`${baseUrl}/api/actions/cancel-pack`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cashierToken}`,
    },
    body: JSON.stringify({ contractId: 'CTR-2026-001', motif: 'Demande client' }),
  });
  assert.equal(cashierPack.status, 200);
});

test('Prevents deleting in-use role, rejects invalid permission keys, and locks super_admin permissions', async () => {
  const deleteInUse = await fetch(`${baseUrl}/api/roles/ROLE-003`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(deleteInUse.status, 400);
  const deleteData = await deleteInUse.json();
  assert.match(deleteData.error, /actuellement assigné/);

  const badPerm = await fetch(`${baseUrl}/api/roles/ROLE-003/permissions`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ permissions: ['view_dashboard', 'hack_the_planet'] }),
  });
  assert.equal(badPerm.status, 400);

  const lockSuperAdmin = await fetch(`${baseUrl}/api/roles/ROLE-001/permissions`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ permissions: ['view_dashboard'] }),
  });
  assert.equal(lockSuperAdmin.status, 400);
});

test('Logout revokes Bearer session token immediately', async () => {
  const meBefore = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${employeToken}` },
  });
  assert.equal(meBefore.status, 200);

  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${employeToken}` },
  });
  assert.equal(logoutRes.status, 200);

  const meAfter = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${employeToken}` },
  });
  assert.equal(meAfter.status, 401);
});

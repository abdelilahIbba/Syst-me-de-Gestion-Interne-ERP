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

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let superAdminToken: string;
let rhToken: string;
let empToken: string;

const SUPER_PASS = 'SuperEmp!2026';
const RH_PASS = 'RhEmp!2026';
const EMP_PASS = 'EmpCrud!2026';

async function createAndLogin(email: string, role: string, name: string, password: string, employee_id?: string): Promise<string> {
  const createRes = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ name, email, role, password, ...(employee_id ? { employee_id } : {}) }),
  });
  assert.equal(createRes.status, 201);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginRes.status, 200);
  const body = await loginRes.json();
  return body.token;
}

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-emp-crud-${process.pid}-${Date.now()}.json`);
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

  rhToken = await createAndLogin('rh.crud@devnapp.ma', 'rh', 'RH Manager', RH_PASS);
  empToken = await createAndLogin('emp.crud@devnapp.ma', 'employe', 'Regular Emp', EMP_PASS, 'EMP-002');
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    if (fs.existsSync(tempStorePath)) fs.unlinkSync(tempStorePath);
  } catch {
    // ignore cleanup error
  }
});

test('Employee CRUD works end-to-end for RH/Admin with auto-matricule, history, suspend/reactivate, safe delete, and RBAC', async () => {
  // 1) Regular employee cannot create/update/delete employees
  const empCreate = await fetch(`${baseUrl}/api/employees`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({ nom: 'Hack', prenom: 'User', email: 'hack@devnapp.ma' }),
  });
  assert.equal(empCreate.status, 403);

  // 2) RH (non-admin with manage_employees) creates a new employee with blank matricule
  const createRes = await fetch(`${baseUrl}/api/employees`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rhToken}` },
    body: JSON.stringify({
      matricule: '',
      nom: 'Benali',
      prenom: 'Sami',
      email: 'Sami.Benali@DEVNAPP.MA',
      telephone: '+212 661 00 11 22',
      poste: 'Développeur Junior',
      departement: 'Technique',
      type_contrat: 'CDI',
      salaire_brut_base: 9000,
      salaire_net_base: 7500,
      hourly_cost: 120,
      statut: 'actif',
    }),
  });
  assert.equal(createRes.status, 201);
  const createdBody = await createRes.json();
  const created = createdBody.data;
  assert.ok(created.id.startsWith('EMP-'));
  assert.match(created.matricule, /^MAT-\d{3,}$/);
  assert.equal(created.email, 'sami.benali@devnapp.ma');

  // Duplicate matricule auto-allocates a fresh unique matricule instead of colliding
  const createRes2 = await fetch(`${baseUrl}/api/employees`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rhToken}` },
    body: JSON.stringify({
      matricule: created.matricule,
      nom: 'Zaki',
      prenom: 'Nadia',
      email: 'nadia@devnapp.ma',
      poste: 'QA Engineer',
    }),
  });
  assert.equal(createRes2.status, 201);
  const created2 = (await createRes2.json()).data;
  assert.notEqual(created2.id, created.id);
  assert.notEqual(created2.matricule, created.matricule);

  // 3) Read reflects newly created employee
  const readRes = await (
    await fetch(`${baseUrl}/api/employees`, { headers: { Authorization: `Bearer ${rhToken}` } })
  ).json();
  assert.ok(readRes.data.some((e: { id: string }) => e.id === created.id));

  // 4) Update employee (salary + poste + motif) creates historyEntry and persists
  const updateRes = await fetch(`${baseUrl}/api/employees/${encodeURIComponent(created.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rhToken}` },
    body: JSON.stringify({
      poste: 'Développeur Senior',
      salaire_brut_base: 14000,
      motif: 'Promotion annuelle',
    }),
  });
  assert.equal(updateRes.status, 200);
  const updateBody = await updateRes.json();
  assert.equal(updateBody.data.poste, 'Développeur Senior');
  assert.equal(updateBody.data.salaire_brut_base, 14000);
  assert.ok(updateBody.historyEntry);
  assert.equal(updateBody.historyEntry.motif, 'Promotion annuelle');
  assert.equal('motif' in updateBody.data, false);

  // Non-admin employee still gets 403 on PUT & DELETE
  const empPut = await fetch(`${baseUrl}/api/employees/${encodeURIComponent(created.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({ salaire_brut_base: 99999 }),
  });
  assert.equal(empPut.status, 403);

  const empDel = await fetch(`${baseUrl}/api/employees/${encodeURIComponent(created.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${empToken}` },
  });
  assert.equal(empDel.status, 403);

  // 5) Suspend & Reactivate work via PUT
  const suspendRes = await fetch(`${baseUrl}/api/employees/${encodeURIComponent(created.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rhToken}` },
    body: JSON.stringify({ statut: 'suspendu' }),
  });
  assert.equal(suspendRes.status, 200);
  assert.equal((await suspendRes.json()).data.statut, 'suspendu');

  const reactivateRes = await fetch(`${baseUrl}/api/employees/${encodeURIComponent(created.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rhToken}` },
    body: JSON.stringify({ statut: 'actif' }),
  });
  assert.equal(reactivateRes.status, 200);
  assert.equal((await reactivateRes.json()).data.statut, 'actif');

  // 6) Deleting an employee linked to an active user account returns 409
  const delLinked = await fetch(`${baseUrl}/api/employees/EMP-002`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${superAdminToken}` },
  });
  assert.equal(delLinked.status, 409);

  // 7) Deleting unlinked employees succeeds with 200 and removes them from GET /api/employees
  const del1 = await fetch(`${baseUrl}/api/employees/${encodeURIComponent(created.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${rhToken}` },
  });
  assert.equal(del1.status, 200);

  const del2 = await fetch(`${baseUrl}/api/employees/${encodeURIComponent(created2.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${rhToken}` },
  });
  assert.equal(del2.status, 200);

  const afterDel = await (
    await fetch(`${baseUrl}/api/employees`, { headers: { Authorization: `Bearer ${rhToken}` } })
  ).json();
  assert.equal(afterDel.data.some((e: { id: string }) => e.id === created.id), false);
  assert.equal(afterDel.data.some((e: { id: string }) => e.id === created2.id), false);

  // 8) Audit logs recorded create, update, and delete
  const boot = await (
    await fetch(`${baseUrl}/api/erp/bootstrap`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const empLogs = (boot.data.auditLogs || []).filter((l: { table: string }) => l.table === 'Employees');
  const actions = new Set(empLogs.map((l: { action: string }) => l.action));
  assert.ok(actions.has('créer'));
  assert.ok(actions.has('modifier'));
  assert.ok(actions.has('supprimer'));
});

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
import { createExpressApp, reloadServerStateFromDisk, resetServerState } from '../../server.ts';
import { canAccessNav, DEFAULT_ROLES, hasPermission, PERMISSION_DEFINITIONS } from './rbac.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let adminToken: string;
let employeToken: string;

const ADMIN_PASS = 'PlanningAdmin!2026';
const EMP_PASS = 'PlanningEmp!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-planning-test-${process.pid}-${Date.now()}.json`);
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
      name: 'Employe Planning',
      email: 'emp.planning@devnapp.ma',
      password: EMP_PASS,
      role: 'employe',
    }),
  });
  assert.equal(empRes.status, 201);

  const loginEmp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'emp.planning@devnapp.ma', password: EMP_PASS }),
  });
  assert.equal(loginEmp.status, 200);
  employeToken = (await loginEmp.json()).token;
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  try {
    if (tempStorePath && fs.existsSync(tempStorePath)) fs.unlinkSync(tempStorePath);
  } catch {
    // ignore cleanup errors
  }
});

test('Planning RBAC: manage_planning is registered in Access Rights by Role and NAV_PERMISSION_MAP', () => {
  assert.ok(PERMISSION_DEFINITIONS.some((p) => p.key === 'manage_planning'));
  assert.equal(hasPermission('super_admin', 'manage_planning', DEFAULT_ROLES), true);
  assert.equal(hasPermission('admin', 'manage_planning', DEFAULT_ROLES), true);
  assert.equal(hasPermission('chef_equipe', 'manage_planning', DEFAULT_ROLES), true);
  assert.equal(hasPermission('employe', 'manage_planning', DEFAULT_ROLES), false);
  assert.equal(canAccessNav('planning', 'admin', DEFAULT_ROLES), true);
  assert.equal(canAccessNav('planning', 'employe', DEFAULT_ROLES), false);
});

test('Planning CRUD: 401/403 guards, validation, filters, update, delete, and disk persistence', async () => {
  const adminHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };

  // Unauthenticated -> 401
  assert.equal((await fetch(`${baseUrl}/api/planning`)).status, 401);

  // Employee without manage_planning -> 403
  assert.equal((await fetch(`${baseUrl}/api/planning`, { headers: empHeaders })).status, 403);
  assert.equal(
    (await fetch(`${baseUrl}/api/planning`, {
      method: 'POST',
      headers: empHeaders,
      body: JSON.stringify({ titre: 'No', date: '2026-12-30', employee_id: 'EMP-001' }),
    })).status,
    403
  );

  // Validation error -> 400
  const badRes = await fetch(`${baseUrl}/api/planning`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      titre: 'Bad Hours',
      date: '2026-12-30',
      heure_debut: '14:00',
      heure_fin: '10:00',
      employee_id: 'EMP-001',
    }),
  });
  assert.equal(badRes.status, 400);

  // Create -> 201
  const createRes = await fetch(`${baseUrl}/api/planning`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      titre: 'Audit infrastructure client',
      description: 'Vérification réseau et base PostgreSQL',
      type: 'intervention',
      date: '2026-12-31',
      heure_debut: '09:00',
      heure_fin: '11:30',
      employee_id: 'EMP-001',
      client_id: 'CLI-001',
      lieu: 'Rabat',
      priorite: 'haute',
      statut: 'planifié',
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()).data;
  assert.equal(created.titre, 'Audit infrastructure client');

  // Filter GET
  const listRes = await fetch(`${baseUrl}/api/planning?date=2026-12-31&employee_id=EMP-001`, {
    headers: adminHeaders,
  });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.ok(listJson.data.some((p: { id: string }) => p.id === created.id));

  // Update -> 200, missing -> 404
  assert.equal(
    (await fetch(`${baseUrl}/api/planning/PLN-MISSING`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ statut: 'terminé' }),
    })).status,
    404
  );
  const updRes = await fetch(`${baseUrl}/api/planning/${created.id}`, {
    method: 'PUT',
    headers: adminHeaders,
    body: JSON.stringify({ statut: 'en cours', heure_fin: '12:00' }),
  });
  assert.equal(updRes.status, 200);
  assert.equal((await updRes.json()).data.statut, 'en cours');

  // Persist across disk reload
  reloadServerStateFromDisk(tempStorePath);
  const afterReload = await fetch(`${baseUrl}/api/planning?date=2026-12-31`, { headers: adminHeaders });
  assert.equal(afterReload.status, 200);
  assert.ok((await afterReload.json()).data.some((p: { id: string; statut: string }) => p.id === created.id && p.statut === 'en cours'));

  // Delete -> 200, then 404
  const delRes = await fetch(`${baseUrl}/api/planning/${created.id}`, { method: 'DELETE', headers: adminHeaders });
  assert.equal(delRes.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/planning/${created.id}`, { method: 'DELETE', headers: adminHeaders })).status, 404);
});

test('Planning dynamic RBAC: granting manage_planning in Access Rights by Role unlocks /api/planning', async () => {
  const adminHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };

  // Grant manage_planning to employe role (ROLE-008)
  const grantRes = await fetch(`${baseUrl}/api/roles/ROLE-008/permissions`, {
    method: 'PUT',
    headers: adminHeaders,
    body: JSON.stringify({
      permissions: ['view_dashboard', 'fill_daily_report', 'manage_site_visits', 'manage_planning'],
    }),
  });
  assert.equal(grantRes.status, 200);

  // Employee can now list and create planning items
  const empGet = await fetch(`${baseUrl}/api/planning`, { headers: empHeaders });
  assert.equal(empGet.status, 200);
});

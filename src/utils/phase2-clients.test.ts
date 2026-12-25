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
import { eq } from 'drizzle-orm';
import {
  createExpressApp,
  resetServerState,
  reloadServerStateFromDisk,
} from '../../server.ts';
import { isPostgresConfigured, db } from '../db/index.ts';
import * as schema from '../db/schema.ts';
import {
  createClientWithAuditInDb,
  getClientByIdFromDb,
  listClientsFromDb,
  findDuplicateClientInDb,
  updateClientWithAuditInDb,
  countClientDependenciesInDb,
  deleteClientWithAuditInDb,
} from '../../server/repositories/clientsRepo.ts';
import type { AuditLogEntry, Client } from '../types/index.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let adminToken: string;
let adminEmail: string;
let employeToken: string;
let commercialToken: string;

const ADMIN_PASS = 'P2ClientsAdmin!2026';
const EMP_PASS = 'P2ClientsEmp!2026';
const COM_PASS = 'P2ClientsCom!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-p2-clients-${process.pid}-${Date.now()}.json`);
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
  const setupJson = await setupRes.json();
  adminToken = setupJson.token;
  adminEmail = setupJson.user.email;

  const createEmp = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Emp P2 Clients',
      email: 'emp.p2clients@devnapp.ma',
      password: EMP_PASS,
      role: 'employe',
    }),
  });
  assert.equal(createEmp.status, 201);

  const createCom = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Com P2 Clients',
      email: 'com.p2clients@devnapp.ma',
      employee_id: 'EMP-COM-A',
      password: COM_PASS,
      role: 'commercial',
    }),
  });
  assert.equal(createCom.status, 201);

  const loginEmp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'emp.p2clients@devnapp.ma', password: EMP_PASS }),
  });
  assert.equal(loginEmp.status, 200);
  employeToken = (await loginEmp.json()).token;

  const loginCom = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'com.p2clients@devnapp.ma', password: COM_PASS }),
  });
  assert.equal(loginCom.status, 200);
  commercialToken = (await loginCom.json()).token;
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

test('AppContext removes static initialClients seed and exposes loading/error/reload state', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'src/context/AppContext.tsx'), 'utf8');
  assert.equal(/\binitialClients\b/.test(source), false);
  assert.ok(source.includes('clientsLoading'));
  assert.ok(source.includes('clientsError'));
  assert.ok(source.includes('reloadClients'));
});

test('Clients API CRUD round-trip, filtering, validation (400), RBAC & ownership (403)', async () => {
  const adminHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };
  const comHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${commercialToken}` };

  // Employe (has manage_site_visits) gets scrubbed client fields on GET, and 403 on all mutations
  const empGetList = await fetch(`${baseUrl}/api/clients`, { headers: empHeaders });
  assert.equal(empGetList.status, 200);
  const empClients = (await empGetList.json()).data as Client[];
  assert.ok(empClients.length > 0);
  assert.equal(empClients[0].email, '');
  assert.equal(empClients[0].ice, '');
  assert.equal(empClients[0].telephone, '');
  const empGetOne = await fetch(`${baseUrl}/api/clients/CLI-001`, { headers: empHeaders });
  assert.equal(empGetOne.status, 200);
  assert.equal((await empGetOne.json()).data.email, '');

  assert.equal(
    (await fetch(`${baseUrl}/api/clients`, { method: 'POST', headers: empHeaders, body: JSON.stringify({ raison_sociale: 'Blocked' }) })).status,
    403
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/clients/CLI-001`, { method: 'PUT', headers: empHeaders, body: JSON.stringify({ ville: 'No' }) })).status,
    403
  );
  assert.equal((await fetch(`${baseUrl}/api/clients/CLI-001`, { method: 'DELETE', headers: empHeaders })).status, 403);

  // Invalid bodies -> 400
  assert.equal(
    (await fetch(`${baseUrl}/api/clients`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ raison_sociale: '' }) })).status,
    400
  );
  assert.equal(
    (
      await fetch(`${baseUrl}/api/clients`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ raison_sociale: 'Bad Email SARL', email: 'not-an-email' }),
      })
    ).status,
    400
  );
  assert.equal(
    (
      await fetch(`${baseUrl}/api/clients`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ raison_sociale: 'Bad Status SARL', statut: 'invalid-status' }),
      })
    ).status,
    400
  );

  // Create assigned to another commercial (EMP-COM-B)
  const createOther = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      raison_sociale: 'P2 Owned By B SARL',
      ville: 'Agadir',
      statut: 'prospect',
      commercial_id: 'EMP-COM-B',
      email: 'OWNER@P2B.MA',
    }),
  });
  assert.equal(createOther.status, 201);
  const clientB = (await createOther.json()).data as Client;
  assert.equal(clientB.email, 'owner@p2b.ma');

  // Commercial A cannot update or delete client owned by B -> 403
  assert.equal(
    (await fetch(`${baseUrl}/api/clients/${clientB.id}`, { method: 'PUT', headers: comHeaders, body: JSON.stringify({ ville: 'Fès' }) })).status,
    403
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/clients/${clientB.id}`, { method: 'DELETE', headers: comHeaders })).status,
    403
  );

  // Commercial A creates own client (commercial_id defaulted server-side)
  const createOwn = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers: comHeaders,
    body: JSON.stringify({ raison_sociale: 'P2 Owned By A SARL', ville: 'Oujda', statut: 'actif' }),
  });
  assert.equal(createOwn.status, 201);
  const clientA = (await createOwn.json()).data as Client;
  assert.equal(clientA.commercial_id, 'EMP-COM-A');

  // Read single & filtered list
  const getOne = await fetch(`${baseUrl}/api/clients/${clientA.id}`, { headers: comHeaders });
  assert.equal(getOne.status, 200);
  assert.equal((await getOne.json()).data.raison_sociale, 'P2 Owned By A SARL');

  const filtered = await fetch(`${baseUrl}/api/clients?search=Oujda&statut=actif`, { headers: comHeaders });
  assert.equal(filtered.status, 200);
  const filteredRows = (await filtered.json()).data as Client[];
  assert.ok(filteredRows.some((c) => c.id === clientA.id));
  assert.equal(filteredRows.some((c) => c.id === clientB.id), false);

  // Update own client
  const updateOwn = await fetch(`${baseUrl}/api/clients/${clientA.id}`, {
    method: 'PUT',
    headers: comHeaders,
    body: JSON.stringify({ ville: 'Tétouan' }),
  });
  assert.equal(updateOwn.status, 200);
  assert.equal((await updateOwn.json()).data.ville, 'Tétouan');

  // Reload from disk and verify update persisted
  reloadServerStateFromDisk();
  const reloginAdmin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: ADMIN_PASS }),
  });
  assert.equal(reloginAdmin.status, 200);
  adminToken = (await reloginAdmin.json()).token;
  const reloadedHeaders = { Authorization: `Bearer ${adminToken}` };

  const afterReload = await fetch(`${baseUrl}/api/clients/${clientA.id}`, { headers: reloadedHeaders });
  assert.equal(afterReload.status, 200);
  assert.equal((await afterReload.json()).data.ville, 'Tétouan');

  // Delete both test rows
  assert.equal((await fetch(`${baseUrl}/api/clients/${clientA.id}`, { method: 'DELETE', headers: reloadedHeaders })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/clients/${clientB.id}`, { method: 'DELETE', headers: reloadedHeaders })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/clients/${clientA.id}`, { headers: reloadedHeaders })).status, 404);
});

test('Clients Drizzle repository round-trips directly against PostgreSQL and cleans up', async (t) => {
  if (!isPostgresConfigured()) {
    t.skip('PostgreSQL is not configured in this environment.');
    return;
  }

  const testId = `CLI-P2TEST-${Date.now()}`;
  const auditIds: string[] = [];
  const makeAudit = (action: AuditLogEntry['action'], label: string): AuditLogEntry => {
    const id = `LOG-P2-${Date.now()}-${label}-${Math.random().toString(36).slice(2, 6)}`;
    auditIds.push(id);
    return {
      id,
      horodatage: new Date().toISOString().replace('T', ' ').slice(0, 19),
      user_id: 'TEST-RUNNER',
      user_name: 'Phase2 Test',
      action,
      table: 'Clients',
      enregistrement_id: testId,
      ancien: null,
      nouveau: { id: testId },
      ip: '127.0.0.1',
    };
  };

  const client: Client = {
    id: testId,
    code_client: `CLI-P2-${Date.now().toString().slice(-4)}`,
    raison_sociale: `Phase2 PG Client ${testId}`,
    type: 'société',
    ice: '009977553311224',
    if: '',
    rc: '',
    contact_nom: 'Test User',
    contact_fonction: 'DG',
    telephone: '+212 522 00 00 00',
    email: 'p2@devnapp.test',
    adresse: 'Casablanca',
    ville: 'Casablanca',
    statut: 'prospect',
    commercial_id: 'EMP-004',
    date_creation: '2026-12-25',
    notes: 'Phase 2 automated test',
  };

  try {
    await createClientWithAuditInDb(client, makeAudit('créer', 'c'));
    const fetched = await getClientByIdFromDb(testId);
    assert.ok(fetched);
    assert.equal(fetched.raison_sociale, client.raison_sociale);

    const dup = await findDuplicateClientInDb(client.raison_sociale, '');
    assert.ok(dup);
    assert.equal(dup.id, testId);

    const dupExcluded = await findDuplicateClientInDb(client.raison_sociale, client.ice, testId);
    assert.equal(dupExcluded, null);

    const filtered = await listClientsFromDb({ search: testId, statut: 'prospect' });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, testId);

    const deps = await countClientDependenciesInDb(testId);
    assert.deepEqual(deps, { projects: 0, contracts: 0, invoices: 0, quotes: 0, payments: 0, siteVisits: 0 });

    const updated: Client = { ...client, ville: 'Rabat', statut: 'actif' };
    await updateClientWithAuditInDb(updated, makeAudit('modifier', 'u'));
    const fetchedUpdated = await getClientByIdFromDb(testId);
    assert.equal(fetchedUpdated?.ville, 'Rabat');
    assert.equal(fetchedUpdated?.statut, 'actif');

    await deleteClientWithAuditInDb(testId, makeAudit('supprimer', 'd'));
    assert.equal(await getClientByIdFromDb(testId), null);
  } finally {
    await db.delete(schema.clients).where(eq(schema.clients.id, testId));
    for (const id of auditIds) {
      await db.delete(schema.auditLogs).where(eq(schema.auditLogs.id, id));
    }
  }
});

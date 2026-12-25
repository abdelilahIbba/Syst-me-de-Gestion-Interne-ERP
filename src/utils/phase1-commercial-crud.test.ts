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
import {
  canDeleteClientSafely,
  canDeleteProjectSafely,
  canDeleteContractSafely,
} from './clientDelete';
import type { Contract, DailyReport, Invoice, Payment, Project, Quote, SiteVisit } from '../types';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let adminToken: string;
let employeToken: string;

let adminEmail: string;

const ADMIN_PASS = 'Phase1Admin!2026';
const EMP_PASS = 'Phase1Emp!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-phase1-test-${process.pid}-${Date.now()}.json`);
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

  const empRes = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Employe Phase1',
      email: 'emp.phase1@devnapp.ma',
      password: EMP_PASS,
      role: 'employe',
    }),
  });
  assert.equal(empRes.status, 201);

  const loginEmp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'emp.phase1@devnapp.ma', password: EMP_PASS }),
  });
  assert.equal(loginEmp.status, 200);
  employeToken = (await loginEmp.json()).token;
});

async function reloginTokens() {
  const adminRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: ADMIN_PASS }),
  });
  assert.equal(adminRes.status, 200);
  adminToken = (await adminRes.json()).token;
  const empRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'emp.phase1@devnapp.ma', password: EMP_PASS }),
  });
  assert.equal(empRes.status, 200);
  employeToken = (await empRes.json()).token;
}

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

test('canDeleteClientSafely checks quotes, payments, and siteVisits extras', () => {
  const quote = { id: 'Q1', client_id: 'C1' } as Quote;
  const payment = { id: 'P1', client_id: 'C2' } as Payment;
  const visit = { id: 'V1', client_id: 'C3' } as SiteVisit;

  const r1 = canDeleteClientSafely('C1', [], [], [], { quotes: [quote] });
  assert.equal(r1.allowed, false);
  assert.equal(r1.counts.quotes, 1);

  const r2 = canDeleteClientSafely('C2', [], [], [], { payments: [payment] });
  assert.equal(r2.allowed, false);
  assert.equal(r2.counts.payments, 1);

  const r3 = canDeleteClientSafely('C3', [], [], [], { siteVisits: [visit] });
  assert.equal(r3.allowed, false);
  assert.equal(r3.counts.siteVisits, 1);

  const r4 = canDeleteClientSafely('C4', [], [], [], {
    quotes: [quote],
    payments: [payment],
    siteVisits: [visit],
  });
  assert.equal(r4.allowed, true);
});

test('canDeleteProjectSafely counts contracts, invoices, quotes, siteVisits, and report tasks', () => {
  const contracts = [{ id: 'CTR-1', project_id: 'PRJ-1' }] as Contract[];
  const invoices = [{ id: 'INV-1', project_id: 'PRJ-1' }] as Invoice[];
  const quotes = [{ id: 'Q-1', project_id: 'PRJ-1' }] as Quote[];
  const visits = [{ id: 'VIS-1', project_id: 'PRJ-1' }] as SiteVisit[];
  const reports = [
    {
      id: 'REP-1',
      tasks: [
        { id: 'T1', project_id: 'PRJ-1', heures: 2 },
        { id: 'T2', project_id: 'PRJ-1', heures: 1 },
        { id: 'T3', project_id: 'PRJ-2', heures: 3 },
      ],
    },
  ] as unknown as DailyReport[];

  const blocked = canDeleteProjectSafely('PRJ-1', contracts, invoices, quotes, visits, reports);
  assert.equal(blocked.allowed, false);
  assert.deepEqual(blocked.counts, {
    contracts: 1,
    invoices: 1,
    quotes: 1,
    siteVisits: 1,
    reportTasks: 2,
  });

  const clean = canDeleteProjectSafely('PRJ-NONE', contracts, invoices, quotes, visits, reports);
  assert.equal(clean.allowed, true);
});

test('canDeleteContractSafely counts invoices and siteVisits', () => {
  const invoices = [{ id: 'INV-1', contract_id: 'CTR-1' }] as Invoice[];
  const visits = [{ id: 'VIS-1', contract_id: 'CTR-1' }] as SiteVisit[];

  const blocked = canDeleteContractSafely('CTR-1', invoices, visits);
  assert.equal(blocked.allowed, false);
  assert.deepEqual(blocked.counts, { invoices: 1, siteVisits: 1 });

  const clean = canDeleteContractSafely('CTR-NONE', invoices, visits);
  assert.equal(clean.allowed, true);
});

test('AppContext excludes clients, projects, and contracts from /api/erp/sync payload', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'src/context/AppContext.tsx'), 'utf8');
  const startIdx = source.indexOf('const payload: Record<string, unknown> = {};');
  const endIdx = source.indexOf("await apiRequest('/api/erp/sync'");
  assert.ok(startIdx > -1 && endIdx > startIdx, 'Expected /api/erp/sync payload builder in AppContext.tsx');
  const payloadBlock = source.slice(startIdx, endIdx);
  assert.equal(/payload\.clients\b/.test(payloadBlock), false);
  assert.equal(/payload\.projects\b/.test(payloadBlock), false);
  assert.equal(/payload\.contracts\b/.test(payloadBlock), false);
});

test('Phase 1 REST round-trip: Clients, Projects, Contracts CRUD + dependency guards + audit logs + reload', async () => {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

  // 1. Create Client
  const clientRes = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      raison_sociale: 'Phase1 Test SARL',
      ice: '000000000000000',
      ville: 'Casablanca',
      email: 'CONTACT@PHASE1.MA',
    }),
  });
  assert.equal(clientRes.status, 201);
  const createdClient = (await clientRes.json()).data;
  assert.equal(createdClient.email, 'contact@phase1.ma');

  // Placeholder ICE should not block another client
  const clientRes2 = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      raison_sociale: 'Phase1 Placeholder Two',
      ice: '000000000000000',
      ville: 'Rabat',
    }),
  });
  assert.equal(clientRes2.status, 201);
  const createdClient2 = (await clientRes2.json()).data;

  // Bulk import endpoint deduplicates existing name and accepts fresh row
  const importRes = await fetch(`${baseUrl}/api/clients/import`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      items: [
        { raison_sociale: 'Phase1 Test SARL', ville: 'Casablanca' },
        { raison_sociale: 'Phase1 Imported SARL', ice: '001122334455667', ville: 'Tanger' },
        { raison_sociale: 'Phase1 Imported SARL', ice: '001122334455667', ville: 'Tanger' },
      ],
    }),
  });
  assert.equal(importRes.status, 201);
  const importBody = await importRes.json();
  assert.equal(importBody.imported, 1);
  assert.equal(importBody.skipped, 2);
  const importedClientId = importBody.data[0].id as string;

  // Update Client
  const updateClientRes = await fetch(`${baseUrl}/api/clients/${createdClient.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ ville: 'Marrakech' }),
  });
  assert.equal(updateClientRes.status, 200);
  assert.equal((await updateClientRes.json()).data.ville, 'Marrakech');

  // 2. Project referential integrity & CRUD
  const badProjectRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ client_id: 'CLI-UNKNOWN', nom_systeme: 'Bad Client Project' }),
  });
  assert.equal(badProjectRes.status, 400);

  const projRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      client_id: createdClient.id,
      nom_systeme: 'ERP Phase1',
      type: 'gestion',
      prix_vente_ht: 45000,
    }),
  });
  assert.equal(projRes.status, 201);
  const createdProject = (await projRes.json()).data as Project;

  // Client with linked project cannot be deleted (400)
  const delBlockedClient = await fetch(`${baseUrl}/api/clients/${createdClient.id}`, {
    method: 'DELETE',
    headers,
  });
  assert.equal(delBlockedClient.status, 400);

  const updateProjRes = await fetch(`${baseUrl}/api/projects/${createdProject.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ nom_systeme: 'ERP Phase1 v2', statut: 'livré' }),
  });
  assert.equal(updateProjRes.status, 200);
  const updatedProj = (await updateProjRes.json()).data as Project;
  assert.equal(updatedProj.nom_systeme, 'ERP Phase1 v2');
  assert.equal(updatedProj.statut, 'livré');

  // 3. Contract referential integrity, atomic counter & CRUD
  const badContractRes = await fetch(`${baseUrl}/api/contracts`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ client_id: createdClient.id, project_id: 'PRJ-UNKNOWN', montant_ht: 1500 }),
  });
  assert.equal(badContractRes.status, 400);

  const bootBefore = (await (await fetch(`${baseUrl}/api/erp/bootstrap`, { headers })).json()).data;
  const prevContractCounter = bootBefore.counters.contract;

  const ctrRes = await fetch(`${baseUrl}/api/contracts`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      client_id: createdClient.id,
      project_id: createdProject.id,
      type: 'complète',
      periodicite: 'mensuelle',
      montant_ht: 2500,
      heures_incluses: 8,
    }),
  });
  assert.equal(ctrRes.status, 201);
  const ctrBody = await ctrRes.json();
  const createdContract = ctrBody.data as Contract;
  assert.ok(ctrBody.counters.contract >= prevContractCounter + 1);
  assert.match(createdContract.numero_contrat, /^CTR-\d{4}-\d{3,}$/);

  // Project with linked contract cannot be deleted (409)
  const delBlockedProj = await fetch(`${baseUrl}/api/projects/${createdProject.id}`, {
    method: 'DELETE',
    headers,
  });
  assert.equal(delBlockedProj.status, 409);

  // Update contract preserves immutable numero_contrat
  const updateCtrRes = await fetch(`${baseUrl}/api/contracts/${createdContract.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ montant_ht: 3000, numero_contrat: 'HACKED-999' }),
  });
  assert.equal(updateCtrRes.status, 200);
  const updatedCtr = (await updateCtrRes.json()).data as Contract;
  assert.equal(updatedCtr.montant_ht, 3000);
  assert.equal(updatedCtr.numero_contrat, createdContract.numero_contrat);

  // Reload from disk and verify persisted updates
  reloadServerStateFromDisk();
  await reloginTokens();
  const reloadHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const bootReload = (await (await fetch(`${baseUrl}/api/erp/bootstrap`, { headers: reloadHeaders })).json()).data;
  assert.ok(bootReload.clients.some((c: { id: string; ville: string }) => c.id === createdClient.id && c.ville === 'Marrakech'));
  assert.ok(bootReload.projects.some((p: Project) => p.id === createdProject.id && p.nom_systeme === 'ERP Phase1 v2'));
  assert.ok(bootReload.contracts.some((c: Contract) => c.id === createdContract.id && c.montant_ht === 3000));

  // Linked seeded contract should return 409 if linked to invoice or site visit
  const linkedCtrId = bootReload.contracts.find((c: Contract) =>
    bootReload.invoices.some((i: Invoice) => i.contract_id === c.id) ||
    bootReload.siteVisits.some((v: SiteVisit) => v.contract_id === c.id)
  )?.id;
  if (linkedCtrId) {
    const delLinkedCtr = await fetch(`${baseUrl}/api/contracts/${linkedCtrId}`, { method: 'DELETE', headers: reloadHeaders });
    assert.equal(delLinkedCtr.status, 409);
  }

  // Delete bottom-up: Contract -> Project -> Clients
  assert.equal((await fetch(`${baseUrl}/api/contracts/${createdContract.id}`, { method: 'DELETE', headers: reloadHeaders })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/projects/${createdProject.id}`, { method: 'DELETE', headers: reloadHeaders })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/clients/${createdClient.id}`, { method: 'DELETE', headers: reloadHeaders })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/clients/${createdClient2.id}`, { method: 'DELETE', headers: reloadHeaders })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/clients/${importedClientId}`, { method: 'DELETE', headers: reloadHeaders })).status, 200);

  // Reload from disk and verify deletions persisted
  reloadServerStateFromDisk();
  await reloginTokens();
  const afterHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const bootAfter = (await (await fetch(`${baseUrl}/api/erp/bootstrap`, { headers: afterHeaders })).json()).data;
  assert.equal(bootAfter.contracts.some((c: Contract) => c.id === createdContract.id), false);
  assert.equal(bootAfter.projects.some((p: Project) => p.id === createdProject.id), false);
  assert.equal(bootAfter.clients.some((c: { id: string }) => c.id === createdClient.id), false);

  // Verify server-side audit logs recorded créer, modifier, supprimer for all 3 tables
  const logs = bootAfter.auditLogs as Array<{ action: string; table: string; enregistrement_id: string }>;
  for (const [table, id] of [
    ['Clients', createdClient.id],
    ['Projects', createdProject.id],
    ['Contracts', createdContract.id],
  ] as const) {
    assert.ok(logs.some((l) => l.table === table && l.enregistrement_id === id && l.action === 'créer'), `Missing create audit for ${table}`);
    assert.ok(logs.some((l) => l.table === table && l.enregistrement_id === id && l.action === 'modifier'), `Missing update audit for ${table}`);
    assert.ok(logs.some((l) => l.table === table && l.enregistrement_id === id && l.action === 'supprimer'), `Missing delete audit for ${table}`);
  }
});

test('Phase 1 RBAC blocks employe role from mutating Clients, Projects, and Contracts', async () => {
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };
  assert.equal((await fetch(`${baseUrl}/api/clients`, { method: 'POST', headers: empHeaders, body: JSON.stringify({ raison_sociale: 'No' }) })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/clients/import`, { method: 'POST', headers: empHeaders, body: JSON.stringify({ items: [] }) })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/clients/CLI-001`, { method: 'DELETE', headers: empHeaders })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/projects`, { method: 'POST', headers: empHeaders, body: JSON.stringify({ client_id: 'CLI-001', nom_systeme: 'No' }) })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/projects/PRJ-001`, { method: 'DELETE', headers: empHeaders })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/contracts`, { method: 'POST', headers: empHeaders, body: JSON.stringify({ client_id: 'CLI-001' }) })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/contracts/CTR-001`, { method: 'DELETE', headers: empHeaders })).status, 403);
});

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
  upsertPayrollWithAuditInDb,
  getPayrollByIdFromDb,
  listPayrollsFromDb,
  deletePayrollWithAuditInDb,
  upsertDailyReportWithAuditInDb,
  getDailyReportByIdFromDb,
  listDailyReportsFromDb,
  deleteDailyReportWithAuditInDb,
  upsertAttendanceWithAuditInDb,
  listAttendanceFromDb,
  deleteAttendanceWithAuditInDb,
  upsertSiteVisitWithAuditInDb,
  getSiteVisitByIdFromDb,
  listSiteVisitsFromDb,
  deleteSiteVisitWithAuditInDb,
} from '../../server/repositories/hrTerrainRepo.ts';
import type {
  AttendanceRecord,
  AuditLogEntry,
  DailyReport,
  Payroll,
  SiteVisit,
} from '../types/index.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let adminToken: string;
let adminEmail: string;
let rhToken: string;
let managerToken: string;
let empAToken: string;
let empBToken: string;
let comptableToken: string;

const PASS = 'Phase3Test!2026';

async function login(email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASS }),
  });
  assert.equal(res.status, 200, `Login failed for ${email}`);
  const json = await res.json();
  return json.token;
}

async function createUser(payload: {
  name: string;
  email: string;
  role: string;
  employee_id?: string;
}) {
  const res = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ ...payload, password: PASS }),
  });
  assert.equal(res.status, 201, `Create user failed for ${payload.email}`);
}

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-p3-hr-${process.pid}-${Date.now()}.json`);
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
    body: JSON.stringify({ password: PASS, confirmPassword: PASS }),
  });
  assert.equal(setupRes.status, 200);
  const setupJson = await setupRes.json();
  adminToken = setupJson.token;
  adminEmail = setupJson.user.email;

  await createUser({ name: 'RH Phase3', email: 'rh.p3@devnapp.ma', role: 'rh', employee_id: 'EMP-005' });
  await createUser({ name: 'Manager Phase3', email: 'mgr.p3@devnapp.ma', role: 'chef_equipe', employee_id: 'EMP-001' });
  await createUser({ name: 'EmpA Phase3', email: 'empa.p3@devnapp.ma', role: 'employe', employee_id: 'EMP-002' });
  await createUser({ name: 'EmpB Phase3', email: 'empb.p3@devnapp.ma', role: 'employe', employee_id: 'EMP-003' });
  await createUser({ name: 'Comptable Phase3', email: 'cmp.p3@devnapp.ma', role: 'comptable', employee_id: 'EMP-006' });

  rhToken = await login('rh.p3@devnapp.ma');
  managerToken = await login('mgr.p3@devnapp.ma');
  empAToken = await login('empa.p3@devnapp.ma');
  empBToken = await login('empb.p3@devnapp.ma');
  comptableToken = await login('cmp.p3@devnapp.ma');
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

test('AppContext excludes RH/terrain collections from /api/erp/sync payload and views use queryList', () => {
  const ctxSource = fs.readFileSync(path.join(process.cwd(), 'src/context/AppContext.tsx'), 'utf8');
  const syncMarker = ctxSource.indexOf("apiRequest('/api/erp/sync'");
  assert.ok(syncMarker > 0, 'Expected /api/erp/sync call in AppContext');
  const syncSnippet = ctxSource.slice(Math.max(0, syncMarker - 900), syncMarker + 120);
  for (const key of ['payload.payrolls', 'payload.dailyReports', 'payload.attendanceRecords', 'payload.siteVisits']) {
    assert.equal(syncSnippet.includes(key), false, `Found ${key} in /api/erp/sync payload builder`);
  }

  for (const view of [
    'src/components/ClientsView.tsx',
    'src/components/EmployeesView.tsx',
    'src/components/PayrollView.tsx',
    'src/components/TeamReportsView.tsx',
    'src/components/GroupAttendancePanel.tsx',
  ]) {
    const src = fs.readFileSync(path.join(process.cwd(), view), 'utf8');
    assert.ok(src.includes('queryList'), `Expected ${view} to use server-side queryList`);
  }
});

test('Server-side filters, combined filters, pagination, and empty results work across endpoints', async () => {
  const h = { Authorization: `Bearer ${adminToken}` };

  // Employees: departement + statut + search + empty
  const empDept = await (await fetch(`${baseUrl}/api/employees?departement=Technique&statut=actif`, { headers: h })).json();
  assert.ok(empDept.data.length > 0);
  assert.ok(empDept.data.every((e: any) => e.departement === 'Technique' && e.statut === 'actif'));

  const empPage = await (await fetch(`${baseUrl}/api/employees?limit=2&offset=0`, { headers: h })).json();
  assert.ok(empPage.data.length <= 2);
  assert.equal(typeof empPage.total, 'number');
  assert.ok(empPage.total >= empPage.data.length);

  const empEmpty = await (await fetch(`${baseUrl}/api/employees?search=ZZZ_NO_MATCH_999&limit=10`, { headers: h })).json();
  assert.deepEqual(empEmpty.data, []);
  assert.equal(empEmpty.total, 0);

  // Commercial & finance endpoints: pagination + filters + empty
  for (const endpoint of [
    '/api/clients',
    '/api/projects',
    '/api/contracts',
    '/api/invoices',
    '/api/quotes',
    '/api/payments',
    '/api/expenses',
  ]) {
    const res = await fetch(`${baseUrl}${endpoint}?limit=2&offset=0`, { headers: h });
    assert.equal(res.status, 200, `${endpoint} failed`);
    const body = await res.json();
    assert.ok(Array.isArray(body.data), `${endpoint} missing data array`);
    assert.ok(body.data.length <= 2, `${endpoint} did not apply limit`);
    assert.equal(typeof body.total, 'number', `${endpoint} missing total`);

    const emptyRes = await fetch(`${baseUrl}${endpoint}?search=ZZZ_EMPTY_TOKEN_2026&limit=10`, { headers: h });
    assert.equal(emptyRes.status, 200, `${endpoint} empty search failed`);
    const emptyBody = await emptyRes.json();
    assert.deepEqual(emptyBody.data, [], `${endpoint} expected empty data`);
    assert.equal(emptyBody.total, 0, `${endpoint} expected total 0`);
  }

  // Status + date range filters on invoices & expenses
  const invFiltered = await (await fetch(`${baseUrl}/api/invoices?statut=payée&from=2026-01-01&to=2026-12-31`, { headers: h })).json();
  assert.ok(Array.isArray(invFiltered.data));
  assert.ok(invFiltered.data.every((i: any) => i.statut === 'payée' && i.date_emission >= '2026-01-01' && i.date_emission <= '2026-12-31'));
});

test('Payroll workflow, RH/comptable privacy, validation (400), locks (409), and reload persistence', async () => {
  const rhH = { 'Content-Type': 'application/json', Authorization: `Bearer ${rhToken}` };
  const cmpH = { 'Content-Type': 'application/json', Authorization: `Bearer ${comptableToken}` };
  const empH = { 'Content-Type': 'application/json', Authorization: `Bearer ${empAToken}` };

  // Employe forbidden from reading or mutating payroll
  assert.equal((await fetch(`${baseUrl}/api/payrolls`, { headers: empH })).status, 403);
  assert.equal(
    (await fetch(`${baseUrl}/api/payrolls/generate`, { method: 'POST', headers: empH, body: JSON.stringify({ mois: '2026-11' }) })).status,
    403
  );

  // Invalid month -> 400
  assert.equal(
    (await fetch(`${baseUrl}/api/payrolls/generate`, { method: 'POST', headers: rhH, body: JSON.stringify({ mois: '2026-13' }) })).status,
    400
  );

  // RH generates payroll batch for 2026-12
  const genRes = await fetch(`${baseUrl}/api/payrolls/generate`, {
    method: 'POST',
    headers: rhH,
    body: JSON.stringify({ mois: '2026-12' }),
  });
  assert.equal(genRes.status, 200);
  const genBody = await genRes.json();
  assert.ok(genBody.data.length > 0);
  assert.ok(genBody.summary.created > 0);
  const slip = genBody.data[0] as Payroll;
  assert.equal(slip.statut, 'brouillon');

  // Comptable gets totalsOnly with ZERO individual wage leak over the wire
  const cmpGet = await fetch(`${baseUrl}/api/payrolls?mois=2026-12`, { headers: cmpH });
  assert.equal(cmpGet.status, 200);
  const cmpBody = await cmpGet.json();
  assert.equal(cmpBody.totalsOnly, true);
  assert.deepEqual(cmpBody.data, []);
  assert.equal(cmpBody.total, 0);
  assert.ok(cmpBody.totals && cmpBody.totals.net_a_payer > 0);
  // Comptable forbidden from mutating payroll
  assert.equal(
    (await fetch(`${baseUrl}/api/payrolls/generate`, { method: 'POST', headers: cmpH, body: JSON.stringify({ mois: '2026-12' }) })).status,
    403
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/payrolls/${slip.id}`, { method: 'PUT', headers: cmpH, body: JSON.stringify({ primes: 500 }) })).status,
    403
  );

  // RH updates variables on draft slip
  const updRes = await fetch(`${baseUrl}/api/payrolls/${slip.id}`, {
    method: 'PUT',
    headers: rhH,
    body: JSON.stringify({ primes: 1000, heures_sup: 200 }),
  });
  assert.equal(updRes.status, 200);
  const updSlip = (await updRes.json()).data as Payroll;
  assert.equal(updSlip.primes, 1000);
  assert.ok(updSlip.salaire_brut > slip.salaire_brut);

  // Direct brouillon -> payée transition rejected (400)
  assert.equal(
    (await fetch(`${baseUrl}/api/payrolls/${slip.id}`, { method: 'PUT', headers: rhH, body: JSON.stringify({ statut: 'payée' }) })).status,
    400
  );

  // Validate draft -> validée creates CAT-001 expense automatically
  const valRes = await fetch(`${baseUrl}/api/payrolls/${slip.id}`, {
    method: 'PUT',
    headers: rhH,
    body: JSON.stringify({ statut: 'validée' }),
  });
  assert.equal(valRes.status, 200);
  const valBody = await valRes.json();
  assert.equal(valBody.data.statut, 'validée');
  assert.ok(valBody.expense);
  assert.equal(valBody.expense.categorie_id, 'CAT-001');

  // Locked slip cannot be edited, reverted, or deleted (409)
  assert.equal(
    (await fetch(`${baseUrl}/api/payrolls/${slip.id}`, { method: 'PUT', headers: rhH, body: JSON.stringify({ primes: 999 }) })).status,
    409
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/payrolls/${slip.id}`, { method: 'PUT', headers: rhH, body: JSON.stringify({ statut: 'brouillon' }) })).status,
    409
  );
  assert.equal((await fetch(`${baseUrl}/api/payrolls/${slip.id}`, { method: 'DELETE', headers: rhH })).status, 409);

  // Mark paid
  const payRes = await fetch(`${baseUrl}/api/payrolls/${slip.id}`, {
    method: 'PUT',
    headers: rhH,
    body: JSON.stringify({ statut: 'payée' }),
  });
  assert.equal(payRes.status, 200);
  assert.equal((await payRes.json()).data.statut, 'payée');

  // Filtered query by mois + statut
  const filteredRes = await (await fetch(`${baseUrl}/api/payrolls?mois=2026-12&statut=payée`, { headers: rhH })).json();
  assert.ok(filteredRes.data.some((p: Payroll) => p.id === slip.id));

  // Disk reload preserves validated/paid slip
  reloadServerStateFromDisk();
  rhToken = await login('rh.p3@devnapp.ma');
  managerToken = await login('mgr.p3@devnapp.ma');
  empAToken = await login('empa.p3@devnapp.ma');
  empBToken = await login('empb.p3@devnapp.ma');
  comptableToken = await login('cmp.p3@devnapp.ma');
  adminToken = await login(adminEmail);

  const afterReload = await (
    await fetch(`${baseUrl}/api/payrolls?mois=2026-12&statut=payée`, {
      headers: { Authorization: `Bearer ${rhToken}` },
    })
  ).json();
  assert.ok(afterReload.data.some((p: Payroll) => p.id === slip.id));
});

test('Daily reports, attendance, and site visits enforce zero cross-employee leak and role validation', async () => {
  const mgrH = { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` };
  const empAH = { 'Content-Type': 'application/json', Authorization: `Bearer ${empAToken}` };
  const empBH = { 'Content-Type': 'application/json', Authorization: `Bearer ${empBToken}` };

  // Emp A creates own daily report
  const repRes = await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: empAH,
    body: JSON.stringify({
      employee_id: 'EMP-002',
      date: '2026-12-20',
      lieu: 'bureau',
      blocages: 'Aucun',
      plan_demain: 'Tests Phase 3',
      statut: 'soumis',
      tasks: [{ description: 'API REST', heures: 8, statut_tache: 'terminée' }],
    }),
  });
  assert.equal(repRes.status, 201);
  const repA = (await repRes.json()).data as DailyReport;

  // Emp A cannot self-validate own report -> 403
  assert.equal(
    (await fetch(`${baseUrl}/api/daily-reports/${repA.id}`, { method: 'PUT', headers: empAH, body: JSON.stringify({ statut: 'validé' }) })).status,
    403
  );

  // Emp B querying ?employee_id=EMP-002 gets ZERO rows from Emp A!
  const empBReports = await (await fetch(`${baseUrl}/api/daily-reports?employee_id=EMP-002`, { headers: empBH })).json();
  assert.ok(empBReports.data.every((r: DailyReport) => r.employee_id === 'EMP-003'));
  assert.equal(empBReports.data.some((r: DailyReport) => r.id === repA.id), false);

  // Manager validates Emp A's report and sees filtered date + statut
  const valRep = await fetch(`${baseUrl}/api/daily-reports/${repA.id}`, {
    method: 'PUT',
    headers: mgrH,
    body: JSON.stringify({ statut: 'validé', commentaire_manager: 'Parfait' }),
  });
  assert.equal(valRep.status, 200);
  assert.equal((await valRep.json()).data.statut, 'validé');

  const mgrFilteredRep = await (
    await fetch(`${baseUrl}/api/daily-reports?date=2026-12-20&statut=validé&search=API`, { headers: mgrH })
  ).json();
  assert.ok(mgrFilteredRep.data.some((r: DailyReport) => r.id === repA.id));

  // Emp A cannot delete validated report -> 409
  assert.equal((await fetch(`${baseUrl}/api/daily-reports/${repA.id}`, { method: 'DELETE', headers: empAH })).status, 409);

  // Manager batch-saves group attendance
  const batchRes = await fetch(`${baseUrl}/api/attendance/batch`, {
    method: 'POST',
    headers: mgrH,
    body: JSON.stringify({
      entries: [
        { employee_id: 'EMP-002', date: '2026-12-20', status: 'present', check_in: '09:00', note: 'À l’heure' },
        { employee_id: 'EMP-003', date: '2026-12-20', status: 'remote', check_in: '09:05', note: 'Télétravail' },
      ],
    }),
  });
  assert.equal(batchRes.status, 200);
  const batchBody = await batchRes.json();
  assert.equal(batchBody.summary.created, 2);

  // Employe cannot mutate attendance -> 403
  assert.equal(
    (await fetch(`${baseUrl}/api/attendance/batch`, { method: 'POST', headers: empAH, body: JSON.stringify({ entries: [] }) })).status,
    403
  );

  // Emp B querying ?employee_id=EMP-002 attendance gets ZERO rows from Emp A
  const empBAtt = await (await fetch(`${baseUrl}/api/attendance?employee_id=EMP-002&date=2026-12-20`, { headers: empBH })).json();
  assert.ok(empBAtt.data.every((a: AttendanceRecord) => a.employee_id === 'EMP-003'));

  // Site visit: Emp A creates visit with pending expense, cannot self-validate (403)
  const visitRes = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers: empAH,
    body: JSON.stringify({
      employee_id: 'EMP-002',
      client_id: 'CLI-001',
      date: '2026-12-20',
      motif: 'Audit réseau Phase 3',
      travail_effectue: 'Vérification switchs',
      resultat: 'résolu',
      facturable: true,
      montant_facturable: 900,
      expenses: [{ id: 'VEXP-P3-1', visit_id: '', type: 'essence', montant: 180, statut: 'en attente' }],
    }),
  });
  assert.equal(visitRes.status, 201);
  const visitA = (await visitRes.json()).data as SiteVisit;

  // Emp B querying ?employee_id=EMP-002 gets ZERO visits from Emp A
  const empBVisits = await (await fetch(`${baseUrl}/api/site-visits?employee_id=EMP-002`, { headers: empBH })).json();
  assert.ok(empBVisits.data.every((v: SiteVisit) => v.employee_id === 'EMP-003'));
  assert.equal(empBVisits.data.some((v: SiteVisit) => v.id === visitA.id), false);

  // Emp A cannot self-validate expenses
  assert.equal(
    (await fetch(`${baseUrl}/api/site-visits/${visitA.id}/validate`, { method: 'POST', headers: empAH, body: JSON.stringify({}) })).status,
    403
  );
  assert.equal(
    (
      await fetch(`${baseUrl}/api/site-visits/${visitA.id}`, {
        method: 'PUT',
        headers: empAH,
        body: JSON.stringify({
          expenses: [{ id: 'VEXP-P3-1', visit_id: visitA.id, type: 'essence', montant: 180, statut: 'validé' }],
        }),
      })
    ).status,
    403
  );

  // Admin validates site visit expenses -> creates CAT-008 expense
  const valVisit = await fetch(`${baseUrl}/api/site-visits/${visitA.id}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({}),
  });
  assert.equal(valVisit.status, 200);
  const valVisitBody = await valVisit.json();
  assert.ok(Array.isArray(valVisitBody.expenses) && valVisitBody.expenses.length === 1);
  assert.equal(valVisitBody.expenses[0].categorie_id, 'CAT-008');
  assert.equal(valVisitBody.data.expenses[0].statut, 'validé');

  // Filter site visits by resultat + date range + client_id
  const filteredVisits = await (
    await fetch(`${baseUrl}/api/site-visits?client_id=CLI-001&resultat=résolu&from=2026-12-20&to=2026-12-20&search=Audit`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
  ).json();
  assert.ok(filteredVisits.data.some((v: SiteVisit) => v.id === visitA.id));
});

test('hrTerrainRepo Drizzle round-trips payroll, daily report, attendance, and site visit against PostgreSQL', async (t) => {
  if (!isPostgresConfigured()) {
    t.skip('PostgreSQL is not configured in this environment.');
    return;
  }

  const stamp = Date.now();
  const payId = `PAY-P3TEST-${stamp}`;
  const repId = `REP-P3TEST-${stamp}`;
  const attId = `ATT-P3TEST-${stamp}`;
  const visitId = `VIS-P3TEST-${stamp}`;
  const auditIds: string[] = [];
  const mkAudit = (table: string, recId: string, action: AuditLogEntry['action']): AuditLogEntry => {
    const id = `LOG-P3-${stamp}-${Math.random().toString(36).slice(2, 7)}`;
    auditIds.push(id);
    return {
      id,
      horodatage: new Date().toISOString().replace('T', ' ').slice(0, 19),
      user_id: 'TEST-RUNNER',
      user_name: 'Phase3 Test',
      action,
      table,
      enregistrement_id: recId,
      ancien: null,
      nouveau: { id: recId },
      ip: '127.0.0.1',
    };
  };

  const payroll: Payroll = {
    id: payId,
    employee_id: 'EMP-002',
    mois: '2026-12',
    salaire_brut: 10000,
    primes: 0,
    heures_sup: 0,
    indemnites_deplacement: 0,
    cnss_salarie: 268.8,
    amo: 226,
    ir: 1100,
    avances: 0,
    autres_retenues: 0,
    net_a_payer: 8405.2,
    statut: 'brouillon',
  };
  const report: DailyReport = {
    id: repId,
    employee_id: 'EMP-002',
    date: '2026-12-25',
    lieu: 'bureau',
    heures_total: 8,
    blocages: '',
    plan_demain: 'Deploy',
    statut: 'soumis',
    tasks: [],
  };
  const att: AttendanceRecord = {
    id: attId,
    employee_id: 'EMP-002',
    date: '2026-12-25',
    status: 'present',
    check_in: '09:00',
    note: 'PG test',
  };
  const visit: SiteVisit = {
    id: visitId,
    employee_id: 'EMP-002',
    client_id: 'CLI-001',
    date: '2026-12-25',
    motif: 'PG test visit',
    heure_depart: '09:00',
    heure_arrivee: '10:00',
    heure_retour: '12:00',
    travail_effectue: 'Checked server',
    resultat: 'résolu',
    facturable: false,
    montant_facturable: 0,
    expenses: [],
  };

  try {
    await upsertPayrollWithAuditInDb(payroll, mkAudit('Payrolls', payId, 'créer'));
    assert.equal((await getPayrollByIdFromDb(payId))?.net_a_payer, 8405.2);
    assert.ok((await listPayrollsFromDb({ mois: '2026-12', employeeId: 'EMP-002' })).some((p) => p.id === payId));
    await deletePayrollWithAuditInDb(payId, mkAudit('Payrolls', payId, 'supprimer'));
    assert.equal(await getPayrollByIdFromDb(payId), null);

    await upsertDailyReportWithAuditInDb(report, mkAudit('DailyReports', repId, 'créer'));
    assert.equal((await getDailyReportByIdFromDb(repId))?.date, '2026-12-25');
    assert.ok((await listDailyReportsFromDb({ date: '2026-12-25', employeeId: 'EMP-002' })).some((r) => r.id === repId));
    await deleteDailyReportWithAuditInDb(repId, mkAudit('DailyReports', repId, 'supprimer'));
    assert.equal(await getDailyReportByIdFromDb(repId), null);

    await upsertAttendanceWithAuditInDb(att, mkAudit('Attendance', attId, 'créer'));
    assert.ok((await listAttendanceFromDb({ date: '2026-12-25', status: 'present', employeeId: 'EMP-002' })).some((a) => a.id === attId));
    await deleteAttendanceWithAuditInDb(attId, mkAudit('Attendance', attId, 'supprimer'));

    await upsertSiteVisitWithAuditInDb(visit, mkAudit('SiteVisits', visitId, 'créer'));
    assert.equal((await getSiteVisitByIdFromDb(visitId))?.resultat, 'résolu');
    assert.ok((await listSiteVisitsFromDb({ date: '2026-12-25', resultat: 'résolu', clientId: 'CLI-001' })).some((v) => v.id === visitId));
    await deleteSiteVisitWithAuditInDb(visitId, mkAudit('SiteVisits', visitId, 'supprimer'));
    assert.equal(await getSiteVisitByIdFromDb(visitId), null);
  } finally {
    await db.delete(schema.payrolls).where(eq(schema.payrolls.id, payId));
    await db.delete(schema.dailyReports).where(eq(schema.dailyReports.id, repId));
    await db.delete(schema.attendanceRecords).where(eq(schema.attendanceRecords.id, attId));
    await db.delete(schema.siteVisits).where(eq(schema.siteVisits.id, visitId));
    for (const id of auditIds) {
      await db.delete(schema.auditLogs).where(eq(schema.auditLogs.id, id));
    }
  }
});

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
import { createExpressApp, resetServerState } from '../../server.ts';
import { isPostgresConfigured, db } from '../db/index.ts';
import * as schema from '../db/schema.ts';
import {
  advanceBillingDate,
  diffDaysUtc,
  planQuoteAcceptanceToInvoice,
  planCreditNote,
  planPaymentReconciliation,
  planRecurringBillingBatch,
  computeOverdueReminders,
  buildExpensesFromSiteVisitValidation,
  buildExpensesFromDailyReportValidation,
  computeDashboardKpis,
} from '../../server/services/automationService.ts';
import {
  createPaymentReminderWithAuditInDb,
  getIdempotencyKeyInDb,
  listAuditLogsFilteredFromDb,
  listPaymentRemindersFromDb,
} from '../../server/repositories/automationRepo.ts';
import { buildMonthlyPayrollBatch } from './calculations.ts';
import type {
  AttendanceRecord,
  AuditLogEntry,
  Contract,
  DailyReport,
  Employee,
  Invoice,
  PaymentReminder,
  Payroll,
  Quote,
  SiteVisit,
} from '../types/index.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let adminToken: string;
let comptableToken: string;
let employeToken: string;

const PASS = 'Phase4Test!2026';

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
  tempStorePath = path.join(os.tmpdir(), `devnapp-p4-auto-${process.pid}-${Date.now()}.json`);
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

  await createUser({ name: 'Comptable Phase4', email: 'cmp.p4@devnapp.ma', role: 'comptable', employee_id: 'EMP-006' });
  await createUser({ name: 'Employe Phase4', email: 'emp.p4@devnapp.ma', role: 'employe', employee_id: 'EMP-002' });

  comptableToken = await login('cmp.p4@devnapp.ma');
  employeToken = await login('emp.p4@devnapp.ma');
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 0. Static architecture guard: Phase 4 collections removed from frontend sync
// ─────────────────────────────────────────────────────────────────────────────

test('AppContext excludes Phase 4 collections from /api/erp/sync auto-save payload', () => {
  const ctxSource = fs.readFileSync(path.join(process.cwd(), 'src/context/AppContext.tsx'), 'utf8');
  const syncMarker = ctxSource.indexOf("apiRequest('/api/erp/sync'");
  assert.ok(syncMarker > 0, 'Expected /api/erp/sync call in AppContext');
  const syncSnippet = ctxSource.slice(Math.max(0, syncMarker - 900), syncMarker + 120);
  for (const key of [
    'payload.settings',
    'payload.invoices',
    'payload.quotes',
    'payload.payments',
    'payload.expenses',
    'payload.counters',
  ]) {
    assert.equal(syncSnippet.includes(key), false, `Found ${key} in /api/erp/sync payload builder`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Unit tests for pure automation service rules & edge cases
// ─────────────────────────────────────────────────────────────────────────────

test('advanceBillingDate handles month-end, leap year, quarterly, and yearly boundaries', () => {
  assert.equal(advanceBillingDate('2026-01-31', 'mensuelle'), '2026-02-28');
  assert.equal(advanceBillingDate('2024-01-31', 'mensuelle'), '2024-02-29'); // leap year
  assert.equal(advanceBillingDate('2026-11-30', 'trimestrielle'), '2027-02-28');
  assert.equal(advanceBillingDate('2024-02-29', 'annuelle'), '2025-02-28');
  assert.equal(diffDaysUtc('2026-03-10', '2026-03-01'), 9);
});

test('planQuoteAcceptanceToInvoice copies lines & VAT and replays idempotently', () => {
  const quote: Quote = {
    id: 'QUO-TEST-1',
    numero: 'DE-2026-0099',
    client_id: 'CLI-001',
    date_emission: '2026-04-01',
    date_validite: '2026-05-01',
    total_ht: 10000,
    taux_tva: 20,
    montant_tva: 2000,
    total_ttc: 12000,
    statut: 'envoyé',
    items: [
      {
        id: 'QITEM-1',
        invoice_id: '',
        designation: 'Audit technique',
        quantite: 2,
        unite: 'jour',
        prix_unitaire_ht: 5000,
        remise_ligne: 0,
        total_ligne_ht: 10000,
      },
    ],
  };

  const first = planQuoteAcceptanceToInvoice({
    quote,
    existingInvoices: [],
    settings: { default_vat_rate: 20, invoice_legal_notes: 'Mentions' },
    invoiceId: 'INV-FROM-Q1',
    today: '2026-04-05',
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.replayed, false);
  assert.equal(first.invoice.statut, 'brouillon');
  assert.equal(first.invoice.total_ht, 10000);
  assert.equal(first.invoice.montant_tva, 2000);
  assert.equal(first.invoice.total_ttc, 12000);
  assert.equal(first.quote.statut, 'converti');
  assert.equal(first.quote.converted_invoice_id, 'INV-FROM-Q1');

  // Replay with converted quote returns same invoice
  const second = planQuoteAcceptanceToInvoice({
    quote: first.quote,
    existingInvoices: [first.invoice],
    settings: { default_vat_rate: 20, invoice_legal_notes: 'Mentions' },
    invoiceId: 'INV-DUPLICATE',
    today: '2026-04-06',
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.replayed, true);
  assert.equal(second.invoice.id, 'INV-FROM-Q1');
});

test('planCreditNote caps remaining creditable amount and supports idempotent replay', () => {
  const origin: Invoice = {
    id: 'INV-ORIG-1',
    numero: 'FA-2026-0001',
    type: 'vente',
    client_id: 'CLI-001',
    date_emission: '2026-04-01',
    date_echeance: '2026-05-01',
    total_ht: 1000,
    taux_tva: 20,
    montant_tva: 200,
    total_ttc: 1200,
    remise: 0,
    statut: 'validée',
    montant_paye: 0,
    reste_a_payer: 1200,
    items: [],
  };

  const first = planCreditNote({
    origin,
    existingInvoices: [origin],
    counters: { invoice: 1, creditNote: 0, quote: 0, contract: 0 },
    requestedAmount: 600,
    motif: 'Remise partielle',
    creditNoteId: 'AV-1',
    settings: { default_vat_rate: 20 },
    today: '2026-04-10',
    idempotencyKey: 'cn-key-1',
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.creditNote.numero, 'AV-2026-0001');
  assert.equal(first.creditNote.total_ttc, -600);
  assert.equal(first.creditNote.total_ht, -500);
  assert.equal(first.creditNote.montant_tva, -100);

  // Replay returns same credit note
  const replay = planCreditNote({
    origin,
    existingInvoices: [origin, first.creditNote],
    counters: first.counters,
    requestedAmount: 600,
    motif: 'Remise partielle',
    creditNoteId: 'AV-DUP',
    settings: { default_vat_rate: 20 },
    today: '2026-04-10',
    idempotencyKey: 'cn-key-1',
  });
  assert.equal(replay.ok, true);
  if (!replay.ok) return;
  assert.equal(replay.replayed, true);
  assert.equal(replay.creditNote.id, 'AV-1');

  // Exceeding remaining creditable 600 DH is rejected
  const excessive = planCreditNote({
    origin,
    existingInvoices: [origin, first.creditNote],
    counters: first.counters,
    requestedAmount: 700,
    motif: 'Trop élevé',
    creditNoteId: 'AV-2',
    settings: { default_vat_rate: 20 },
    today: '2026-04-10',
  });
  assert.equal(excessive.ok, false);
  if (!excessive.ok) assert.equal(excessive.status, 400);
});

test('planPaymentReconciliation handles partial payment, full payment, overpayment, and draft block', () => {
  const draftInv: Invoice = {
    id: 'INV-DRAFT',
    numero: 'BROUILLON',
    type: 'vente',
    client_id: 'CLI-001',
    date_emission: '2026-04-01',
    date_echeance: '2026-05-01',
    total_ht: 1000,
    taux_tva: 20,
    montant_tva: 200,
    total_ttc: 1200,
    remise: 0,
    statut: 'brouillon',
    montant_paye: 0,
    reste_a_payer: 1200,
    items: [],
  };

  const blocked = planPaymentReconciliation({
    invoice: draftInv,
    existingPayments: [],
    paymentId: 'PAY-0',
    montant: 500,
    mode: 'virement',
    reference: 'REF-0',
    banque: 'CIH',
    datePaiement: '2026-04-02',
    actorId: 'USR-1',
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.status, 409);

  const validInv: Invoice = { ...draftInv, id: 'INV-VAL', numero: 'FA-2026-0010', statut: 'validée' };

  const partial = planPaymentReconciliation({
    invoice: validInv,
    existingPayments: [],
    paymentId: 'PAY-1',
    montant: 500,
    mode: 'virement',
    reference: 'REF-1',
    banque: 'CIH',
    datePaiement: '2026-04-02',
    actorId: 'USR-1',
    idempotencyKey: 'pay-key-1',
  });
  assert.equal(partial.ok, true);
  if (!partial.ok) return;
  assert.equal(partial.invoice.statut, 'payée partiellement');
  assert.equal(partial.invoice.montant_paye, 500);
  assert.equal(partial.invoice.reste_a_payer, 700);

  const overpay = planPaymentReconciliation({
    invoice: partial.invoice,
    existingPayments: [partial.payment],
    paymentId: 'PAY-OVER',
    montant: 800,
    mode: 'virement',
    reference: 'REF-OVER',
    banque: 'CIH',
    datePaiement: '2026-04-03',
    actorId: 'USR-1',
  });
  assert.equal(overpay.ok, false);
  if (!overpay.ok) assert.equal(overpay.status, 400);

  const full = planPaymentReconciliation({
    invoice: partial.invoice,
    existingPayments: [partial.payment],
    paymentId: 'PAY-2',
    montant: 700,
    mode: 'chèque',
    reference: 'CHQ-2',
    banque: 'AWB',
    datePaiement: '2026-04-05',
    actorId: 'USR-1',
  });
  assert.equal(full.ok, true);
  if (!full.ok) return;
  assert.equal(full.invoice.statut, 'payée');
  assert.equal(full.invoice.reste_a_payer, 0);
});

test('planRecurringBillingBatch bills only due active contracts and prevents duplicate runs', () => {
  const contracts: Contract[] = [
    {
      id: 'CTR-DUE',
      numero_contrat: 'CT-2026-01',
      client_id: 'CLI-001',
      project_id: 'PRJ-001',
      type: 'maintenance corrective',
      date_debut: '2026-01-01',
      date_fin: '2027-01-01',
      periodicite: 'mensuelle',
      montant_ht: 2000,
      renouvellement_auto: true,
      preavis_jours: 30,
      prochaine_facturation: '2026-01-31',
      sla_description: 'SLA 24h',
      heures_incluses: 10,
      statut: 'actif',
    },
    {
      id: 'CTR-FUTURE',
      numero_contrat: 'CT-2026-02',
      client_id: 'CLI-001',
      project_id: 'PRJ-001',
      type: 'maintenance corrective',
      date_debut: '2026-01-01',
      date_fin: '2027-01-01',
      periodicite: 'mensuelle',
      montant_ht: 1500,
      renouvellement_auto: true,
      preavis_jours: 30,
      prochaine_facturation: '2026-05-01',
      sla_description: 'SLA',
      heures_incluses: 5,
      statut: 'actif',
    },
    {
      id: 'CTR-EXPIRED',
      numero_contrat: 'CT-2026-03',
      client_id: 'CLI-001',
      project_id: 'PRJ-001',
      type: 'maintenance corrective',
      date_debut: '2025-01-01',
      date_fin: '2026-01-01',
      periodicite: 'mensuelle',
      montant_ht: 1000,
      renouvellement_auto: false,
      preavis_jours: 30,
      prochaine_facturation: '2026-01-15',
      sla_description: 'SLA',
      heures_incluses: 5,
      statut: 'actif',
    },
  ];

  const run1 = planRecurringBillingBatch({
    contracts,
    existingInvoices: [],
    clients: [],
    settings: { default_vat_rate: 20 },
    today: '2026-02-01',
    idFactory: (i) => `INV-REC-${i}`,
  });
  assert.equal(run1.newInvoices.length, 1);
  assert.equal(run1.newInvoices[0].contract_id, 'CTR-DUE');
  assert.equal(run1.newInvoices[0].total_ht, 2000);
  assert.equal(run1.newInvoices[0].total_ttc, 2400);
  assert.equal(run1.updatedContracts[0].prochaine_facturation, '2026-02-28');

  // Duplicate run on same date produces 0 new invoices
  const run2 = planRecurringBillingBatch({
    contracts: contracts.map((c) => run1.updatedContracts.find((u) => u.id === c.id) || c),
    existingInvoices: run1.newInvoices,
    clients: [],
    settings: { default_vat_rate: 20 },
    today: '2026-02-01',
    usedIdempotencyKeys: new Set(run1.idempotencyKeys.map((k) => k.key)),
  });
  assert.equal(run2.newInvoices.length, 0);
});

test('computeOverdueReminders computes exact UTC overdue days and skips ineligible statuses', () => {
  const invoices: Invoice[] = [
    {
      id: 'INV-PAST',
      numero: 'FA-2026-0001',
      type: 'vente',
      client_id: 'CLI-1',
      date_emission: '2026-01-01',
      date_echeance: '2026-01-15',
      total_ht: 1000,
      taux_tva: 20,
      montant_tva: 200,
      total_ttc: 1200,
      remise: 0,
      statut: 'validée',
      montant_paye: 0,
      reste_a_payer: 1200,
      items: [],
    },
    {
      id: 'INV-PAID',
      numero: 'FA-2026-0002',
      type: 'vente',
      client_id: 'CLI-1',
      date_emission: '2026-01-01',
      date_echeance: '2026-01-10',
      total_ht: 500,
      taux_tva: 20,
      montant_tva: 100,
      total_ttc: 600,
      remise: 0,
      statut: 'payée',
      montant_paye: 600,
      reste_a_payer: 0,
      items: [],
    },
    {
      id: 'INV-DRAFT',
      numero: 'BROUILLON',
      type: 'vente',
      client_id: 'CLI-1',
      date_emission: '2026-01-01',
      date_echeance: '2026-01-05',
      total_ht: 500,
      taux_tva: 20,
      montant_tva: 100,
      total_ttc: 600,
      remise: 0,
      statut: 'brouillon',
      montant_paye: 0,
      reste_a_payer: 600,
      items: [],
    },
  ];
  const reminders: PaymentReminder[] = [
    {
      id: 'REM-1',
      invoice_id: 'INV-PAST',
      client_id: 'CLI-1',
      date_envoi: '2026-01-20T10:00:00.000Z',
      type: 'email',
      destinataire: 'client@test.ma',
      message: 'Rappel',
      statut: 'envoyé',
    },
  ];

  const overdue = computeOverdueReminders({
    invoices,
    clients: [],
    reminders,
    settings: { reminder_delay_days: 7 },
    today: '2026-01-25',
  });
  assert.equal(overdue.length, 1);
  assert.equal(overdue[0].invoice_id, 'INV-PAST');
  assert.equal(overdue[0].days_overdue, 10);
  assert.equal(overdue[0].eligible_for_reminder, true);
  assert.equal(overdue[0].reminders_sent_count, 1);
});

test('Site visit & daily report validation create project-linked expenses idempotently', () => {
  const visit: SiteVisit = {
    id: 'VIS-1',
    employee_id: 'EMP-1',
    client_id: 'CLI-1',
    project_id: 'PRJ-42',
    date: '2026-04-10',
    motif: 'Installation',
    heure_depart: '09:00',
    heure_arrivee: '10:00',
    heure_retour: '11:00',
    travail_effectue: 'OK',
    resultat: 'résolu',
    facturable: true,
    expenses: [
      { id: 'VE-1', visit_id: 'VIS-1', type: 'transport', montant: 250, statut: 'en attente' },
    ],
  };

  const firstVisit = buildExpensesFromSiteVisitValidation({
    visit,
    existingExpenses: [],
    usedIdempotencyKeys: new Set(),
    actorName: 'Manager',
  });
  assert.equal(firstVisit.newExpenses.length, 1);
  assert.equal(firstVisit.newExpenses[0].project_id, 'PRJ-42');
  assert.equal(firstVisit.newExpenses[0].montant_ttc, 250);

  const secondVisit = buildExpensesFromSiteVisitValidation({
    visit: firstVisit.updatedVisit,
    existingExpenses: firstVisit.newExpenses,
    usedIdempotencyKeys: new Set(firstVisit.idempotencyEntries.map((e) => e.key)),
    actorName: 'Manager',
  });
  assert.equal(secondVisit.newExpenses.length, 0);

  const report: DailyReport = {
    id: 'REP-9',
    employee_id: 'EMP-1',
    date: '2026-04-10',
    lieu: 'bureau',
    heures_total: 8,
    blocages: '',
    plan_demain: '',
    statut: 'soumis',
    tasks: [
      {
        id: 'T1',
        report_id: 'REP-9',
        project_id: 'PRJ-42',
        client_id: 'CLI-1',
        description: 'Support',
        heures: 8,
        statut_tache: 'terminée',
      },
    ],
    receipts: [
      { id: 'RC-1', type: 'repas', montant: 120, description: 'Déjeuner client' },
    ],
  };
  const reportRes = buildExpensesFromDailyReportValidation({
    report,
    linkedVisits: [],
    existingExpenses: [],
    usedIdempotencyKeys: new Set(),
    actorName: 'Manager',
  });
  assert.equal(reportRes.newExpenses.length, 1);
  assert.equal(reportRes.newExpenses[0].project_id, 'PRJ-42');
  assert.equal(reportRes.newExpenses[0].daily_report_id, 'REP-9');
  assert.equal(reportRes.newExpenses[0].montant_ttc, 120);
});

test('buildMonthlyPayrollBatch deducts unexcused absences and never overwrites validated/paid slips', () => {
  const emp: Employee = {
    id: 'EMP-ATT-1',
    matricule: 'M001',
    nom: 'El Amrani',
    prenom: 'Karim',
    poste: 'Technicien',
    departement: 'Tech',
    date_embauche: '2024-01-01',
    salaire_brut_base: 5200, // 200 DH/day on 26-day base
    statut: 'actif',
  } as Employee;

  const attendance: AttendanceRecord[] = [
    { id: 'A1', employee_id: 'EMP-ATT-1', date: '2026-03-02', status: 'present', marked_by: 'USR-1' },
    { id: 'A2', employee_id: 'EMP-ATT-1', date: '2026-03-03', status: 'absent', marked_by: 'USR-1' },
    { id: 'A3', employee_id: 'EMP-ATT-1', date: '2026-03-04', status: 'absent', marked_by: 'USR-1' },
  ];

  const batch1 = buildMonthlyPayrollBatch({
    monthStr: '2026-03',
    employees: [emp],
    siteVisits: [],
    existingPayrolls: [],
    settings: { cnss_rate_employee: 4.48, cnss_ceiling: 6000, amo_rate_employee: 2.26 } as any,
    attendanceRecords: attendance,
  });
  assert.equal(batch1.payrolls.length, 1);
  assert.equal(batch1.payrolls[0].attendance_summary?.unexcused_absent_days, 2);
  assert.equal(batch1.payrolls[0].attendance_summary?.absence_deduction, 400);

  // Mark slip validated, regenerate — must NOT be overwritten
  const validatedSlip: Payroll = { ...batch1.payrolls[0], statut: 'validée', net_a_payer: 9999 };
  const batch2 = buildMonthlyPayrollBatch({
    monthStr: '2026-03',
    employees: [emp],
    siteVisits: [],
    existingPayrolls: [validatedSlip],
    settings: { cnss_rate_employee: 4.48, cnss_ceiling: 6000, amo_rate_employee: 2.26 } as any,
    attendanceRecords: [],
  });
  assert.equal(batch2.preserved, 1);
  assert.equal(batch2.created, 0);
  assert.equal(batch2.payrolls[0].net_a_payer, 9999);
});

test('computeDashboardKpis redacts financial totals when permissions are denied', () => {
  const kpis = computeDashboardKpis({
    invoices: [
      {
        id: 'I1',
        numero: 'FA-1',
        type: 'vente',
        client_id: 'C1',
        date_emission: '2026-04-02',
        date_echeance: '2026-04-05',
        total_ht: 1000,
        taux_tva: 20,
        montant_tva: 200,
        total_ttc: 1200,
        remise: 0,
        statut: 'validée',
        montant_paye: 0,
        reste_a_payer: 1200,
        items: [],
      },
    ],
    payments: [],
    expenses: [],
    employees: [],
    contracts: [],
    dailyReports: [],
    siteVisits: [],
    clients: [{ id: 'C1', raison_sociale: 'Client Test' } as any],
    settings: { reminder_delay_days: 7 },
    period: 'mois',
    today: '2026-04-10',
    permissions: { canViewFinance: false, canViewProfit: false, canViewPayroll: false },
  });
  assert.equal(kpis.ca_facture, 0);
  assert.equal(kpis.benefice_net, 0);
  assert.equal(kpis.masse_salariale, 0);
  assert.equal(kpis.factures_en_retard_count, 1);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. End-to-end HTTP API tests against Express routes
// ─────────────────────────────────────────────────────────────────────────────

test('HTTP Phase 4 flow: server totals, quote accept idempotency, locked invoice, payment, credit note, reminders, settings, audit logs, KPIs', async () => {
  // 1) Create quote with tampered totals — server must recompute HT=2000, TVA=400, TTC=2400
  const quoteRes = await fetch(`${baseUrl}/api/quotes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      client_id: 'CLI-001',
      date_emission: '2026-04-01',
      date_validite: '2026-05-01',
      taux_tva: 20,
      total_ht: 1, // tampered
      montant_tva: 1, // tampered
      total_ttc: 2, // tampered
      items: [
        { designation: 'Service Phase 4', quantite: 2, unite: 'jour', prix_unitaire_ht: 1000, remise_ligne: 0 },
      ],
    }),
  });
  assert.equal(quoteRes.status, 201);
  const quoteJson = await quoteRes.json();
  const quoteId = quoteJson.data.id;
  assert.equal(quoteJson.data.total_ht, 2000);
  assert.equal(quoteJson.data.montant_tva, 400);
  assert.equal(quoteJson.data.total_ttc, 2400);

  // 2) Accept quote -> draft invoice (idempotent replay returns same invoice)
  const accept1 = await fetch(`${baseUrl}/api/quotes/${quoteId}/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(accept1.status, 201);
  const accept1Json = await accept1.json();
  assert.equal(accept1Json.invoice.statut, 'brouillon');
  assert.equal(accept1Json.invoice.total_ttc, 2400);
  const invId = accept1Json.invoice.id;

  const accept2 = await fetch(`${baseUrl}/api/quotes/${quoteId}/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(accept2.status, 200);
  const accept2Json = await accept2.json();
  assert.equal(accept2Json.invoice.id, invId);

  // 3) Validate invoice -> sequential FA-YYYY-NNNN; locked against PUT & DELETE
  const valRes = await fetch(`${baseUrl}/api/invoices/${invId}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(valRes.status, 200);
  const valJson = await valRes.json();
  assert.match(valJson.data.numero, /^FA-\d{4}-\d{4}$/);

  const lockPut = await fetch(`${baseUrl}/api/invoices/${invId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ notes: 'hack' }),
  });
  assert.equal(lockPut.status, 409);

  const lockDel = await fetch(`${baseUrl}/api/invoices/${invId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(lockDel.status, 409);

  // 4) Record partial payment with Idempotency-Key + replay safety + reject overpayment
  const payKey = `p4-pay-${Date.now()}`;
  const pay1 = await fetch(`${baseUrl}/api/payments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': payKey,
      Authorization: `Bearer ${comptableToken}`,
    },
    body: JSON.stringify({
      invoice_id: invId,
      montant: 1000,
      mode: 'virement',
      reference: 'VIR-P4-1',
      banque: 'CIH',
      date_paiement: '2026-04-02',
    }),
  });
  assert.ok(pay1.status === 200 || pay1.status === 201);
  const pay1Json = await pay1.json();
  assert.equal(pay1Json.invoice.statut, 'payée partiellement');
  assert.equal(pay1Json.invoice.reste_a_payer, 1400);

  const payReplay = await fetch(`${baseUrl}/api/payments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': payKey,
      Authorization: `Bearer ${comptableToken}`,
    },
    body: JSON.stringify({
      invoice_id: invId,
      montant: 1000,
      mode: 'virement',
      reference: 'VIR-P4-1',
      banque: 'CIH',
      date_paiement: '2026-04-02',
    }),
  });
  assert.equal(payReplay.status, 200);
  const payReplayJson = await payReplay.json();
  assert.equal(payReplayJson.data.id, pay1Json.data.id);

  const overpay = await fetch(`${baseUrl}/api/payments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${comptableToken}` },
    body: JSON.stringify({
      invoice_id: invId,
      montant: 5000,
      mode: 'virement',
      reference: 'VIR-OVER',
      banque: 'CIH',
      date_paiement: '2026-04-02',
    }),
  });
  assert.equal(overpay.status, 400);

  // 5) Credit note bounded to 2400 DH
  const cnBad = await fetch(`${baseUrl}/api/invoices/${invId}/credit-note`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ amount: 3000, motif: 'Excess' }),
  });
  assert.equal(cnBad.status, 400);

  const cnOk = await fetch(`${baseUrl}/api/invoices/${invId}/credit-note`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ amount: 600, motif: 'Remise accordée' }),
  });
  assert.equal(cnOk.status, 201);
  const cnJson = await cnOk.json();
  assert.match(cnJson.data.numero, /^AV-\d{4}-\d{4}$/);

  // 6) RBAC: employe gets 403 on settings & audit logs
  const empSettings = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` },
    body: JSON.stringify({ default_vat_rate: 10 }),
  });
  assert.equal(empSettings.status, 403);

  const empAudit = await fetch(`${baseUrl}/api/audit-logs`, {
    headers: { Authorization: `Bearer ${employeToken}` },
  });
  assert.equal(empAudit.status, 403);

  // 7) PUT /api/settings writes audit log & persists
  const settingsRes = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ reminder_delay_days: 14 }),
  });
  assert.equal(settingsRes.status, 200);
  const settingsJson = await settingsRes.json();
  assert.equal(settingsJson.data.reminder_delay_days, 14);

  // 8) Server-side audit logs filter + pagination
  const auditRes = await fetch(`${baseUrl}/api/audit-logs?table=Settings&limit=10&offset=0`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(auditRes.status, 200);
  const auditJson = await auditRes.json();
  assert.ok(auditJson.data.length >= 1);
  assert.ok(auditJson.data.every((l: AuditLogEntry) => l.table === 'Settings'));

  // 9) Dashboard KPIs with RBAC redaction
  const adminKpiRes = await fetch(`${baseUrl}/api/dashboard/kpis?period=annee`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminKpiRes.status, 200);
  const adminKpiJson = await adminKpiRes.json();
  assert.equal(typeof adminKpiJson.data.ca_facture, 'number');
  assert.ok(adminKpiJson.data.ca_facture >= 2400);

  const empKpiRes = await fetch(`${baseUrl}/api/dashboard/kpis?period=annee`, {
    headers: { Authorization: `Bearer ${employeToken}` },
  });
  assert.equal(empKpiRes.status, 200);
  const empKpiJson = await empKpiRes.json();
  assert.equal(empKpiJson.data.ca_facture, 0);
  assert.equal(empKpiJson.data.benefice_net, 0);
  assert.equal(empKpiJson.data.masse_salariale, 0);

  // 10) Recurring billing endpoint returns success & is idempotent on immediate replay
  const bill1 = await fetch(`${baseUrl}/api/contracts/run-billing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ today: '2026-11-01' }),
  });
  assert.equal(bill1.status, 200);
  const bill2 = await fetch(`${baseUrl}/api/contracts/run-billing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ today: '2026-11-01' }),
  });
  assert.equal(bill2.status, 200);
  const bill2Json = await bill2.json();
  assert.equal(bill2Json.count, 0);

  // 11) Reminders GET responds with list & history
  const remGet = await fetch(`${baseUrl}/api/reminders`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(remGet.status, 200);
  const remJson = await remGet.json();
  assert.equal(Array.isArray(remJson.data), true);
  assert.equal(Array.isArray(remJson.history), true);
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Live PostgreSQL round-trip test for Phase 4 tables (cleaned up in finally)
// ─────────────────────────────────────────────────────────────────────────────

test('Live Postgres round-trip: payment_reminders, idempotency_keys, and filtered audit_logs', async (t) => {
  if (!isPostgresConfigured() || !db) {
    t.skip('PostgreSQL not configured');
    return;
  }

  const remId = `REM-TEST-P4-${Date.now()}`;
  const idemKey = `idem-test-p4-${Date.now()}`;
  const auditId = `AUD-TEST-P4-${Date.now()}`;

  try {
    const reminder: PaymentReminder = {
      id: remId,
      invoice_id: 'INV-TEST-P4',
      client_id: 'CLI-TEST-P4',
      date_envoi: new Date().toISOString(),
      type: 'email',
      destinataire: 'client@test.ma',
      message: 'Test rappel Phase 4',
      statut: 'envoyé',
      idempotency_key: idemKey,
    };
    const audit: AuditLogEntry = {
      id: auditId,
      user_id: 'USR-TEST-P4',
      user_name: 'Test Runner',
      action: 'créer',
      table: 'Reminders',
      enregistrement_id: remId,
      nouveau: { invoice_id: reminder.invoice_id },
      ip: '127.0.0.1',
      horodatage: new Date().toISOString(),
    };

    await createPaymentReminderWithAuditInDb({
      reminder,
      auditEntry: audit,
      idempotency: { key: idemKey, scope: 'reminder', response: { id: remId } },
    });

    const fetched = await listPaymentRemindersFromDb({ invoiceId: 'INV-TEST-P4' });
    assert.ok(fetched.some((r) => r.id === remId));

    const idemRow = await getIdempotencyKeyInDb(idemKey);
    assert.ok(idemRow);
    assert.equal(idemRow?.scope, 'reminder');

    const logs = await listAuditLogsFilteredFromDb({ table: 'Reminders', search: remId });
    assert.ok(logs.some((l) => l.id === auditId));
  } finally {
    await db.delete(schema.paymentReminders).where(eq(schema.paymentReminders.id, remId));
    await db.delete(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, idemKey));
    await db.delete(schema.auditLogs).where(eq(schema.auditLogs.id, auditId));
  }
});

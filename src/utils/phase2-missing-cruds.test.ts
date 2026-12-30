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
let adminToken: string;
let employeToken: string;

const ADMIN_PASS = 'Phase2Admin!2026';
const EMP_PASS = 'Phase2Emp!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-phase2-missing-test-${process.pid}-${Date.now()}.json`);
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
      name: 'Employe Phase2',
      email: 'emp.phase2.missing@devnapp.ma',
      password: EMP_PASS,
      role: 'employe',
    }),
  });
  assert.equal(empRes.status, 201);

  const loginEmp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'emp.phase2.missing@devnapp.ma', password: EMP_PASS }),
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

test('Phase 2: DELETE /api/quotes/:id deletes draft and blocks converted quotes with 409', async () => {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };

  assert.equal((await fetch(`${baseUrl}/api/quotes/QUO-MISSING`, { method: 'DELETE', headers })).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/quotes/QUO-001`, { method: 'DELETE', headers: empHeaders })).status, 403);

  const q1Res = await fetch(`${baseUrl}/api/quotes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ client_id: 'CLI-001', total_ttc: 1200 }),
  });
  assert.equal(q1Res.status, 201);
  const q1 = (await q1Res.json()).data;

  const delQ1 = await fetch(`${baseUrl}/api/quotes/${q1.id}`, { method: 'DELETE', headers });
  assert.equal(delQ1.status, 200);

  const q2Res = await fetch(`${baseUrl}/api/quotes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      client_id: 'CLI-001',
      total_ttc: 2400,
      items: [
        {
          id: 'QITEM-P2',
          invoice_id: '',
          designation: 'Prestation Devis Phase 2',
          quantite: 1,
          unite: 'forfait',
          prix_unitaire_ht: 2000,
          remise_ligne: 0,
          total_ligne_ht: 2000,
        },
      ],
    }),
  });
  assert.equal(q2Res.status, 201);
  const q2 = (await q2Res.json()).data;

  const convertRes = await fetch(`${baseUrl}/api/quotes/${q2.id}/accept`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  assert.equal(convertRes.status, 201);

  const delConverted = await fetch(`${baseUrl}/api/quotes/${q2.id}`, { method: 'DELETE', headers });
  assert.equal(delConverted.status, 409);
});

test('Phase 2: DELETE /api/payments/:id deletes payment and recalculates parent invoice', async () => {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };

  assert.equal((await fetch(`${baseUrl}/api/payments/PAY-MISSING`, { method: 'DELETE', headers })).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/payments/PAY-001`, { method: 'DELETE', headers: empHeaders })).status, 403);

  const invRes = await fetch(`${baseUrl}/api/invoices`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      type: 'vente',
      client_id: 'CLI-001',
      date_emission: '2026-06-01',
      date_echeance: '2026-06-30',
      taux_tva: 20,
      remise: 0,
      items: [
        {
          id: 'ITEM-P2-1',
          invoice_id: '',
          designation: 'Prestation Phase 2',
          quantite: 1,
          unite: 'forfait',
          prix_unitaire_ht: 1000,
          remise_ligne: 0,
          total_ligne_ht: 1000,
        },
      ],
    }),
  });
  assert.equal(invRes.status, 201);
  const inv = (await invRes.json()).data;
  assert.equal((await fetch(`${baseUrl}/api/invoices/${inv.id}/validate`, { method: 'POST', headers })).status, 200);

  const payRes = await fetch(`${baseUrl}/api/payments`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoice_id: inv.id,
      client_id: 'CLI-001',
      montant: 1200,
      mode: 'virement',
      reference: 'VIR-P2-DEL',
      banque: 'CIH',
    }),
  });
  assert.equal(payRes.status, 201);
  const payJson = await payRes.json();
  assert.equal(payJson.invoice.statut, 'payée');

  const delPay = await fetch(`${baseUrl}/api/payments/${payJson.data.id}`, { method: 'DELETE', headers });
  assert.equal(delPay.status, 200);
  const delPayJson = await delPay.json();
  assert.equal(delPayJson.invoice.montant_paye, 0);
  assert.equal(delPayJson.invoice.reste_a_payer, 1200);
  assert.equal(delPayJson.invoice.statut, 'validée');
});

test('Phase 2: Expenses DELETE & ExpenseCategories CRUD enforce guards', async () => {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };

  // Expense categories CRUD
  const listCats = await fetch(`${baseUrl}/api/expense-categories`, { headers });
  assert.equal(listCats.status, 200);
  assert.ok((await listCats.json()).data.length > 0);

  const createCat = await fetch(`${baseUrl}/api/expense-categories`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ nom: 'Cloud & Infra Phase2', type: 'variable' }),
  });
  assert.equal(createCat.status, 201);
  const cat = (await createCat.json()).data;

  // Duplicate name blocked
  const dupCat = await fetch(`${baseUrl}/api/expense-categories`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ nom: 'cloud & infra phase2', type: 'fixe' }),
  });
  assert.equal(dupCat.status, 409);

  const updCat = await fetch(`${baseUrl}/api/expense-categories/${cat.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ nom: 'Cloud & Infra Updated', type: 'fixe' }),
  });
  assert.equal(updCat.status, 200);
  assert.equal((await updCat.json()).data.type, 'fixe');

  // Create expense using category -> category cannot be deleted
  const expRes = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      date: '2026-06-15',
      categorie_id: cat.id,
      libelle: 'Serveur test',
      fournisseur: 'AWS',
      montant_ht: 500,
      tva: 100,
      mode_paiement: 'carte',
      recurrente: false,
      source: 'manuelle',
      statut: 'en attente',
    }),
  });
  assert.equal(expRes.status, 201);
  const exp = (await expRes.json()).data;

  const delCatInUse = await fetch(`${baseUrl}/api/expense-categories/${cat.id}`, { method: 'DELETE', headers });
  assert.equal(delCatInUse.status, 409);

  // Employee blocked from deleting expense
  assert.equal((await fetch(`${baseUrl}/api/expenses/${exp.id}`, { method: 'DELETE', headers: empHeaders })).status, 403);

  // Delete pending expense succeeds, then deleting unused category succeeds
  assert.equal((await fetch(`${baseUrl}/api/expenses/${exp.id}`, { method: 'DELETE', headers })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/expense-categories/${cat.id}`, { method: 'DELETE', headers })).status, 200);

  // Validated expense cannot be deleted
  const valExpRes = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      date: '2026-06-16',
      categorie_id: 'CAT-001',
      libelle: 'Charge validée',
      fournisseur: 'Test',
      montant_ht: 100,
      tva: 0,
      mode_paiement: 'espèces',
      recurrente: false,
      source: 'manuelle',
      statut: 'validée',
    }),
  });
  assert.equal(valExpRes.status, 201);
  const valExp = (await valExpRes.json()).data;
  assert.equal((await fetch(`${baseUrl}/api/expenses/${valExp.id}`, { method: 'DELETE', headers })).status, 409);
});

test('Phase 2: GET /api/employees/:id/history & PUT/DELETE /api/reminders/:id', async () => {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${employeToken}` };

  // Employee history
  assert.equal((await fetch(`${baseUrl}/api/employees/EMP-MISSING/history`, { headers })).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/employees/EMP-001/history`, { headers: empHeaders })).status, 403);

  const updEmp = await fetch(`${baseUrl}/api/employees/EMP-001`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ salaire_brut_base: 19500, motif: 'Augmentation Phase 2' }),
  });
  assert.equal(updEmp.status, 200);

  const histRes = await fetch(`${baseUrl}/api/employees/EMP-001/history`, { headers });
  assert.equal(histRes.status, 200);
  const histRows = (await histRes.json()).data as Array<{ type: string; nouvelle_valeur: string }>;
  assert.ok(histRows.some((h) => h.type === 'salaire' && h.nouvelle_valeur.includes('19500')));

  // Reminders PUT & DELETE
  const remCreate = await fetch(`${baseUrl}/api/reminders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ invoice_id: 'INV-003', type: 'email', message: 'Rappel Phase 2' }),
  });
  assert.equal(remCreate.status, 201);
  const rem = (await remCreate.json()).data;

  const badStatut = await fetch(`${baseUrl}/api/reminders/${rem.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ statut: 'invalide' }),
  });
  assert.equal(badStatut.status, 400);

  const updRem = await fetch(`${baseUrl}/api/reminders/${rem.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ statut: 'lu' }),
  });
  assert.equal(updRem.status, 200);
  assert.equal((await updRem.json()).data.statut, 'lu');

  const delRem = await fetch(`${baseUrl}/api/reminders/${rem.id}`, { method: 'DELETE', headers });
  assert.equal(delRem.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/reminders/${rem.id}`, { method: 'DELETE', headers })).status, 404);
});

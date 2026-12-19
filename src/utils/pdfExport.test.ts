/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFinancialReportData,
  buildMonthlyPayrollReportData,
  computePayslipLines,
  formatPdfAmount,
  getAvailableReportMonths,
} from './reportData';
import {
  initialClients,
  initialEmployees,
  initialExpenseCategories,
  initialExpenses,
  initialInvoices,
  initialPayments,
  initialPayrolls,
  initialDailyReports,
  initialSettings,
} from '../data/mockData';
import { Payroll } from '../types';

test('formatPdfAmount produces ASCII-spaced Moroccan dirham strings safe for PDF fonts', () => {
  assert.equal(formatPdfAmount(0), '0,00 DH');
  assert.equal(formatPdfAmount(12345.678), '12 345,68 DH');
  assert.equal(formatPdfAmount(-450.5), '-450,50 DH');
  assert.equal(formatPdfAmount(undefined), '0,00 DH');
  assert.equal(formatPdfAmount(1000).includes('\u00A0'), false);
});

test('getAvailableReportMonths includes default months and dynamic data months sorted descending', () => {
  const months = getAvailableReportMonths({
    payrolls: initialPayrolls,
    invoices: initialInvoices,
    payments: initialPayments,
    expenses: initialExpenses,
    dailyReports: initialDailyReports,
  });

  assert.ok(months.includes('2026-11'));
  assert.ok(months.includes('2026-10'));
  assert.ok(months.includes('2026-09'));
  assert.ok(months.includes('2026-01'));
  assert.ok(months.includes('2026-02'));
  assert.ok(months.includes('2026-06'));

  for (let i = 1; i < months.length; i++) {
    assert.ok(months[i - 1] >= months[i], `Expected descending order at index ${i}`);
  }
});

test('buildFinancialReportData aggregates invoices, credit notes, payments, and expenses correctly', () => {
  const report = buildFinancialReportData({
    month: '2026-10',
    invoices: [
      {
        id: 'INV-A',
        numero: 'FA-2026-100',
        type: 'vente',
        client_id: 'CLI-001',
        date_emission: '2026-10-05',
        date_echeance: '2026-11-05',
        total_ht: 10000,
        taux_tva: 20,
        montant_tva: 2000,
        total_ttc: 12000,
        remise: 0,
        statut: 'payée partiellement',
        montant_paye: 7000,
        reste_a_payer: 5000,
      },
      {
        id: 'INV-B',
        numero: 'FA-2026-101',
        type: 'vente',
        client_id: 'CLI-001',
        date_emission: '2026-10-10',
        date_echeance: '2026-11-10',
        total_ht: 5000,
        taux_tva: 20,
        montant_tva: 1000,
        total_ttc: 6000,
        remise: 0,
        statut: 'annulée',
        montant_paye: 0,
        reste_a_payer: 0,
      },
      {
        id: 'INV-C',
        numero: 'AV-2026-001',
        type: 'avoir',
        client_id: 'CLI-001',
        date_emission: '2026-10-12',
        date_echeance: '2026-10-12',
        total_ht: 1000,
        taux_tva: 20,
        montant_tva: 200,
        total_ttc: 1200,
        remise: 0,
        statut: 'validée',
        montant_paye: 0,
        reste_a_payer: 0,
      },
    ],
    payments: [
      {
        id: 'PAY-1',
        invoice_id: 'INV-A',
        client_id: 'CLI-001',
        date_paiement: '2026-10-08',
        montant: 7000,
        mode: 'virement',
        reference: 'VIR-101',
        banque: 'CIH',
        enregistre_par: 'Admin',
        statut: 'encaissé',
      },
      {
        id: 'PAY-2',
        invoice_id: 'INV-A',
        client_id: 'CLI-001',
        date_paiement: '2026-10-20',
        montant: 2000,
        mode: 'chèque',
        reference: 'CHQ-202',
        banque: 'Attijari',
        enregistre_par: 'Admin',
        statut: 'en attente',
      },
    ],
    expenses: [
      {
        id: 'EXP-1',
        date: '2026-10-15',
        categorie_id: initialExpenseCategories[0].id,
        libelle: 'Loyer Bureau',
        fournisseur: 'SCI Atlas',
        montant_ht: 3000,
        tva: 0,
        montant_ttc: 3000,
        mode_paiement: 'virement',
        recurrente: true,
        source: 'manuelle',
        statut: 'validée',
      },
      {
        id: 'EXP-2',
        date: '2026-10-18',
        categorie_id: initialExpenseCategories[0].id,
        libelle: 'Achat rejeté',
        fournisseur: 'Vendor',
        montant_ht: 500,
        tva: 100,
        montant_ttc: 600,
        mode_paiement: 'espèces',
        recurrente: false,
        source: 'manuelle',
        statut: 'rejetée',
      },
    ],
    expenseCategories: initialExpenseCategories,
    clients: initialClients,
  });

  // Cancelled invoice excluded, credit note deducted
  assert.equal(report.invoicedHT, 9000);
  assert.equal(report.invoicedTVA, 1800);
  assert.equal(report.invoicedTTC, 10800);
  assert.equal(report.creditNotesTTC, 1200);
  assert.equal(report.collectedPayments, 7000);
  assert.equal(report.pendingPayments, 2000);
  assert.equal(report.expensesTTC, 3000); // Rejected expense excluded
  assert.equal(report.netCashflow, 4000);
  assert.equal(report.monthOutstandingReceivables, 5000);
  assert.equal(report.globalOutstandingReceivables, 5000);
});

test('buildMonthlyPayrollReportData aggregates October 2026 payroll accurately', () => {
  const data = buildMonthlyPayrollReportData({
    month: '2026-10',
    payrolls: initialPayrolls,
    employees: initialEmployees,
  });

  assert.equal(data.headcount, 3);
  assert.equal(data.totalGross, 40500);
  assert.equal(data.totalPrimes, 1500);
  assert.equal(data.totalTravelAllowances, 520);
  assert.equal(data.totalNet, 33648.3);
  assert.equal(data.paidCount, 3);
  assert.equal(data.totalBaseSalary + data.totalPrimes + data.totalOvertime + data.totalTravelAllowances, data.totalGross);
});

test('computePayslipLines separates base salary from allowances and caps CNSS base dynamically', () => {
  const lowSalarySlip: Payroll = {
    id: 'PAY-LOW',
    employee_id: 'EMP-LOW',
    mois: '2026-10',
    salaire_brut: 5200,
    primes: 400,
    heures_sup: 300,
    indemnites_deplacement: 500,
    cnss_salarie: 232.96,
    amo: 117.52,
    ir: 120,
    autres_retenues: 50,
    avances: 200,
    net_a_payer: 4479.52,
    statut: 'validée',
  };

  const lines = computePayslipLines(lowSalarySlip, {
    ...initialSettings,
    cnss_ceiling: 6000,
    cnss_rate_employee: 4.5,
    amo_rate_employee: 2.26,
  });

  const baseLine = lines.find((l) => l.code === 'base_salary');
  const primesLine = lines.find((l) => l.code === 'primes');
  const overtimeLine = lines.find((l) => l.code === 'overtime');
  const travelLine = lines.find((l) => l.code === 'travel_allowances');
  const cnssLine = lines.find((l) => l.code === 'cnss');
  const advLine = lines.find((l) => l.code === 'advances');
  const otherLine = lines.find((l) => l.code === 'other_deductions');

  // 5200 - 400 - 300 - 500 = 4000 (no double counting!)
  assert.equal(baseLine?.earning, 4000);
  assert.equal(primesLine?.earning, 400);
  assert.equal(overtimeLine?.earning, 300);
  assert.equal(travelLine?.earning, 500);
  // CNSS base capped at min(5200, 6000) = 5200, using dynamic rate 4.5%
  assert.equal(cnssLine?.base, 5200);
  assert.equal(cnssLine?.rateLabel, '4.5%');
  assert.equal(advLine?.deduction, 200);
  assert.equal(otherLine?.deduction, 50);

  const earningsTotal = lines.reduce((sum, l) => sum + l.earning, 0);
  assert.equal(earningsTotal, 5200);
});

test('buildFinancialReportData and buildMonthlyPayrollReportData handle empty months gracefully', () => {
  const fin = buildFinancialReportData({
    month: '2026-11',
    invoices: initialInvoices,
    payments: initialPayments,
    expenses: initialExpenses,
    expenseCategories: initialExpenseCategories,
    clients: initialClients,
  });
  assert.equal(fin.invoices.length, 0);
  assert.equal(fin.payments.length, 0);
  assert.equal(fin.expenses.length, 0);
  assert.equal(fin.netCashflow, 0);
  assert.ok(fin.globalOutstandingReceivables >= 0);

  const pay = buildMonthlyPayrollReportData({
    month: '2026-11',
    payrolls: initialPayrolls,
    employees: initialEmployees,
  });
  assert.equal(pay.headcount, 0);
  assert.equal(pay.totalNet, 0);
  assert.equal(pay.rows.length, 0);
});

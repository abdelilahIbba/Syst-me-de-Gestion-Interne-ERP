/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AppSettings,
  Client,
  DailyReport,
  Employee,
  Expense,
  ExpenseCategory,
  Invoice,
  Payment,
  Payroll,
} from '../types';
import { round2 } from './calculations';

/**
 * Format an amount safely for PDF rendering using ASCII spaces only
 * (jsPDF standard fonts render non-breaking spaces inconsistently).
 */
export function formatPdfAmount(amount: number | undefined | null): string {
  if (amount === undefined || amount === null || isNaN(amount)) {
    return '0,00 DH';
  }
  const value = round2(amount);
  const sign = value < 0 ? '-' : '';
  const absFixed = Math.abs(value).toFixed(2);
  const [intPart, decPart] = absFixed.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${sign}${formattedInt},${decPart} DH`;
}

/**
 * Collect and sort all available reporting months (YYYY-MM) descending.
 * Always keeps default core months so the dropdown stays consistent.
 */
export function getAvailableReportMonths(params: {
  payrolls: Array<{ mois: string }>;
  invoices: Array<{ date_emission: string }>;
  payments: Array<{ date_paiement: string }>;
  expenses: Array<{ date: string }>;
  dailyReports: Array<{ date: string }>;
}): string[] {
  const monthSet = new Set<string>(['2026-11', '2026-10', '2026-09']);
  const addMonth = (value?: string) => {
    if (value && /^\d{4}-\d{2}/.test(value)) {
      monthSet.add(value.slice(0, 7));
    }
  };

  params.payrolls.forEach((p) => addMonth(p.mois));
  params.invoices.forEach((inv) => addMonth(inv.date_emission));
  params.payments.forEach((pay) => addMonth(pay.date_paiement));
  params.expenses.forEach((exp) => addMonth(exp.date));
  params.dailyReports.forEach((rep) => addMonth(rep.date));

  return Array.from(monthSet).sort((a, b) => b.localeCompare(a));
}

export interface FinancialInvoiceRow {
  id: string;
  numero: string;
  type: string;
  clientName: string;
  dateEmission: string;
  dateEcheance: string;
  statut: string;
  totalHT: number;
  montantTVA: number;
  totalTTC: number;
  montantPaye: number;
  resteAPayer: number;
}

export interface FinancialPaymentRow {
  id: string;
  date: string;
  reference: string;
  invoiceNumero: string;
  clientName: string;
  mode: string;
  statut: string;
  montant: number;
}

export interface FinancialExpenseRow {
  id: string;
  date: string;
  libelle: string;
  categoryName: string;
  fournisseur: string;
  source: string;
  statut: string;
  montantHT: number;
  tva: number;
  montantTTC: number;
}

export interface FinancialReportData {
  month: string;
  invoicedHT: number;
  invoicedTVA: number;
  invoicedTTC: number;
  creditNotesTTC: number;
  collectedPayments: number;
  pendingPayments: number;
  expensesHT: number;
  expensesTVA: number;
  expensesTTC: number;
  netCashflow: number;
  netMarginPercent: number;
  monthOutstandingReceivables: number;
  globalOutstandingReceivables: number;
  invoices: FinancialInvoiceRow[];
  payments: FinancialPaymentRow[];
  expenses: FinancialExpenseRow[];
}

export function buildFinancialReportData(params: {
  month: string;
  invoices: Invoice[];
  payments: Payment[];
  expenses: Expense[];
  expenseCategories: ExpenseCategory[];
  clients: Client[];
}): FinancialReportData {
  const { month, invoices, payments, expenses, expenseCategories, clients } = params;

  const clientMap = new Map<string, string>();
  clients.forEach((c) => clientMap.set(c.id, c.raison_sociale));

  const invoiceMap = new Map<string, Invoice>();
  invoices.forEach((inv) => invoiceMap.set(inv.id, inv));

  const categoryMap = new Map<string, string>();
  expenseCategories.forEach((cat) => categoryMap.set(cat.id, cat.nom));

  const monthInvoicesRaw = invoices
    .filter((inv) => inv.date_emission.startsWith(month))
    .sort((a, b) => a.date_emission.localeCompare(b.date_emission));

  const invoiceRows: FinancialInvoiceRow[] = monthInvoicesRaw.map((inv) => ({
    id: inv.id,
    numero: inv.numero,
    type: inv.type,
    clientName: clientMap.get(inv.client_id) || inv.client_id,
    dateEmission: inv.date_emission,
    dateEcheance: inv.date_echeance,
    statut: inv.statut,
    totalHT: round2(inv.total_ht),
    montantTVA: round2(inv.montant_tva),
    totalTTC: round2(inv.total_ttc),
    montantPaye: round2(inv.montant_paye),
    resteAPayer: round2(inv.reste_a_payer),
  }));

  const activeMonthInvoices = monthInvoicesRaw.filter((inv) => inv.statut !== 'annulée');
  const standardInvoices = activeMonthInvoices.filter((inv) => inv.type !== 'avoir');
  const creditNotes = activeMonthInvoices.filter((inv) => inv.type === 'avoir');

  const creditNotesTTC = round2(creditNotes.reduce((sum, inv) => sum + inv.total_ttc, 0));
  const invoicedHT = round2(
    standardInvoices.reduce((sum, inv) => sum + inv.total_ht, 0) -
      creditNotes.reduce((sum, inv) => sum + inv.total_ht, 0)
  );
  const invoicedTVA = round2(
    standardInvoices.reduce((sum, inv) => sum + inv.montant_tva, 0) -
      creditNotes.reduce((sum, inv) => sum + inv.montant_tva, 0)
  );
  const invoicedTTC = round2(
    standardInvoices.reduce((sum, inv) => sum + inv.total_ttc, 0) - creditNotesTTC
  );
  const monthOutstandingReceivables = round2(
    standardInvoices.reduce((sum, inv) => sum + Math.max(0, inv.reste_a_payer), 0)
  );
  const globalOutstandingReceivables = round2(
    invoices
      .filter((inv) => inv.statut !== 'annulée' && inv.type !== 'avoir')
      .reduce((sum, inv) => sum + Math.max(0, inv.reste_a_payer), 0)
  );

  const monthPaymentsRaw = payments
    .filter((p) => p.date_paiement.startsWith(month))
    .sort((a, b) => a.date_paiement.localeCompare(b.date_paiement));

  const paymentRows: FinancialPaymentRow[] = monthPaymentsRaw.map((p) => ({
    id: p.id,
    date: p.date_paiement,
    reference: p.reference || '-',
    invoiceNumero: invoiceMap.get(p.invoice_id)?.numero || p.invoice_id,
    clientName: clientMap.get(p.client_id) || p.client_id,
    mode: p.mode,
    statut: p.statut,
    montant: round2(p.montant),
  }));

  const collectedPayments = round2(
    monthPaymentsRaw
      .filter((p) => p.statut === 'encaissé')
      .reduce((sum, p) => sum + p.montant, 0)
  );
  const pendingPayments = round2(
    monthPaymentsRaw
      .filter((p) => p.statut === 'en attente')
      .reduce((sum, p) => sum + p.montant, 0)
  );

  const monthExpensesRaw = expenses
    .filter((e) => e.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date));

  const expenseRows: FinancialExpenseRow[] = monthExpensesRaw.map((e) => ({
    id: e.id,
    date: e.date,
    libelle: e.libelle,
    categoryName: categoryMap.get(e.categorie_id) || '-',
    fournisseur: e.fournisseur || '-',
    source: e.source,
    statut: e.statut,
    montantHT: round2(e.montant_ht),
    tva: round2(e.tva),
    montantTTC: round2(e.montant_ttc),
  }));

  const countedExpenses = monthExpensesRaw.filter((e) => e.statut !== 'rejetée');
  const expensesHT = round2(countedExpenses.reduce((sum, e) => sum + e.montant_ht, 0));
  const expensesTVA = round2(countedExpenses.reduce((sum, e) => sum + e.tva, 0));
  const expensesTTC = round2(countedExpenses.reduce((sum, e) => sum + e.montant_ttc, 0));

  const netCashflow = round2(collectedPayments - expensesTTC);
  const netMarginPercent =
    collectedPayments > 0 ? round2((netCashflow / collectedPayments) * 100) : 0;

  return {
    month,
    invoicedHT,
    invoicedTVA,
    invoicedTTC,
    creditNotesTTC,
    collectedPayments,
    pendingPayments,
    expensesHT,
    expensesTVA,
    expensesTTC,
    netCashflow,
    netMarginPercent,
    monthOutstandingReceivables,
    globalOutstandingReceivables,
    invoices: invoiceRows,
    payments: paymentRows,
    expenses: expenseRows,
  };
}

export interface PayslipLineItem {
  code:
    | 'base_salary'
    | 'primes'
    | 'overtime'
    | 'travel_allowances'
    | 'cnss'
    | 'amo'
    | 'ir'
    | 'advances'
    | 'other_deductions';
  base: number | null;
  rateLabel: string;
  earning: number;
  deduction: number;
}

/**
 * Compute accurate payslip line items without double-counting allowances,
 * and using dynamic CNSS/AMO settings from AppSettings.
 */
export function computePayslipLines(
  payroll: Payroll,
  settings?: Partial<AppSettings>
): PayslipLineItem[] {
  const cnssRate = settings?.cnss_rate_employee ?? 4.48;
  const cnssCeiling = settings?.cnss_ceiling ?? 6000;
  const amoRate = settings?.amo_rate_employee ?? 2.26;

  const gross = round2(payroll.salaire_brut);
  const primes = round2(payroll.primes || 0);
  const heuresSup = round2(payroll.heures_sup || 0);
  const indemnites = round2(payroll.indemnites_deplacement || 0);
  const baseSalary = round2(Math.max(0, gross - primes - heuresSup - indemnites));
  const cnssBase = round2(Math.min(gross, cnssCeiling));

  const lines: PayslipLineItem[] = [
    {
      code: 'base_salary',
      base: baseSalary,
      rateLabel: '-',
      earning: baseSalary,
      deduction: 0,
    },
  ];

  if (primes > 0) {
    lines.push({
      code: 'primes',
      base: null,
      rateLabel: '-',
      earning: primes,
      deduction: 0,
    });
  }

  if (heuresSup > 0) {
    lines.push({
      code: 'overtime',
      base: null,
      rateLabel: '-',
      earning: heuresSup,
      deduction: 0,
    });
  }

  if (indemnites > 0) {
    lines.push({
      code: 'travel_allowances',
      base: null,
      rateLabel: '-',
      earning: indemnites,
      deduction: 0,
    });
  }

  lines.push(
    {
      code: 'cnss',
      base: cnssBase,
      rateLabel: `${cnssRate}%`,
      earning: 0,
      deduction: round2(payroll.cnss_salarie),
    },
    {
      code: 'amo',
      base: gross,
      rateLabel: `${amoRate}%`,
      earning: 0,
      deduction: round2(payroll.amo),
    },
    {
      code: 'ir',
      base: null,
      rateLabel: 'Barème',
      earning: 0,
      deduction: round2(payroll.ir),
    }
  );

  if ((payroll.avances || 0) > 0) {
    lines.push({
      code: 'advances',
      base: null,
      rateLabel: '-',
      earning: 0,
      deduction: round2(payroll.avances),
    });
  }

  if ((payroll.autres_retenues || 0) > 0) {
    lines.push({
      code: 'other_deductions',
      base: null,
      rateLabel: '-',
      earning: 0,
      deduction: round2(payroll.autres_retenues),
    });
  }

  return lines;
}

export interface PayrollStatementRow {
  payroll: Payroll;
  employee?: Employee;
  matricule: string;
  fullName: string;
  poste: string;
  departement: string;
  cin: string;
  numeroCNSS: string;
  modePaiement: string;
  baseSalary: number;
  allowancesAndBonuses: number;
  totalDeductions: number;
}

export interface MonthlyPayrollReportData {
  month: string;
  headcount: number;
  totalBaseSalary: number;
  totalPrimes: number;
  totalOvertime: number;
  totalTravelAllowances: number;
  totalGross: number;
  totalCNSS: number;
  totalAMO: number;
  totalIR: number;
  totalAdvances: number;
  totalOtherDeductions: number;
  totalDeductions: number;
  totalNet: number;
  paidCount: number;
  validatedCount: number;
  draftCount: number;
  rows: PayrollStatementRow[];
}

export function buildMonthlyPayrollReportData(params: {
  month: string;
  payrolls: Payroll[];
  employees: Employee[];
}): MonthlyPayrollReportData {
  const { month, payrolls, employees } = params;
  const employeeMap = new Map<string, Employee>();
  employees.forEach((emp) => employeeMap.set(emp.id, emp));

  const monthPayrolls = payrolls.filter((p) => p.mois === month);

  const rows: PayrollStatementRow[] = monthPayrolls
    .map((payroll) => {
      const emp = employeeMap.get(payroll.employee_id);
      const primes = round2(payroll.primes || 0);
      const heuresSup = round2(payroll.heures_sup || 0);
      const indemnites = round2(payroll.indemnites_deplacement || 0);
      const baseSalary = round2(Math.max(0, payroll.salaire_brut - primes - heuresSup - indemnites));
      const totalDeductions = round2(
        payroll.cnss_salarie +
          payroll.amo +
          payroll.ir +
          (payroll.avances || 0) +
          (payroll.autres_retenues || 0)
      );

      return {
        payroll,
        employee: emp,
        matricule: emp?.matricule || payroll.employee_id,
        fullName: emp ? `${emp.prenom} ${emp.nom}` : payroll.employee_id,
        poste: emp?.poste || '-',
        departement: emp?.departement || '-',
        cin: emp?.cin || '-',
        numeroCNSS: emp?.numero_cnss || '-',
        modePaiement: emp?.mode_paiement || '-',
        baseSalary,
        allowancesAndBonuses: round2(primes + heuresSup + indemnites),
        totalDeductions,
      };
    })
    .sort((a, b) => a.matricule.localeCompare(b.matricule));

  const sum = (fn: (p: Payroll) => number) => round2(monthPayrolls.reduce((acc, p) => acc + fn(p), 0));

  const totalGross = sum((p) => p.salaire_brut);
  const totalPrimes = sum((p) => p.primes || 0);
  const totalOvertime = sum((p) => p.heures_sup || 0);
  const totalTravelAllowances = sum((p) => p.indemnites_deplacement || 0);
  const totalBaseSalary = round2(rows.reduce((acc, r) => acc + r.baseSalary, 0));
  const totalCNSS = sum((p) => p.cnss_salarie);
  const totalAMO = sum((p) => p.amo);
  const totalIR = sum((p) => p.ir);
  const totalAdvances = sum((p) => p.avances || 0);
  const totalOtherDeductions = sum((p) => p.autres_retenues || 0);
  const totalDeductions = round2(
    totalCNSS + totalAMO + totalIR + totalAdvances + totalOtherDeductions
  );
  const totalNet = sum((p) => p.net_a_payer);

  return {
    month,
    headcount: rows.length,
    totalBaseSalary,
    totalPrimes,
    totalOvertime,
    totalTravelAllowances,
    totalGross,
    totalCNSS,
    totalAMO,
    totalIR,
    totalAdvances,
    totalOtherDeductions,
    totalDeductions,
    totalNet,
    paidCount: monthPayrolls.filter((p) => p.statut === 'payée').length,
    validatedCount: monthPayrolls.filter((p) => p.statut === 'validée').length,
    draftCount: monthPayrolls.filter((p) => p.statut === 'brouillon').length,
    rows,
  };
}

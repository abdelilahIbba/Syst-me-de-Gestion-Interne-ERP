/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AppSettings,
  Client,
  Contract,
  DailyReport,
  Employee,
  Expense,
  Invoice,
  InvoiceItem,
  MaintenancePeriodicity,
  Payment,
  PaymentReminder,
  Quote,
  SiteVisit,
} from '../../src/types/index.ts';
import {
  calculateInvoiceTotals,
  checkContractExpiration,
  round2,
  sanitizeForSheet,
  validatePaymentAmount,
} from '../../src/utils/calculations.ts';
import type { ErpCounters } from '../store.ts';

function normalizeLineItems(items: unknown, invoiceId: string): InvoiceItem[] {
  if (!Array.isArray(items)) return [];
  return items.map((raw, idx) => {
    const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const quantite = Math.max(0, Number(row.quantite) || 0);
    const prixUnitaireHt = Number(row.prix_unitaire_ht) || 0;
    const remiseLigne = Math.max(0, Number(row.remise_ligne) || 0);
    const totalLigneHt = round2(Math.max(0, quantite * prixUnitaireHt - remiseLigne));
    return {
      id: typeof row.id === 'string' && row.id.trim() ? row.id.trim() : `ITEM-${idx + 1}`,
      invoice_id: invoiceId,
      designation: sanitizeForSheet(String(row.designation ?? '')),
      quantite,
      unite: typeof row.unite === 'string' && row.unite.trim() ? row.unite.trim() : 'unité',
      prix_unitaire_ht: prixUnitaireHt,
      remise_ligne: remiseLigne,
      total_ligne_ht: totalLigneHt,
    };
  });
}

/**
 * Recompute invoice totals strictly on the server — NEVER trust client-supplied totals.
 */
export function computeServerInvoiceFields(
  input: Record<string, unknown>,
  settings: Pick<AppSettings, 'default_vat_rate'>,
  id: string,
  existing?: Invoice
): {
  items: InvoiceItem[];
  remise: number;
  taux_tva: number;
  total_ht: number;
  montant_tva: number;
  total_ttc: number;
  montant_paye: number;
  reste_a_payer: number;
} {
  const rawItems = input.items !== undefined ? input.items : existing?.items || [];
  const items = normalizeLineItems(rawItems, id);
  const remise = Math.max(
    0,
    Number(input.remise !== undefined ? input.remise : existing?.remise ?? 0) || 0
  );
  const rawVat =
    input.taux_tva !== undefined
      ? Number(input.taux_tva)
      : existing?.taux_tva !== undefined
      ? Number(existing.taux_tva)
      : Number(settings.default_vat_rate);
  const tauxTva = Number.isFinite(rawVat) && rawVat >= 0 ? rawVat : 20;

  const totals = calculateInvoiceTotals(items, remise, tauxTva);
  const montantPaye = round2(Math.max(0, existing?.montant_paye || 0));
  const resteAPayer = round2(Math.max(0, totals.totalTtc - montantPaye));

  return {
    items,
    remise: totals.remise,
    taux_tva: totals.tauxTva,
    total_ht: totals.totalHt,
    montant_tva: totals.montantTva,
    total_ttc: totals.totalTtc,
    montant_paye: montantPaye,
    reste_a_payer: resteAPayer,
  };
}

/**
 * Recompute quote totals strictly on the server — NEVER trust client-supplied totals.
 */
export function computeServerQuoteFields(
  input: Record<string, unknown>,
  settings: Pick<AppSettings, 'default_vat_rate'>,
  id: string,
  existing?: Quote
): {
  items: InvoiceItem[];
  taux_tva: number;
  total_ht: number;
  montant_tva: number;
  total_ttc: number;
} {
  const rawItems = input.items !== undefined ? input.items : existing?.items || [];
  const items = normalizeLineItems(rawItems, id);
  const rawVat =
    input.taux_tva !== undefined
      ? Number(input.taux_tva)
      : existing?.taux_tva !== undefined
      ? Number(existing.taux_tva)
      : Number(settings.default_vat_rate);
  const tauxTva = Number.isFinite(rawVat) && rawVat >= 0 ? rawVat : 20;
  const totals = calculateInvoiceTotals(items, 0, tauxTva);

  return {
    items,
    taux_tva: totals.tauxTva,
    total_ht: totals.totalHt,
    montant_tva: totals.montantTva,
    total_ttc: totals.totalTtc,
  };
}

/**
 * Safe calendar date addition for YYYY-MM-DD with month-end clamping (e.g. Jan 31 + 1 month -> Feb 28/29).
 */
export function advanceBillingDate(dateStr: string, periodicity: MaintenancePeriodicity): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (!match) return dateStr;
  const year = Number(match[1]);
  const month = Number(match[2]); // 1..12
  const day = Number(match[3]);

  const monthsToAdd = periodicity === 'mensuelle' ? 1 : periodicity === 'trimestrielle' ? 3 : 12;
  const totalMonths = year * 12 + (month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1; // 1..12
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);

  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}-${String(
    clampedDay
  ).padStart(2, '0')}`;
}

export function addDaysUtc(dateStr: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  const base = match
    ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : Date.now();
  const next = new Date(base + days * 86400000);
  return next.toISOString().split('T')[0];
}

export function diffDaysUtc(laterDateStr: string, earlierDateStr: string): number {
  const parse = (s: string): number => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s.trim());
    if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? Date.now() : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  };
  return Math.floor((parse(laterDateStr) - parse(earlierDateStr)) / 86400000);
}

/**
 * Rule 1: Quote accepted -> creates draft Invoice with identical lines and VAT (idempotent).
 */
export function planQuoteAcceptanceToInvoice(params: {
  quote: Quote;
  existingInvoices: Invoice[];
  settings: Pick<AppSettings, 'default_vat_rate' | 'invoice_legal_notes'>;
  invoiceId: string;
  today?: string;
  idempotencyKey?: string;
}): {
  ok: true;
  replayed: boolean;
  quote: Quote;
  invoice: Invoice;
  idempotencyKey: string;
} | {
  ok: false;
  status: number;
  error: string;
} {
  const {
    quote,
    existingInvoices,
    settings,
    invoiceId,
    today = new Date().toISOString().split('T')[0],
  } = params;
  const idemKey = params.idempotencyKey?.trim() || `quote-accept:${quote.id}`;

  // Idempotent replay: if already converted to an existing invoice, return it cleanly
  if (quote.statut === 'converti' && quote.converted_invoice_id) {
    const existing = existingInvoices.find((i) => i.id === quote.converted_invoice_id);
    if (existing) {
      return { ok: true, replayed: true, quote, invoice: existing, idempotencyKey: idemKey };
    }
  }
  const byIdem = existingInvoices.find((i) => i.idempotency_key === idemKey);
  if (byIdem) {
    const updatedQuote: Quote = {
      ...quote,
      statut: 'converti',
      converted_invoice_id: byIdem.id,
    };
    return { ok: true, replayed: true, quote: updatedQuote, invoice: byIdem, idempotencyKey: idemKey };
  }

  if (quote.statut === 'refusé') {
    return { ok: false, status: 409, error: 'Un devis refusé ne peut pas être converti en facture.' };
  }
  if (!Array.isArray(quote.items) || quote.items.length === 0) {
    return { ok: false, status: 400, error: 'Le devis ne contient aucune ligne facturable.' };
  }

  const copiedItems = normalizeLineItems(quote.items, invoiceId);
  const vatRate = Number.isFinite(quote.taux_tva) ? quote.taux_tva : settings.default_vat_rate;
  const totals = calculateInvoiceTotals(copiedItems, 0, vatRate);

  const invoice: Invoice = {
    id: invoiceId,
    numero: 'BROUILLON',
    type: 'vente',
    client_id: quote.client_id,
    project_id: quote.project_id,
    date_emission: today,
    date_echeance: addDaysUtc(today, 30),
    total_ht: totals.totalHt,
    taux_tva: totals.tauxTva,
    montant_tva: totals.montantTva,
    total_ttc: totals.totalTtc,
    remise: 0,
    statut: 'brouillon',
    montant_paye: 0,
    reste_a_payer: totals.totalTtc,
    items: copiedItems,
    notes: `Facture brouillon issue du devis accepté ${quote.numero}.`,
    idempotency_key: idemKey,
    created_at: today,
  };

  const updatedQuote: Quote = {
    ...quote,
    statut: 'converti',
    converted_invoice_id: invoice.id,
  };

  return { ok: true, replayed: false, quote: updatedQuote, invoice, idempotencyKey: idemKey };
}

/**
 * Rule 2b: Credit note (AV-YYYY-NNNN) bounded to remaining creditable TTC amount of origin invoice.
 */
export function planCreditNote(params: {
  origin: Invoice;
  existingInvoices: Invoice[];
  counters: ErpCounters;
  requestedAmount: number;
  motif: string;
  creditNoteId: string;
  settings: Pick<AppSettings, 'default_vat_rate'>;
  today?: string;
  idempotencyKey?: string;
}): {
  ok: true;
  replayed: boolean;
  creditNote: Invoice;
  counters: ErpCounters;
  idempotencyKey?: string;
} | {
  ok: false;
  status: number;
  error: string;
} {
  const {
    origin,
    existingInvoices,
    counters,
    requestedAmount,
    motif,
    creditNoteId,
    settings,
    today = new Date().toISOString().split('T')[0],
    idempotencyKey,
  } = params;

  if (idempotencyKey) {
    const existing = existingInvoices.find((i) => i.idempotency_key === idempotencyKey);
    if (existing) {
      return { ok: true, replayed: true, creditNote: existing, counters, idempotencyKey };
    }
  }

  if (origin.type === 'avoir') {
    return { ok: false, status: 400, error: "Impossible d'émettre un avoir sur un avoir." };
  }
  if (!['validée', 'payée partiellement', 'payée'].includes(origin.statut)) {
    return {
      ok: false,
      status: 409,
      error: "Un avoir ne peut être émis que sur une facture validée ou payée.",
    };
  }

  const amount = round2(Number(requestedAmount));
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, status: 400, error: "Le montant de l'avoir doit être supérieur à zéro." };
  }

  const alreadyCredited = round2(
    existingInvoices
      .filter((i) => i.type === 'avoir' && i.facture_origine_id === origin.id && i.statut !== 'annulée')
      .reduce((sum, i) => sum + Math.abs(Number(i.total_ttc) || 0), 0)
  );
  const maxCreditable = round2(Math.max(0, origin.total_ttc - alreadyCredited));
  if (amount > maxCreditable + 0.01) {
    return {
      ok: false,
      status: 400,
      error: `Le montant de l'avoir dépasse le plafond créditable (${maxCreditable.toFixed(2)} DH).`,
    };
  }

  const vatRate = Number.isFinite(origin.taux_tva)
    ? Number(origin.taux_tva)
    : Number(settings.default_vat_rate) || 20;
  const amountHt = round2(amount / (1 + vatRate / 100));
  const tva = round2(amount - amountHt);

  const year = today.slice(0, 4);
  const nextCreditNoteNum = (counters.creditNote || 0) + 1;
  const nextCounters: ErpCounters = { ...counters, creditNote: nextCreditNoteNum };
  const numero = `AV-${year}-${String(nextCreditNoteNum).padStart(4, '0')}`;
  const cleanMotif = sanitizeForSheet(motif.trim() || 'Régularisation commerciale');

  const creditNote: Invoice = {
    id: creditNoteId,
    numero,
    type: 'avoir',
    client_id: origin.client_id,
    facture_origine_id: origin.id,
    project_id: origin.project_id,
    contract_id: origin.contract_id,
    date_emission: today,
    date_echeance: today,
    total_ht: -amountHt,
    taux_tva: vatRate,
    montant_tva: -tva,
    total_ttc: -amount,
    remise: 0,
    statut: 'validée',
    montant_paye: 0,
    reste_a_payer: 0,
    notes: `Avoir émis en régularisation de la facture ${origin.numero}. Motif : ${cleanMotif}`,
    items: [
      {
        id: `ITEM-AV-${creditNoteId}`,
        invoice_id: creditNoteId,
        designation: `Avoir sur facture ${origin.numero} : ${cleanMotif}`,
        quantite: 1,
        unite: 'forfait',
        prix_unitaire_ht: -amountHt,
        remise_ligne: 0,
        total_ligne_ht: -amountHt,
      },
    ],
    ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    created_at: today,
  };

  return { ok: true, replayed: false, creditNote, counters: nextCounters, idempotencyKey };
}

/**
 * Rule 3: Payment -> transactional invoice balance & status update (idempotent).
 */
export function planPaymentReconciliation(params: {
  invoice: Invoice;
  existingPayments: Payment[];
  paymentId: string;
  montant: number;
  mode: Payment['mode'];
  reference: string;
  banque: string;
  datePaiement: string;
  actorId: string;
  justificatifUrl?: string;
  idempotencyKey?: string;
  today?: string;
}): {
  ok: true;
  replayed: boolean;
  payment: Payment;
  invoice: Invoice;
  idempotencyKey?: string;
} | {
  ok: false;
  status: number;
  error: string;
} {
  const {
    invoice,
    existingPayments,
    paymentId,
    montant,
    mode,
    reference,
    banque,
    datePaiement,
    actorId,
    justificatifUrl,
    idempotencyKey,
    today = new Date().toISOString().split('T')[0],
  } = params;

  if (idempotencyKey) {
    const existing = existingPayments.find((p) => p.idempotency_key === idempotencyKey);
    if (existing) {
      return { ok: true, replayed: true, payment: existing, invoice, idempotencyKey };
    }
  }

  if (invoice.type === 'avoir') {
    return { ok: false, status: 400, error: "Un paiement ne peut pas être enregistré sur un avoir." };
  }
  if (!['validée', 'payée partiellement'].includes(invoice.statut)) {
    return {
      ok: false,
      status: 409,
      error: `Impossible d'encaisser un paiement sur une facture au statut "${invoice.statut}".`,
    };
  }

  const amountCheck = validatePaymentAmount(montant, invoice.reste_a_payer);
  if (!amountCheck.valid) {
    return { ok: false, status: 400, error: amountCheck.error || 'Montant de paiement invalide.' };
  }

  const cleanAmount = round2(Number(montant));
  const newMontantPaye = round2(Math.max(0, (Number(invoice.montant_paye) || 0) + cleanAmount));
  const newReste = round2(Math.max(0, (Number(invoice.total_ttc) || 0) - newMontantPaye));
  const newStatut: Invoice['statut'] = newReste <= 0.01 ? 'payée' : 'payée partiellement';

  const payment: Payment = {
    id: paymentId,
    invoice_id: invoice.id,
    client_id: invoice.client_id,
    date_paiement: datePaiement || today,
    montant: cleanAmount,
    mode,
    reference: sanitizeForSheet(reference || ''),
    banque: sanitizeForSheet(banque || ''),
    ...(justificatifUrl ? { justificatif_url: justificatifUrl } : {}),
    enregistre_par: actorId,
    statut: 'encaissé',
    ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    created_at: today,
  };

  const updatedInvoice: Invoice = {
    ...invoice,
    montant_paye: newMontantPaye,
    reste_a_payer: newReste,
    statut: newStatut,
  };

  return { ok: true, replayed: false, payment, invoice: updatedInvoice, idempotencyKey };
}

/**
 * Rule 4: Maintenance contracts -> recurring billing job (idempotent per contract + period).
 */
export function planRecurringBillingBatch(params: {
  contracts: Contract[];
  existingInvoices: Invoice[];
  clients: Client[];
  settings: Pick<AppSettings, 'default_vat_rate'>;
  today?: string;
  usedIdempotencyKeys?: Set<string>;
  idFactory?: (index: number) => string;
}): {
  newInvoices: Invoice[];
  updatedContracts: Contract[];
  skippedContracts: Array<{ contractId: string; reason: string }>;
  idempotencyKeys: Array<{ key: string; scope: string; response: Record<string, unknown> }>;
} {
  const {
    contracts,
    existingInvoices,
    clients,
    settings,
    today = new Date().toISOString().split('T')[0],
    usedIdempotencyKeys = new Set<string>(),
    idFactory = (idx) => `INV-REC-${today.replace(/-/g, '')}-${Date.now().toString().slice(-5)}-${idx}`,
  } = params;

  const existingKeys = new Set<string>(usedIdempotencyKeys);
  for (const inv of existingInvoices) {
    if (inv.idempotency_key) existingKeys.add(inv.idempotency_key);
  }

  const newInvoices: Invoice[] = [];
  const updatedContracts: Contract[] = [];
  const skippedContracts: Array<{ contractId: string; reason: string }> = [];
  const idempotencyKeys: Array<{ key: string; scope: string; response: Record<string, unknown> }> = [];

  for (const c of contracts) {
    if (c.statut !== 'actif') continue;
    if (!c.prochaine_facturation || c.prochaine_facturation > today) continue;

    if (!c.renouvellement_auto && c.date_fin && c.prochaine_facturation > c.date_fin) {
      skippedContracts.push({ contractId: c.id, reason: 'Contrat expiré sans renouvellement automatique.' });
      continue;
    }

    const periodDate = c.prochaine_facturation.slice(0, 10);
    const idemKey = `contract-bill:${c.id}:${periodDate}`;
    if (existingKeys.has(idemKey)) {
      skippedContracts.push({ contractId: c.id, reason: `Période ${periodDate} déjà facturée.` });
      continue;
    }

    const invId = idFactory(newInvoices.length);
    const client = clients.find((cl) => cl.id === c.client_id);
    const items: InvoiceItem[] = [
      {
        id: `ITEM-${invId}`,
        invoice_id: invId,
        designation: `Maintenance périodique (${c.type}) - ${c.numero_contrat} (${periodDate})`,
        quantite: 1,
        unite: c.periodicite === 'mensuelle' ? 'mois' : c.periodicite === 'trimestrielle' ? 'trimestre' : 'an',
        prix_unitaire_ht: Number(c.montant_ht) || 0,
        remise_ligne: 0,
        total_ligne_ht: round2(Math.max(0, Number(c.montant_ht) || 0)),
      },
    ];
    const totals = calculateInvoiceTotals(items, 0, settings.default_vat_rate);

    const invoice: Invoice = {
      id: invId,
      numero: `BROUILLON-CTR-${c.numero_contrat}`,
      type: 'maintenance',
      client_id: c.client_id,
      contract_id: c.id,
      project_id: c.project_id || undefined,
      date_emission: today,
      date_echeance: addDaysUtc(today, 30),
      total_ht: totals.totalHt,
      taux_tva: totals.tauxTva,
      montant_tva: totals.montantTva,
      total_ttc: totals.totalTtc,
      remise: 0,
      statut: 'brouillon',
      montant_paye: 0,
      reste_a_payer: totals.totalTtc,
      items,
      notes: `Facturation automatique générée pour le contrat ${c.numero_contrat} — période ${periodDate} (${client?.raison_sociale || ''})`,
      idempotency_key: idemKey,
      created_at: today,
    };

    const nextBillingDate = advanceBillingDate(periodDate, c.periodicite);
    const updatedContract: Contract = {
      ...c,
      prochaine_facturation: nextBillingDate,
    };

    existingKeys.add(idemKey);
    newInvoices.push(invoice);
    updatedContracts.push(updatedContract);
    idempotencyKeys.push({
      key: idemKey,
      scope: 'contract_recurring_billing',
      response: { invoice_id: invId, contract_id: c.id, period: periodDate, next_billing: nextBillingDate },
    });
  }

  return { newInvoices, updatedContracts, skippedContracts, idempotencyKeys };
}

/**
 * Rule 5: Overdue invoices -> computed reminder list with exact overdue days.
 */
export interface OverdueReminderEntry {
  invoice_id: string;
  numero: string;
  client_id: string;
  client_name: string;
  client_email: string;
  client_phone: string;
  contact_nom: string;
  date_emission: string;
  date_echeance: string;
  total_ttc: number;
  reste_a_payer: number;
  days_overdue: number;
  eligible_for_reminder: boolean;
  reminders_sent_count: number;
  last_reminder_date: string | null;
}

export function computeOverdueReminders(params: {
  invoices: Invoice[];
  clients: Client[];
  reminders: PaymentReminder[];
  settings: Pick<AppSettings, 'reminder_delay_days'>;
  today?: string;
}): OverdueReminderEntry[] {
  const {
    invoices,
    clients,
    reminders,
    settings,
    today = new Date().toISOString().split('T')[0],
  } = params;

  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const delayDays = Math.max(0, Number(settings.reminder_delay_days) || 0);

  return invoices
    .filter(
      (inv) =>
        inv.type !== 'avoir' &&
        ['validée', 'payée partiellement'].includes(inv.statut) &&
        round2(Number(inv.reste_a_payer) || 0) > 0 &&
        Boolean(inv.date_echeance) &&
        inv.date_echeance < today
    )
    .map((inv) => {
      const client = clientMap.get(inv.client_id);
      const invReminders = reminders
        .filter((r) => r.invoice_id === inv.id)
        .sort((a, b) => (b.date_envoi || '').localeCompare(a.date_envoi || ''));
      const daysOverdue = Math.max(1, diffDaysUtc(today, inv.date_echeance));
      return {
        invoice_id: inv.id,
        numero: inv.numero,
        client_id: inv.client_id,
        client_name: client?.raison_sociale || 'Client',
        client_email: client?.email || '',
        client_phone: client?.telephone || '',
        contact_nom: client?.contact_nom || client?.raison_sociale || '',
        date_emission: inv.date_emission,
        date_echeance: inv.date_echeance,
        total_ttc: round2(Number(inv.total_ttc) || 0),
        reste_a_payer: round2(Number(inv.reste_a_payer) || 0),
        days_overdue: daysOverdue,
        eligible_for_reminder: daysOverdue >= delayDays,
        reminders_sent_count: invReminders.length,
        last_reminder_date: invReminders[0]?.date_envoi || null,
      };
    })
    .sort((a, b) => b.days_overdue - a.days_overdue);
}

/**
 * Rule 6: Create project-linked expenses when validating a site visit or daily report with receipts (idempotent).
 */
export function buildExpensesFromSiteVisitValidation(params: {
  visit: SiteVisit;
  existingExpenses: Expense[];
  usedIdempotencyKeys: Set<string>;
  actorName: string;
}): {
  updatedVisit: SiteVisit;
  newExpenses: Expense[];
  idempotencyEntries: Array<{ key: string; scope: string; response: Record<string, unknown> }>;
} {
  const { visit, existingExpenses, usedIdempotencyKeys, actorName } = params;
  const newExpenses: Expense[] = [];
  const idempotencyEntries: Array<{ key: string; scope: string; response: Record<string, unknown> }> = [];
  const existingByVisitExpId = new Map<string, Expense>();
  for (const e of existingExpenses) {
    if (e.visit_expense_id) existingByVisitExpId.set(e.visit_expense_id, e);
  }

  const updatedExpenses = (visit.expenses || []).map((exp) => {
    const idemKey = `visit-validate:${visit.id}:${exp.id}`;
    const existingExp = existingByVisitExpId.get(exp.id);
    if (exp.statut === 'validé' || usedIdempotencyKeys.has(idemKey) || existingExp) {
      return existingExp
        ? { ...exp, statut: 'validé' as const, expense_id: exp.expense_id || existingExp.id }
        : exp;
    }
    const expId = `EXP-VIS-${visit.id}-${exp.id}`;
    const autoExp: Expense = {
      id: expId,
      date: visit.date,
      categorie_id: 'CAT-008',
      libelle: sanitizeForSheet(`Frais déplacement (${exp.type}) - ${visit.motif}`),
      fournisseur: 'Indemnités collaborateur',
      montant_ht: round2(Number(exp.montant) || 0),
      tva: 0,
      montant_ttc: round2(Number(exp.montant) || 0),
      mode_paiement: 'espèces',
      recurrente: false,
      source: 'déplacement',
      visit_expense_id: exp.id,
      ...(visit.project_id ? { project_id: visit.project_id } : {}),
      ...(visit.report_id ? { daily_report_id: visit.report_id } : {}),
      ...(exp.justificatif_url ? { justificatif_url: exp.justificatif_url } : {}),
      statut: 'validée',
      valide_par: actorName,
      created_at: new Date().toISOString().split('T')[0],
    };
    newExpenses.push(autoExp);
    idempotencyEntries.push({
      key: idemKey,
      scope: 'site_visit_validate',
      response: { visit_id: visit.id, visit_expense_id: exp.id, expense_id: expId },
    });
    return { ...exp, statut: 'validé' as const, expense_id: expId };
  });

  return {
    updatedVisit: { ...visit, expenses: updatedExpenses },
    newExpenses,
    idempotencyEntries,
  };
}

export function buildExpensesFromDailyReportValidation(params: {
  report: DailyReport;
  linkedVisits: SiteVisit[];
  existingExpenses: Expense[];
  usedIdempotencyKeys: Set<string>;
  actorName: string;
}): {
  updatedReport: DailyReport;
  updatedVisits: SiteVisit[];
  newExpenses: Expense[];
  idempotencyEntries: Array<{ key: string; scope: string; response: Record<string, unknown> }>;
} {
  const { report, linkedVisits, existingExpenses, usedIdempotencyKeys, actorName } = params;
  const newExpenses: Expense[] = [];
  const idempotencyEntries: Array<{ key: string; scope: string; response: Record<string, unknown> }> = [];
  const defaultProjectId = report.tasks?.find((t) => Boolean(t.project_id))?.project_id;

  // 1. Report-level receipts
  const updatedReceipts = (report.receipts || []).map((rcpt, idx) => {
    const rId = rcpt.id || `RCPT-${idx + 1}`;
    const amount = round2(Number(rcpt.montant) || 0);
    if (amount <= 0) return rcpt;
    const idemKey = `report-validate:${report.id}:${rId}`;
    const existing = existingExpenses.find((e) => e.id === rcpt.expense_id || e.id === `EXP-RPT-${report.id}-${rId}`);
    if (usedIdempotencyKeys.has(idemKey) || existing) {
      return existing ? { ...rcpt, expense_id: existing.id } : rcpt;
    }
    const expId = `EXP-RPT-${report.id}-${rId}`;
    const projectId = rcpt.project_id || defaultProjectId;
    const autoExp: Expense = {
      id: expId,
      date: report.date,
      categorie_id: 'CAT-008',
      libelle: sanitizeForSheet(
        `Justificatif rapport (${rcpt.type})${rcpt.description ? ` - ${rcpt.description}` : ''}`
      ),
      fournisseur: 'Note de frais collaborateur',
      montant_ht: amount,
      tva: 0,
      montant_ttc: amount,
      mode_paiement: 'espèces',
      recurrente: false,
      source: 'déplacement',
      daily_report_id: report.id,
      ...(projectId ? { project_id: projectId } : {}),
      ...(rcpt.justificatif_url ? { justificatif_url: rcpt.justificatif_url } : {}),
      statut: 'validée',
      valide_par: actorName,
      created_at: new Date().toISOString().split('T')[0],
    };
    newExpenses.push(autoExp);
    idempotencyEntries.push({
      key: idemKey,
      scope: 'daily_report_validate',
      response: { report_id: report.id, receipt_id: rId, expense_id: expId },
    });
    return { ...rcpt, id: rId, expense_id: expId };
  });

  // 2. Linked site visits with receipts/expenses attached to this report
  const updatedVisits: SiteVisit[] = [];
  for (const visit of linkedVisits) {
    if (!visit.expenses || visit.expenses.length === 0) continue;
    const res = buildExpensesFromSiteVisitValidation({
      visit,
      existingExpenses: [...existingExpenses, ...newExpenses],
      usedIdempotencyKeys,
      actorName,
    });
    if (res.newExpenses.length > 0) {
      newExpenses.push(...res.newExpenses);
      idempotencyEntries.push(...res.idempotencyEntries);
      updatedVisits.push(res.updatedVisit);
    }
  }

  return {
    updatedReport: report.receipts ? { ...report, receipts: updatedReceipts } : report,
    updatedVisits,
    newExpenses,
    idempotencyEntries,
  };
}

/**
 * Dashboard KPIs computed strictly on the server from live DB rows with RBAC redaction.
 */
export function computeDashboardKpis(params: {
  invoices: Invoice[];
  payments: Payment[];
  expenses: Expense[];
  employees: Employee[];
  contracts: Contract[];
  dailyReports: DailyReport[];
  siteVisits: SiteVisit[];
  clients: Client[];
  settings: Pick<AppSettings, 'reminder_delay_days'>;
  period?: 'mois' | 'trimestre' | 'annee';
  today?: string;
  permissions: {
    canViewFinance: boolean;
    canViewProfit: boolean;
    canViewPayroll: boolean;
  };
}) {
  const {
    invoices,
    payments,
    expenses,
    employees,
    contracts,
    dailyReports,
    siteVisits,
    clients,
    period = 'mois',
    today = new Date().toISOString().split('T')[0],
    permissions,
  } = params;

  const startDate = (() => {
    if (period === 'annee') return `${today.slice(0, 4)}-01-01`;
    if (period === 'trimestre') return addDaysUtc(today, -90);
    return addDaysUtc(today, -30);
  })();

  const totalRevenusEncaissesAll = round2(
    payments.filter((p) => p.statut === 'encaissé').reduce((s, p) => s + (Number(p.montant) || 0), 0)
  );
  const totalRevenusEncaissesPeriod = round2(
    payments
      .filter((p) => p.statut === 'encaissé' && (!p.date_paiement || p.date_paiement >= startDate))
      .reduce((s, p) => s + (Number(p.montant) || 0), 0)
  );
  const caFacture = round2(
    invoices
      .filter((i) => ['validée', 'payée', 'payée partiellement'].includes(i.statut) && i.type !== 'avoir')
      .reduce((s, i) => s + (Number(i.total_ttc) || 0), 0)
  );
  const chargesTotales = round2(
    expenses
      .filter((e) => e.statut === 'validée')
      .reduce((s, e) => s + (Number(e.montant_ttc) || 0), 0)
  );
  const beneficeNet = round2(totalRevenusEncaissesAll - chargesTotales);
  const totalImpayes = round2(
    invoices
      .filter((i) => ['validée', 'payée partiellement'].includes(i.statut) && i.type !== 'avoir')
      .reduce((s, i) => s + (Number(i.reste_a_payer) || 0), 0)
  );
  const overdueEntries = computeOverdueReminders({
    invoices,
    clients,
    reminders: [],
    settings: params.settings,
    today,
  });
  const montantRetard = round2(overdueEntries.reduce((s, i) => s + i.reste_a_payer, 0));

  const expiringContracts = contracts.filter((c) => {
    const check = checkContractExpiration(c.date_fin);
    return ['urgent', 'warning', 'notice', 'expired'].includes(check.alertLevel);
  });

  const activeEmps = employees.filter((e) => e.statut === 'actif');
  const masseSalariale = round2(
    activeEmps.reduce((s, e) => s + (Number(e.salaire_brut_base) || 0), 0)
  );
  const ratioMasseSalariale =
    totalRevenusEncaissesAll > 0 ? Math.round((masseSalariale / totalRevenusEncaissesAll) * 100) : 0;

  const fraisEnAttente = round2(
    siteVisits.reduce((acc, v) => {
      const p = (v.expenses || [])
        .filter((e) => e.statut === 'en attente')
        .reduce((s, e) => s + (Number(e.montant) || 0), 0);
      return acc + p;
    }, 0)
  );

  const reportsToday = dailyReports.filter((r) => r.date === today).length;
  const missingReportsCount = Math.max(0, activeEmps.length - reportsToday);

  const clientsRevenueMap = new Map<string, number>();
  if (permissions.canViewFinance) {
    payments.forEach((p) => {
      if (p.statut === 'encaissé') {
        clientsRevenueMap.set(
          p.client_id,
          round2((clientsRevenueMap.get(p.client_id) || 0) + (Number(p.montant) || 0))
        );
      }
    });
  }
  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const topClients = Array.from(clientsRevenueMap.entries())
    .map(([client_id, amount]) => ({
      client_id,
      raison_sociale: clientMap.get(client_id)?.raison_sociale || 'Client',
      ville: clientMap.get(client_id)?.ville || 'Maroc',
      amount,
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);

  return {
    period,
    asOf: today,
    total_revenus_encaisses: permissions.canViewFinance ? totalRevenusEncaissesAll : 0,
    total_revenus_periode: permissions.canViewFinance ? totalRevenusEncaissesPeriod : 0,
    ca_facture: permissions.canViewFinance ? caFacture : 0,
    charges_totales: permissions.canViewFinance ? chargesTotales : 0,
    benefice_net: permissions.canViewProfit ? beneficeNet : 0,
    total_impayes: permissions.canViewFinance ? totalImpayes : 0,
    factures_en_retard_count: overdueEntries.length,
    montant_retard: permissions.canViewFinance ? montantRetard : 0,
    contrats_a_renouveler_count: expiringContracts.length,
    active_employees_count: activeEmps.length,
    masse_salariale: permissions.canViewPayroll ? masseSalariale : 0,
    ratio_masse_salariale: permissions.canViewPayroll && permissions.canViewFinance ? ratioMasseSalariale : 0,
    frais_en_attente: fraisEnAttente,
    reports_today_count: reportsToday,
    missing_reports_count: missingReportsCount,
    top_clients: topClients,
  };
}

/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { and, desc, eq, gte, ilike, lte, or } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import * as schema from '../../src/db/schema.ts';
import type {
  AppSettings,
  AuditLogEntry,
  Contract,
  DailyReport,
  EmployeeHistory,
  Expense,
  ExpenseCategory,
  Invoice,
  Payment,
  PaymentReminder,
  PlanningItem,
  Quote,
  SiteVisit,
} from '../../src/types/index.ts';
import type { ErpCounters } from '../store.ts';

function toAuditRow(entry: AuditLogEntry) {
  return {
    id: entry.id,
    horodatage: entry.horodatage,
    userId: entry.user_id || '',
    action: entry.action,
    tableName: entry.table,
    enregistrementId: entry.enregistrement_id || '',
    payload: entry as unknown as Record<string, unknown>,
    createdAt: new Date(),
  };
}

function toInvoiceRow(inv: Invoice) {
  return {
    id: inv.id,
    numero: inv.numero,
    clientId: inv.client_id,
    type: inv.type || 'vente',
    dateEmission: inv.date_emission || '',
    totalTtc: Number(inv.total_ttc) || 0,
    resteAPayer: Number(inv.reste_a_payer) || 0,
    statut: inv.statut || 'brouillon',
    payload: inv as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toQuoteRow(q: Quote) {
  return {
    id: q.id,
    numero: q.numero,
    clientId: q.client_id,
    dateEmission: q.date_emission || '',
    totalTtc: Number(q.total_ttc) || 0,
    statut: q.statut || 'brouillon',
    payload: q as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toContractRow(c: Contract) {
  return {
    id: c.id,
    numeroContrat: c.numero_contrat,
    clientId: c.client_id,
    projectId: c.project_id || '',
    statut: c.statut || 'actif',
    montantHt: Number(c.montant_ht) || 0,
    payload: c as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toPaymentRow(p: Payment) {
  return {
    id: p.id,
    invoiceId: p.invoice_id,
    clientId: p.client_id,
    datePaiement: p.date_paiement || '',
    montant: Number(p.montant) || 0,
    statut: p.statut || 'encaissé',
    payload: p as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toExpenseRow(e: Expense) {
  return {
    id: e.id,
    date: e.date || '',
    categorieId: e.categorie_id || '',
    libelle: e.libelle || '',
    montantTtc: Number(e.montant_ttc) || 0,
    statut: e.statut || 'en attente',
    payload: e as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toReminderRow(r: PaymentReminder) {
  return {
    id: r.id,
    invoiceId: r.invoice_id,
    clientId: r.client_id,
    dateEnvoi: r.date_envoi,
    type: r.type,
    statut: r.statut || 'envoyé',
    payload: r as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

export interface IdempotencyRecordInput {
  key: string;
  scope: string;
  response: Record<string, unknown>;
}

export async function getIdempotencyKeyInDb(
  key: string
): Promise<{ key: string; scope: string; response: Record<string, unknown> } | null> {
  const rows = await db
    .select()
    .from(schema.idempotencyKeys)
    .where(eq(schema.idempotencyKeys.key, key))
    .limit(1);
  if (!rows[0]) return null;
  return {
    key: rows[0].key,
    scope: rows[0].scope,
    response: (rows[0].responseJson || {}) as Record<string, unknown>,
  };
}

export async function upsertInvoiceWithAuditInDb(params: {
  invoice: Invoice;
  auditEntries: AuditLogEntry[];
  counters?: ErpCounters;
  idempotency?: IdempotencyRecordInput;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const invRow = toInvoiceRow(params.invoice);
    await tx.insert(schema.invoices).values(invRow).onConflictDoUpdate({
      target: schema.invoices.id,
      set: invRow,
    });
    if (params.counters) {
      await tx
        .insert(schema.counters)
        .values({
          id: 1,
          invoice: params.counters.invoice,
          quote: params.counters.quote,
          creditNote: params.counters.creditNote,
          contract: params.counters.contract,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.counters.id,
          set: {
            invoice: params.counters.invoice,
            quote: params.counters.quote,
            creditNote: params.counters.creditNote,
            contract: params.counters.contract,
            updatedAt: new Date(),
          },
        });
    }
    for (const a of params.auditEntries) {
      await tx.insert(schema.auditLogs).values(toAuditRow(a));
    }
    if (params.idempotency) {
      await tx
        .insert(schema.idempotencyKeys)
        .values({
          key: params.idempotency.key,
          scope: params.idempotency.scope,
          responseJson: params.idempotency.response,
          createdAt: new Date(),
        })
        .onConflictDoNothing({ target: schema.idempotencyKeys.key });
    }
  });
}

export async function deleteInvoiceWithAuditInDb(id: string, auditEntry: AuditLogEntry): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.invoices).where(eq(schema.invoices.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function upsertContractWithAuditInDb(params: {
  contract: Contract;
  auditEntry: AuditLogEntry;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const cRow = toContractRow(params.contract);
    await tx.insert(schema.contracts).values(cRow).onConflictDoUpdate({
      target: schema.contracts.id,
      set: cRow,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(params.auditEntry));
  });
}

export async function upsertQuoteWithAuditInDb(params: {
  quote: Quote;
  auditEntries: AuditLogEntry[];
  counters?: ErpCounters;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const qRow = toQuoteRow(params.quote);
    await tx.insert(schema.quotes).values(qRow).onConflictDoUpdate({
      target: schema.quotes.id,
      set: qRow,
    });
    if (params.counters) {
      await tx
        .insert(schema.counters)
        .values({
          id: 1,
          invoice: params.counters.invoice,
          quote: params.counters.quote,
          creditNote: params.counters.creditNote,
          contract: params.counters.contract,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.counters.id,
          set: {
            invoice: params.counters.invoice,
            quote: params.counters.quote,
            creditNote: params.counters.creditNote,
            contract: params.counters.contract,
            updatedAt: new Date(),
          },
        });
    }
    for (const a of params.auditEntries) {
      await tx.insert(schema.auditLogs).values(toAuditRow(a));
    }
  });
}

export async function convertQuoteToInvoiceTransactionInDb(params: {
  quote: Quote;
  invoice: Invoice;
  auditEntries: AuditLogEntry[];
  idempotency?: IdempotencyRecordInput;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const invRow = toInvoiceRow(params.invoice);
    const qRow = toQuoteRow(params.quote);
    await tx.insert(schema.invoices).values(invRow).onConflictDoUpdate({
      target: schema.invoices.id,
      set: invRow,
    });
    await tx.insert(schema.quotes).values(qRow).onConflictDoUpdate({
      target: schema.quotes.id,
      set: qRow,
    });
    for (const a of params.auditEntries) {
      await tx.insert(schema.auditLogs).values(toAuditRow(a));
    }
    if (params.idempotency) {
      await tx
        .insert(schema.idempotencyKeys)
        .values({
          key: params.idempotency.key,
          scope: params.idempotency.scope,
          responseJson: params.idempotency.response,
          createdAt: new Date(),
        })
        .onConflictDoNothing({ target: schema.idempotencyKeys.key });
    }
  });
}

export async function recordPaymentTransactionInDb(params: {
  payment: Payment;
  invoice: Invoice;
  auditEntry: AuditLogEntry;
  idempotency?: IdempotencyRecordInput;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const payRow = toPaymentRow(params.payment);
    const invRow = toInvoiceRow(params.invoice);
    await tx.insert(schema.payments).values(payRow).onConflictDoUpdate({
      target: schema.payments.id,
      set: payRow,
    });
    await tx.update(schema.invoices).set(invRow).where(eq(schema.invoices.id, params.invoice.id));
    await tx.insert(schema.auditLogs).values(toAuditRow(params.auditEntry));
    if (params.idempotency) {
      await tx
        .insert(schema.idempotencyKeys)
        .values({
          key: params.idempotency.key,
          scope: params.idempotency.scope,
          responseJson: params.idempotency.response,
          createdAt: new Date(),
        })
        .onConflictDoNothing({ target: schema.idempotencyKeys.key });
    }
  });
}

export async function runRecurringBillingTransactionInDb(params: {
  invoices: Invoice[];
  contracts: Contract[];
  auditEntries: AuditLogEntry[];
  idempotencyEntries: IdempotencyRecordInput[];
}): Promise<void> {
  await db.transaction(async (tx) => {
    for (const inv of params.invoices) {
      const row = toInvoiceRow(inv);
      await tx.insert(schema.invoices).values(row).onConflictDoUpdate({
        target: schema.invoices.id,
        set: row,
      });
    }
    for (const c of params.contracts) {
      const row = toContractRow(c);
      await tx.update(schema.contracts).set(row).where(eq(schema.contracts.id, c.id));
    }
    for (const a of params.auditEntries) {
      await tx.insert(schema.auditLogs).values(toAuditRow(a));
    }
    for (const idem of params.idempotencyEntries) {
      await tx
        .insert(schema.idempotencyKeys)
        .values({
          key: idem.key,
          scope: idem.scope,
          responseJson: idem.response,
          createdAt: new Date(),
        })
        .onConflictDoNothing({ target: schema.idempotencyKeys.key });
    }
  });
}

export async function listPaymentRemindersFromDb(filter?: {
  invoiceId?: string;
  clientId?: string;
  statut?: string;
}): Promise<PaymentReminder[]> {
  const conditions = [];
  if (filter?.invoiceId && filter.invoiceId !== 'all') {
    conditions.push(eq(schema.paymentReminders.invoiceId, filter.invoiceId));
  }
  if (filter?.clientId && filter.clientId !== 'all') {
    conditions.push(eq(schema.paymentReminders.clientId, filter.clientId));
  }
  if (filter?.statut && filter.statut !== 'all') {
    conditions.push(eq(schema.paymentReminders.statut, filter.statut));
  }
  const q = db.select().from(schema.paymentReminders);
  const rows =
    conditions.length > 0
      ? await q.where(and(...conditions)).orderBy(desc(schema.paymentReminders.dateEnvoi))
      : await q.orderBy(desc(schema.paymentReminders.dateEnvoi));
  return rows.map((r) => r.payload as unknown as PaymentReminder);
}

export async function createPaymentReminderWithAuditInDb(params: {
  reminder: PaymentReminder;
  auditEntry: AuditLogEntry;
  idempotency?: IdempotencyRecordInput;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const row = toReminderRow(params.reminder);
    await tx.insert(schema.paymentReminders).values(row).onConflictDoUpdate({
      target: schema.paymentReminders.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(params.auditEntry));
    if (params.idempotency) {
      await tx
        .insert(schema.idempotencyKeys)
        .values({
          key: params.idempotency.key,
          scope: params.idempotency.scope,
          responseJson: params.idempotency.response,
          createdAt: new Date(),
        })
        .onConflictDoNothing({ target: schema.idempotencyKeys.key });
    }
  });
}

export async function upsertExpenseWithAuditInDb(
  expense: Expense,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    const row = toExpenseRow(expense);
    await tx.insert(schema.expenses).values(row).onConflictDoUpdate({
      target: schema.expenses.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function validateDailyReportWithExpensesAndAuditInDb(params: {
  report: DailyReport;
  linkedVisits: SiteVisit[];
  expenses: Expense[];
  auditEntry: AuditLogEntry;
  idempotencyEntries: IdempotencyRecordInput[];
}): Promise<void> {
  await db.transaction(async (tx) => {
    const repRow = {
      id: params.report.id,
      employeeId: params.report.employee_id,
      date: params.report.date,
      statut: params.report.statut || 'brouillon',
      heuresTotal: Number(params.report.heures_total) || 0,
      payload: params.report as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    };
    await tx.insert(schema.dailyReports).values(repRow).onConflictDoUpdate({
      target: schema.dailyReports.id,
      set: repRow,
    });
    for (const v of params.linkedVisits) {
      const vRow = {
        id: v.id,
        employeeId: v.employee_id,
        clientId: v.client_id,
        date: v.date,
        payload: v as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      };
      await tx.update(schema.siteVisits).set(vRow).where(eq(schema.siteVisits.id, v.id));
    }
    for (const e of params.expenses) {
      const eRow = toExpenseRow(e);
      await tx.insert(schema.expenses).values(eRow).onConflictDoUpdate({
        target: schema.expenses.id,
        set: eRow,
      });
    }
    await tx.insert(schema.auditLogs).values(toAuditRow(params.auditEntry));
    for (const idem of params.idempotencyEntries) {
      await tx
        .insert(schema.idempotencyKeys)
        .values({
          key: idem.key,
          scope: idem.scope,
          responseJson: idem.response,
          createdAt: new Date(),
        })
        .onConflictDoNothing({ target: schema.idempotencyKeys.key });
    }
  });
}

export async function validateSiteVisitWithIdempotentExpensesInDb(params: {
  visit: SiteVisit;
  expenses: Expense[];
  auditEntry: AuditLogEntry;
  idempotencyEntries: IdempotencyRecordInput[];
}): Promise<void> {
  await db.transaction(async (tx) => {
    const vRow = {
      id: params.visit.id,
      employeeId: params.visit.employee_id,
      clientId: params.visit.client_id,
      date: params.visit.date,
      payload: params.visit as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    };
    await tx.update(schema.siteVisits).set(vRow).where(eq(schema.siteVisits.id, params.visit.id));
    for (const e of params.expenses) {
      const eRow = toExpenseRow(e);
      await tx.insert(schema.expenses).values(eRow).onConflictDoUpdate({
        target: schema.expenses.id,
        set: eRow,
      });
    }
    await tx.insert(schema.auditLogs).values(toAuditRow(params.auditEntry));
    for (const idem of params.idempotencyEntries) {
      await tx
        .insert(schema.idempotencyKeys)
        .values({
          key: idem.key,
          scope: idem.scope,
          responseJson: idem.response,
          createdAt: new Date(),
        })
        .onConflictDoNothing({ target: schema.idempotencyKeys.key });
    }
  });
}

export async function saveSettingsWithAuditInDb(
  settings: AppSettings,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.settings)
      .values({ id: 1, data: settings as unknown as Record<string, unknown>, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: schema.settings.id,
        set: { data: settings as unknown as Record<string, unknown>, updatedAt: new Date() },
      });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export interface AuditLogFilter {
  search?: string;
  table?: string;
  action?: string;
  userId?: string;
  from?: string;
  to?: string;
}

export async function listAuditLogsFilteredFromDb(filter?: AuditLogFilter): Promise<AuditLogEntry[]> {
  const conditions = [];
  if (filter?.table && filter.table !== 'all') {
    conditions.push(eq(schema.auditLogs.tableName, filter.table));
  }
  if (filter?.action && filter.action !== 'all') {
    conditions.push(eq(schema.auditLogs.action, filter.action));
  }
  if (filter?.userId && filter.userId !== 'all') {
    conditions.push(eq(schema.auditLogs.userId, filter.userId));
  }
  if (filter?.from) {
    conditions.push(gte(schema.auditLogs.horodatage, filter.from));
  }
  if (filter?.to) {
    const toEnd = filter.to.length === 10 ? `${filter.to} 23:59:59` : filter.to;
    conditions.push(lte(schema.auditLogs.horodatage, toEnd));
  }
  if (filter?.search?.trim()) {
    const pattern = `%${filter.search.trim()}%`;
    conditions.push(
      or(
        ilike(schema.auditLogs.id, pattern),
        ilike(schema.auditLogs.tableName, pattern),
        ilike(schema.auditLogs.enregistrementId, pattern),
        ilike(schema.auditLogs.userId, pattern),
        ilike(schema.auditLogs.action, pattern)
      )
    );
  }
  const q = db.select().from(schema.auditLogs);
  const rows =
    conditions.length > 0
      ? await q.where(and(...conditions)).orderBy(desc(schema.auditLogs.horodatage))
      : await q.orderBy(desc(schema.auditLogs.horodatage));
  return rows.map((r) => r.payload as unknown as AuditLogEntry);
}

export async function deleteQuoteWithAuditInDb(id: string, auditEntry: AuditLogEntry): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.quotes).where(eq(schema.quotes.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function deletePaymentWithInvoiceAndAuditInDb(params: {
  paymentId: string;
  invoice?: Invoice;
  auditEntry: AuditLogEntry;
}): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.payments).where(eq(schema.payments.id, params.paymentId));
    if (params.invoice) {
      const invRow = toInvoiceRow(params.invoice);
      await tx.update(schema.invoices).set(invRow).where(eq(schema.invoices.id, params.invoice.id));
    }
    await tx.insert(schema.auditLogs).values(toAuditRow(params.auditEntry));
  });
}

export async function deleteExpenseWithAuditInDb(id: string, auditEntry: AuditLogEntry): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.expenses).where(eq(schema.expenses.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function listExpenseCategoriesFromDb(): Promise<ExpenseCategory[]> {
  const rows = await db.select().from(schema.expenseCategories);
  return rows.map((r) => r.payload as unknown as ExpenseCategory);
}

export async function upsertExpenseCategoryWithAuditInDb(
  category: ExpenseCategory,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    const row = {
      id: category.id,
      nom: category.nom,
      type: category.type || 'variable',
      payload: category as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    };
    await tx.insert(schema.expenseCategories).values(row).onConflictDoUpdate({
      target: schema.expenseCategories.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function deleteExpenseCategoryWithAuditInDb(
  id: string,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.expenseCategories).where(eq(schema.expenseCategories.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function upsertPaymentReminderWithAuditInDb(
  reminder: PaymentReminder,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    const row = toReminderRow(reminder);
    await tx.insert(schema.paymentReminders).values(row).onConflictDoUpdate({
      target: schema.paymentReminders.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function deletePaymentReminderWithAuditInDb(
  id: string,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.paymentReminders).where(eq(schema.paymentReminders.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function listEmployeeHistoryFromDb(employeeId: string): Promise<EmployeeHistory[]> {
  const rows = await db
    .select()
    .from(schema.employeeHistory)
    .where(eq(schema.employeeHistory.employeeId, employeeId))
    .orderBy(desc(schema.employeeHistory.date));
  return rows.map((r) => r.payload as unknown as EmployeeHistory);
}

export async function listPlanningItemsFromDb(filter?: {
  employeeId?: string;
  date?: string;
  from?: string;
  to?: string;
  statut?: string;
}): Promise<PlanningItem[]> {
  const conditions = [];
  if (filter?.employeeId && filter.employeeId !== 'all') {
    conditions.push(eq(schema.planningItems.employeeId, filter.employeeId));
  }
  if (filter?.date) {
    conditions.push(eq(schema.planningItems.date, filter.date));
  }
  if (filter?.from) {
    conditions.push(gte(schema.planningItems.date, filter.from));
  }
  if (filter?.to) {
    conditions.push(lte(schema.planningItems.date, filter.to));
  }
  if (filter?.statut && filter.statut !== 'all') {
    conditions.push(eq(schema.planningItems.statut, filter.statut));
  }
  const q = db.select().from(schema.planningItems);
  const rows =
    conditions.length > 0
      ? await q.where(and(...conditions)).orderBy(schema.planningItems.date)
      : await q.orderBy(schema.planningItems.date);
  return rows.map((r) => r.payload as unknown as PlanningItem);
}

export async function upsertPlanningItemWithAuditInDb(
  item: PlanningItem,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    const row = {
      id: item.id,
      titre: item.titre,
      date: item.date,
      employeeId: item.employee_id,
      clientId: item.client_id || '',
      projectId: item.project_id || '',
      statut: item.statut || 'planifié',
      priorite: item.priorite || 'normale',
      payload: item as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    };
    await tx.insert(schema.planningItems).values(row).onConflictDoUpdate({
      target: schema.planningItems.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function deletePlanningItemWithAuditInDb(
  id: string,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.planningItems).where(eq(schema.planningItems.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

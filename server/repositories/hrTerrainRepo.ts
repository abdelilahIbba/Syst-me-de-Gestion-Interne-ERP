/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { and, desc, eq, gte, ilike, inArray, lte, or, type SQL } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import * as schema from '../../src/db/schema.ts';
import type {
  AttendanceRecord,
  AuditLogEntry,
  DailyReport,
  Employee,
  Expense,
  Payroll,
  SiteVisit,
} from '../../src/types/index.ts';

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

function toEmployeeRow(emp: Employee) {
  return {
    id: emp.id,
    matricule: emp.matricule,
    nom: emp.nom,
    prenom: emp.prenom,
    email: emp.email || '',
    poste: emp.poste || '',
    departement: emp.departement || '',
    statut: emp.statut || 'actif',
    salaireBrutBase: Number(emp.salaire_brut_base) || 0,
    salaireNetBase: Number(emp.salaire_net_base) || 0,
    payload: emp as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toPayrollRow(p: Payroll) {
  return {
    id: p.id,
    employeeId: p.employee_id,
    mois: p.mois,
    statut: p.statut || 'brouillon',
    netAPayer: Number(p.net_a_payer) || 0,
    payload: p as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toDailyReportRow(r: DailyReport) {
  return {
    id: r.id,
    employeeId: r.employee_id,
    date: r.date,
    statut: r.statut || 'brouillon',
    heuresTotal: Number(r.heures_total) || 0,
    payload: r as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toAttendanceRow(a: AttendanceRecord) {
  return {
    id: a.id,
    employeeId: a.employee_id,
    date: a.date,
    status: a.status,
    payload: a as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function toSiteVisitRow(v: SiteVisit) {
  return {
    id: v.id,
    employeeId: v.employee_id,
    clientId: v.client_id,
    date: v.date,
    payload: v as unknown as Record<string, unknown>,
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

async function resolveEmployeeIdsByDepartment(departement: string): Promise<string[]> {
  const rows = await db
    .select({ id: schema.employees.id })
    .from(schema.employees)
    .where(eq(schema.employees.departement, departement));
  return rows.map((r) => r.id);
}

async function resolveEmployeeIdsBySearch(search: string): Promise<string[]> {
  const pattern = `%${search}%`;
  const rows = await db
    .select({ id: schema.employees.id })
    .from(schema.employees)
    .where(
      or(
        ilike(schema.employees.nom, pattern),
        ilike(schema.employees.prenom, pattern),
        ilike(schema.employees.matricule, pattern),
        ilike(schema.employees.poste, pattern),
        ilike(schema.employees.departement, pattern)
      )
    );
  return rows.map((r) => r.id);
}

// ============================================================
// EMPLOYEES
// ============================================================

export interface EmployeeListFilter {
  search?: string;
  statut?: string;
  departement?: string;
}

export async function listEmployeesFromDb(filter?: EmployeeListFilter): Promise<Employee[]> {
  const conditions: SQL[] = [];
  const statut = filter?.statut?.trim();
  if (statut && statut !== 'all') {
    conditions.push(eq(schema.employees.statut, statut));
  }
  const departement = filter?.departement?.trim();
  if (departement && departement !== 'all') {
    conditions.push(eq(schema.employees.departement, departement));
  }
  const search = filter?.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    const searchCond = or(
      ilike(schema.employees.nom, pattern),
      ilike(schema.employees.prenom, pattern),
      ilike(schema.employees.matricule, pattern),
      ilike(schema.employees.poste, pattern),
      ilike(schema.employees.email, pattern),
      ilike(schema.employees.departement, pattern)
    );
    if (searchCond) conditions.push(searchCond);
  }

  const query = db.select().from(schema.employees);
  const rows =
    conditions.length > 0
      ? await query.where(and(...conditions)).orderBy(desc(schema.employees.updatedAt))
      : await query.orderBy(desc(schema.employees.updatedAt));

  return rows.map((r) => r.payload as unknown as Employee);
}

export async function upsertEmployeeWithAuditInDb(
  employee: Employee,
  auditEntry: AuditLogEntry
): Promise<Employee> {
  await db.transaction(async (tx) => {
    const row = toEmployeeRow(employee);
    await tx.insert(schema.employees).values(row).onConflictDoUpdate({
      target: schema.employees.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
  return employee;
}

// ============================================================
// PAYROLLS
// ============================================================

export interface PayrollListFilter {
  mois?: string;
  statut?: string;
  employeeId?: string;
  departement?: string;
  search?: string;
}

export async function listPayrollsFromDb(filter?: PayrollListFilter): Promise<Payroll[]> {
  const conditions: SQL[] = [];
  const mois = filter?.mois?.trim();
  if (mois && mois !== 'all') {
    conditions.push(eq(schema.payrolls.mois, mois));
  }
  const statut = filter?.statut?.trim();
  if (statut && statut !== 'all') {
    conditions.push(eq(schema.payrolls.statut, statut));
  }
  const employeeId = filter?.employeeId?.trim();
  if (employeeId && employeeId !== 'all') {
    conditions.push(eq(schema.payrolls.employeeId, employeeId));
  }
  const departement = filter?.departement?.trim();
  if (departement && departement !== 'all') {
    const empIds = await resolveEmployeeIdsByDepartment(departement);
    if (empIds.length === 0) return [];
    conditions.push(inArray(schema.payrolls.employeeId, empIds));
  }
  const search = filter?.search?.trim();
  if (search) {
    const empIds = await resolveEmployeeIdsBySearch(search);
    const pattern = `%${search}%`;
    const searchCond =
      empIds.length > 0
        ? or(
            inArray(schema.payrolls.employeeId, empIds),
            ilike(schema.payrolls.id, pattern),
            ilike(schema.payrolls.mois, pattern)
          )
        : or(ilike(schema.payrolls.id, pattern), ilike(schema.payrolls.mois, pattern));
    if (searchCond) conditions.push(searchCond);
  }

  const query = db.select().from(schema.payrolls);
  const rows =
    conditions.length > 0
      ? await query.where(and(...conditions)).orderBy(desc(schema.payrolls.mois), desc(schema.payrolls.updatedAt))
      : await query.orderBy(desc(schema.payrolls.mois), desc(schema.payrolls.updatedAt));

  return rows.map((r) => r.payload as unknown as Payroll);
}

export async function getPayrollByIdFromDb(id: string): Promise<Payroll | null> {
  const rows = await db.select().from(schema.payrolls).where(eq(schema.payrolls.id, id)).limit(1);
  return rows[0] ? (rows[0].payload as unknown as Payroll) : null;
}

export async function upsertPayrollWithAuditInDb(
  payroll: Payroll,
  auditEntry: AuditLogEntry
): Promise<Payroll> {
  await db.transaction(async (tx) => {
    const row = toPayrollRow(payroll);
    await tx.insert(schema.payrolls).values(row).onConflictDoUpdate({
      target: schema.payrolls.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
  return payroll;
}

export async function upsertPayrollsBatchWithAuditInDb(
  payrollsToUpsert: Payroll[],
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const p of payrollsToUpsert) {
      const row = toPayrollRow(p);
      await tx.insert(schema.payrolls).values(row).onConflictDoUpdate({
        target: schema.payrolls.id,
        set: row,
      });
    }
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function validatePayrollWithExpenseAndAuditInDb(
  payroll: Payroll,
  expense: Expense | null,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    const pRow = toPayrollRow(payroll);
    await tx.insert(schema.payrolls).values(pRow).onConflictDoUpdate({
      target: schema.payrolls.id,
      set: pRow,
    });
    if (expense) {
      const eRow = toExpenseRow(expense);
      await tx.insert(schema.expenses).values(eRow).onConflictDoUpdate({
        target: schema.expenses.id,
        set: eRow,
      });
    }
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function deletePayrollWithAuditInDb(
  id: string,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.payrolls).where(eq(schema.payrolls.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

// ============================================================
// DAILY REPORTS
// ============================================================

export interface DailyReportListFilter {
  employeeId?: string;
  statut?: string;
  date?: string;
  from?: string;
  to?: string;
  departement?: string;
  search?: string;
}

export async function listDailyReportsFromDb(
  filter?: DailyReportListFilter
): Promise<DailyReport[]> {
  const conditions: SQL[] = [];
  const employeeId = filter?.employeeId?.trim();
  if (employeeId && employeeId !== 'all') {
    conditions.push(eq(schema.dailyReports.employeeId, employeeId));
  }
  const statut = filter?.statut?.trim();
  if (statut && statut !== 'all') {
    conditions.push(eq(schema.dailyReports.statut, statut));
  }
  const date = filter?.date?.trim();
  if (date) {
    conditions.push(eq(schema.dailyReports.date, date));
  }
  if (filter?.from?.trim()) {
    conditions.push(gte(schema.dailyReports.date, filter.from.trim()));
  }
  if (filter?.to?.trim()) {
    conditions.push(lte(schema.dailyReports.date, filter.to.trim()));
  }
  const departement = filter?.departement?.trim();
  if (departement && departement !== 'all') {
    const empIds = await resolveEmployeeIdsByDepartment(departement);
    if (empIds.length === 0) return [];
    conditions.push(inArray(schema.dailyReports.employeeId, empIds));
  }
  const search = filter?.search?.trim();
  const query = db.select().from(schema.dailyReports);
  const rows =
    conditions.length > 0
      ? await query
          .where(and(...conditions))
          .orderBy(desc(schema.dailyReports.date), desc(schema.dailyReports.updatedAt))
      : await query.orderBy(desc(schema.dailyReports.date), desc(schema.dailyReports.updatedAt));

  let reports = rows.map((r) => r.payload as unknown as DailyReport);
  if (search) {
    const term = search.toLowerCase();
    const empIds = new Set(await resolveEmployeeIdsBySearch(search));
    reports = reports.filter((r) => {
      if (empIds.has(r.employee_id)) return true;
      if ((r.id || '').toLowerCase().includes(term)) return true;
      if ((r.blocages || '').toLowerCase().includes(term)) return true;
      if ((r.plan_demain || '').toLowerCase().includes(term)) return true;
      if ((r.lieu || '').toLowerCase().includes(term)) return true;
      return (r.tasks || []).some((t) => (t.description || '').toLowerCase().includes(term));
    });
  }
  return reports;
}

export async function getDailyReportByIdFromDb(id: string): Promise<DailyReport | null> {
  const rows = await db
    .select()
    .from(schema.dailyReports)
    .where(eq(schema.dailyReports.id, id))
    .limit(1);
  return rows[0] ? (rows[0].payload as unknown as DailyReport) : null;
}

export async function upsertDailyReportWithAuditInDb(
  report: DailyReport,
  auditEntry: AuditLogEntry
): Promise<DailyReport> {
  await db.transaction(async (tx) => {
    const row = toDailyReportRow(report);
    await tx.insert(schema.dailyReports).values(row).onConflictDoUpdate({
      target: schema.dailyReports.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
  return report;
}

export async function deleteDailyReportWithAuditInDb(
  id: string,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.dailyReports).where(eq(schema.dailyReports.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

// ============================================================
// ATTENDANCE RECORDS
// ============================================================

export interface AttendanceListFilter {
  employeeId?: string;
  status?: string;
  date?: string;
  from?: string;
  to?: string;
  departement?: string;
  search?: string;
}

export async function listAttendanceFromDb(
  filter?: AttendanceListFilter
): Promise<AttendanceRecord[]> {
  const conditions: SQL[] = [];
  const employeeId = filter?.employeeId?.trim();
  if (employeeId && employeeId !== 'all') {
    conditions.push(eq(schema.attendanceRecords.employeeId, employeeId));
  }
  const status = filter?.status?.trim();
  if (status && status !== 'all') {
    conditions.push(eq(schema.attendanceRecords.status, status));
  }
  const date = filter?.date?.trim();
  if (date) {
    conditions.push(eq(schema.attendanceRecords.date, date));
  }
  if (filter?.from?.trim()) {
    conditions.push(gte(schema.attendanceRecords.date, filter.from.trim()));
  }
  if (filter?.to?.trim()) {
    conditions.push(lte(schema.attendanceRecords.date, filter.to.trim()));
  }
  const departement = filter?.departement?.trim();
  if (departement && departement !== 'all') {
    const empIds = await resolveEmployeeIdsByDepartment(departement);
    if (empIds.length === 0) return [];
    conditions.push(inArray(schema.attendanceRecords.employeeId, empIds));
  }

  const query = db.select().from(schema.attendanceRecords);
  const rows =
    conditions.length > 0
      ? await query
          .where(and(...conditions))
          .orderBy(desc(schema.attendanceRecords.date), desc(schema.attendanceRecords.updatedAt))
      : await query.orderBy(
          desc(schema.attendanceRecords.date),
          desc(schema.attendanceRecords.updatedAt)
        );

  let records = rows.map((r) => r.payload as unknown as AttendanceRecord);
  const search = filter?.search?.trim();
  if (search) {
    const term = search.toLowerCase();
    const empIds = new Set(await resolveEmployeeIdsBySearch(search));
    records = records.filter(
      (r) => empIds.has(r.employee_id) || (r.note || '').toLowerCase().includes(term)
    );
  }
  return records;
}

export async function upsertAttendanceWithAuditInDb(
  record: AttendanceRecord,
  auditEntry: AuditLogEntry
): Promise<AttendanceRecord> {
  await db.transaction(async (tx) => {
    const row = toAttendanceRow(record);
    await tx.insert(schema.attendanceRecords).values(row).onConflictDoUpdate({
      target: schema.attendanceRecords.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
  return record;
}

export async function upsertAttendanceBatchWithAuditInDb(
  records: AttendanceRecord[],
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const r of records) {
      const row = toAttendanceRow(r);
      await tx.insert(schema.attendanceRecords).values(row).onConflictDoUpdate({
        target: schema.attendanceRecords.id,
        set: row,
      });
    }
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function deleteAttendanceWithAuditInDb(
  id: string,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.attendanceRecords).where(eq(schema.attendanceRecords.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

// ============================================================
// SITE VISITS
// ============================================================

export interface SiteVisitListFilter {
  employeeId?: string;
  clientId?: string;
  date?: string;
  from?: string;
  to?: string;
  departement?: string;
  resultat?: string;
  expenseStatut?: string;
  search?: string;
}

export async function listSiteVisitsFromDb(filter?: SiteVisitListFilter): Promise<SiteVisit[]> {
  const conditions: SQL[] = [];
  const employeeId = filter?.employeeId?.trim();
  if (employeeId && employeeId !== 'all') {
    conditions.push(eq(schema.siteVisits.employeeId, employeeId));
  }
  const clientId = filter?.clientId?.trim();
  if (clientId && clientId !== 'all') {
    conditions.push(eq(schema.siteVisits.clientId, clientId));
  }
  const date = filter?.date?.trim();
  if (date) {
    conditions.push(eq(schema.siteVisits.date, date));
  }
  if (filter?.from?.trim()) {
    conditions.push(gte(schema.siteVisits.date, filter.from.trim()));
  }
  if (filter?.to?.trim()) {
    conditions.push(lte(schema.siteVisits.date, filter.to.trim()));
  }
  const departement = filter?.departement?.trim();
  if (departement && departement !== 'all') {
    const empIds = await resolveEmployeeIdsByDepartment(departement);
    if (empIds.length === 0) return [];
    conditions.push(inArray(schema.siteVisits.employeeId, empIds));
  }

  const query = db.select().from(schema.siteVisits);
  const rows =
    conditions.length > 0
      ? await query
          .where(and(...conditions))
          .orderBy(desc(schema.siteVisits.date), desc(schema.siteVisits.updatedAt))
      : await query.orderBy(desc(schema.siteVisits.date), desc(schema.siteVisits.updatedAt));

  let visits = rows.map((r) => r.payload as unknown as SiteVisit);
  if (filter?.resultat && filter.resultat !== 'all') {
    visits = visits.filter((v) => v.resultat === filter.resultat);
  }
  if (filter?.expenseStatut && filter.expenseStatut !== 'all') {
    visits = visits.filter((v) => {
      const exps = v.expenses || [];
      if (filter.expenseStatut === 'validé') {
        return exps.length > 0 && exps.every((e) => e.statut === 'validé');
      }
      return exps.some((e) => e.statut !== 'validé');
    });
  }
  const search = filter?.search?.trim();
  if (search) {
    const term = search.toLowerCase();
    const empIds = new Set(await resolveEmployeeIdsBySearch(search));
    visits = visits.filter(
      (v) =>
        empIds.has(v.employee_id) ||
        (v.id || '').toLowerCase().includes(term) ||
        (v.motif || '').toLowerCase().includes(term) ||
        (v.travail_effectue || '').toLowerCase().includes(term)
    );
  }
  return visits;
}

export async function getSiteVisitByIdFromDb(id: string): Promise<SiteVisit | null> {
  const rows = await db
    .select()
    .from(schema.siteVisits)
    .where(eq(schema.siteVisits.id, id))
    .limit(1);
  return rows[0] ? (rows[0].payload as unknown as SiteVisit) : null;
}

export async function upsertSiteVisitWithAuditInDb(
  visit: SiteVisit,
  auditEntry: AuditLogEntry
): Promise<SiteVisit> {
  await db.transaction(async (tx) => {
    const row = toSiteVisitRow(visit);
    await tx.insert(schema.siteVisits).values(row).onConflictDoUpdate({
      target: schema.siteVisits.id,
      set: row,
    });
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
  return visit;
}

export async function validateSiteVisitWithExpensesAndAuditInDb(
  visit: SiteVisit,
  autoExpenses: Expense[],
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    const vRow = toSiteVisitRow(visit);
    await tx.insert(schema.siteVisits).values(vRow).onConflictDoUpdate({
      target: schema.siteVisits.id,
      set: vRow,
    });
    for (const exp of autoExpenses) {
      const eRow = toExpenseRow(exp);
      await tx.insert(schema.expenses).values(eRow).onConflictDoUpdate({
        target: schema.expenses.id,
        set: eRow,
      });
    }
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

export async function deleteSiteVisitWithAuditInDb(
  id: string,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.siteVisits).where(eq(schema.siteVisits.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

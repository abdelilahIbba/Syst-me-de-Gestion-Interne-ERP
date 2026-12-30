/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  AccessRequest,
  AppSettings,
  AttendanceRecord,
  AuditLogEntry,
  Client,
  Contract,
  DailyReport,
  Employee,
  EmployeeHistory,
  Expense,
  ExpenseCategory,
  Invoice,
  Payment,
  PaymentReminder,
  Payroll,
  PermissionKey,
  PlanningItem,
  Project,
  Quote,
  Role,
  SiteVisit,
  User,
} from '../src/types/index.ts';
import {
  initialAttendanceRecords,
  initialAuditLogs,
  initialClients,
  initialContracts,
  initialDailyReports,
  initialEmployeeHistory,
  initialEmployees,
  initialExpenseCategories,
  initialExpenses,
  initialInvoices,
  initialPayments,
  initialPayrolls,
  initialProjects,
  initialQuotes,
  initialRoles,
  initialSettings,
  initialSiteVisits,
  initialUsers,
} from '../src/data/mockData.ts';

export interface StoredUser extends Omit<User, 'password'> {
  passwordHash?: string;
  firebase_uid?: string;
}

export interface ErpCounters {
  invoice: number;
  quote: number;
  creditNote: number;
  contract: number;
}

export interface PersistedSession {
  tokenHash: string;
  userId: string;
  role: string;
  expiresAt: number;
  createdAt: string;
}

export interface ErpBusinessState {
  settings: AppSettings;
  auditLogs: AuditLogEntry[];
  employees: Employee[];
  employeeHistory: EmployeeHistory[];
  payrolls: Payroll[];
  clients: Client[];
  projects: Project[];
  contracts: Contract[];
  invoices: Invoice[];
  quotes: Quote[];
  payments: Payment[];
  expenses: Expense[];
  expenseCategories: ExpenseCategory[];
  dailyReports: DailyReport[];
  attendanceRecords: AttendanceRecord[];
  siteVisits: SiteVisit[];
  counters: ErpCounters;
}

export interface PersistedDatabase extends ErpBusinessState {
  version: number;
  updatedAt: string;
  users: StoredUser[];
  roles: Role[];
  accessRequests: AccessRequest[];
  paymentReminders?: PaymentReminder[];
  planningItems?: PlanningItem[];
  idempotencyKeys?: Record<string, { scope: string; response: Record<string, unknown>; createdAt: string }>;
  sessions?: PersistedSession[];
  adminBootstrapped: boolean;
}

export const COLLECTION_WRITE_PERMISSIONS: Record<keyof Omit<ErpBusinessState, 'auditLogs'>, PermissionKey> = {
  settings: 'manage_settings',
  employees: 'manage_employees',
  employeeHistory: 'manage_employees',
  payrolls: 'manage_payroll',
  clients: 'manage_clients',
  projects: 'manage_projects',
  contracts: 'manage_contracts',
  invoices: 'manage_invoices',
  quotes: 'manage_quotes',
  payments: 'manage_invoices',
  expenses: 'manage_expenses',
  expenseCategories: 'manage_expenses',
  dailyReports: 'fill_daily_report',
  attendanceRecords: 'manage_team_reports',
  siteVisits: 'manage_site_visits',
  counters: 'manage_invoices',
};

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

export function createSeedDatabase(adminPasswordHash?: string): PersistedDatabase {
  const users: StoredUser[] = initialUsers.map((u) => {
    const { password: _unused, ...rest } = u;
    return {
      ...rest,
      passwordHash: u.role === 'super_admin' && adminPasswordHash ? adminPasswordHash : undefined,
    };
  });

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    users,
    roles: deepClone(initialRoles),
    accessRequests: [],
    paymentReminders: [],
    planningItems: [
      {
        id: 'PLN-001',
        titre: 'Déploiement module stock & formation client',
        description: 'Mise en production et formation équipe magasin',
        type: 'intervention',
        date: '2026-12-30',
        heure_debut: '09:30',
        heure_fin: '12:00',
        employee_id: 'EMP-001',
        client_id: 'CLI-001',
        project_id: 'PRJ-001',
        lieu: 'Casablanca - Siège client',
        priorite: 'haute',
        statut: 'planifié',
        created_by: 'USR-000',
        created_at: '2026-12-29',
      },
      {
        id: 'PLN-002',
        titre: 'Point hebdomadaire équipe technique',
        description: 'Revue des tickets et sprints en cours',
        type: 'réunion',
        date: '2026-12-30',
        heure_debut: '14:30',
        heure_fin: '16:00',
        employee_id: 'EMP-005',
        lieu: 'Bureau DEVNAPP',
        priorite: 'normale',
        statut: 'en cours',
        created_by: 'USR-000',
        created_at: '2026-12-29',
      },
    ],
    idempotencyKeys: {},
    adminBootstrapped: Boolean(adminPasswordHash),
    settings: deepClone(initialSettings),
    auditLogs: deepClone(initialAuditLogs),
    employees: deepClone(initialEmployees),
    employeeHistory: deepClone(initialEmployeeHistory),
    payrolls: deepClone(initialPayrolls),
    clients: deepClone(initialClients),
    projects: deepClone(initialProjects),
    contracts: deepClone(initialContracts),
    invoices: deepClone(initialInvoices),
    quotes: deepClone(initialQuotes),
    payments: deepClone(initialPayments),
    expenses: deepClone(initialExpenses),
    expenseCategories: deepClone(initialExpenseCategories),
    dailyReports: deepClone(initialDailyReports),
    attendanceRecords: deepClone(initialAttendanceRecords),
    siteVisits: deepClone(initialSiteVisits),
    counters: {
      invoice: 4,
      quote: 1,
      creditNote: 0,
      contract: 3,
    },
  };
}

export function resolveStorePath(customPath?: string): string {
  if (customPath) return path.resolve(customPath);
  if (process.env.ERP_STORE_PATH) return path.resolve(process.env.ERP_STORE_PATH);
  return path.resolve(process.cwd(), 'data', 'erp-store.json');
}

export function loadDatabaseFromDisk(
  storePath: string,
  adminPasswordHash?: string
): PersistedDatabase {
  try {
    if (fs.existsSync(storePath)) {
      const raw = fs.readFileSync(storePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
      const seed = createSeedDatabase(adminPasswordHash);
      const merged: PersistedDatabase = {
        ...seed,
        ...parsed,
        settings: { ...seed.settings, ...(parsed.settings || {}) },
        counters: { ...seed.counters, ...(parsed.counters || {}) },
        users: Array.isArray(parsed.users) && parsed.users.length > 0 ? parsed.users : seed.users,
        roles: Array.isArray(parsed.roles) && parsed.roles.length > 0 ? parsed.roles : seed.roles,
        accessRequests: Array.isArray(parsed.accessRequests) ? parsed.accessRequests : [],
        paymentReminders: Array.isArray(parsed.paymentReminders) ? parsed.paymentReminders : [],
        planningItems: Array.isArray(parsed.planningItems) ? parsed.planningItems : seed.planningItems,
        idempotencyKeys:
          parsed.idempotencyKeys && typeof parsed.idempotencyKeys === 'object' && !Array.isArray(parsed.idempotencyKeys)
            ? parsed.idempotencyKeys
            : {},
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        adminBootstrapped: Boolean(parsed.adminBootstrapped || adminPasswordHash),
      };
      // If ADMIN_PASSWORD env var is newly supplied, ensure primary super_admin can use it
      if (adminPasswordHash) {
        const superAdmin = merged.users.find((u) => u.role === 'super_admin' && u.active);
        if (superAdmin && !superAdmin.passwordHash) {
          superAdmin.passwordHash = adminPasswordHash;
          merged.adminBootstrapped = true;
        }
      }
      return merged;
    }
  } catch (err) {
    const errName = err instanceof Error ? err.name : 'StoreReadError';
    const rawCode = err instanceof Error ? (err as { code?: unknown }).code : undefined;
    const errCode = typeof rawCode === 'string' && rawCode ? ` (${rawCode})` : '';
    console.warn(`[DEVNAPP Store] Could not read persisted store, starting from seed: ${errName}${errCode}`);
  }

  const seeded = createSeedDatabase(adminPasswordHash);
  saveDatabaseToDisk(storePath, seeded);
  return seeded;
}

export function saveDatabaseToDisk(storePath: string, db: PersistedDatabase): void {
  const dir = path.dirname(storePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  db.updatedAt = new Date().toISOString();
  const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, storePath);
}

export function extractBusinessSnapshot(db: PersistedDatabase): ErpBusinessState {
  return {
    settings: db.settings,
    auditLogs: db.auditLogs,
    employees: db.employees,
    employeeHistory: db.employeeHistory,
    payrolls: db.payrolls,
    clients: db.clients,
    projects: db.projects,
    contracts: db.contracts,
    invoices: db.invoices,
    quotes: db.quotes,
    payments: db.payments,
    expenses: db.expenses,
    expenseCategories: db.expenseCategories,
    dailyReports: db.dailyReports,
    attendanceRecords: db.attendanceRecords,
    siteVisits: db.siteVisits,
    counters: db.counters,
  };
}

/**
 * Validates that a webhook URL is strictly HTTPS and does not target private/loopback networks (SSRF protection).
 */
export function validateExternalWebhookUrl(rawUrl: string): { valid: boolean; reason?: string; parsed?: URL } {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, reason: 'URL manquante.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'Format URL invalide.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Seules les URL HTTPS sécurisées sont autorisées.' };
  }
  const host = parsed.hostname.toLowerCase();
  const blockedHosts = ['localhost', '127.0.0.1', '::1', '0.0.0.0', 'metadata.google.internal'];
  if (blockedHosts.includes(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return { valid: false, reason: 'Les adresses locales ou internes sont interdites.' };
  }
  // Block RFC1918 and link-local IPv4 ranges
  if (
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return { valid: false, reason: 'Les adresses IP privées sont interdites.' };
  }
  return { valid: true, parsed };
}

/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { Request, Response, NextFunction } from 'express';
import { AppSettings, PermissionKey, Role } from '../src/types/index.ts';
import { hasPermission, normalizeRoleKey } from '../src/utils/rbac.ts';
import { ErpBusinessState, StoredUser, validateExternalWebhookUrl } from './store.ts';

export const MAX_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

export const ALLOWED_SHEETS_WEBHOOK_HOSTS = new Set([
  'script.google.com',
  'script.googleusercontent.com',
]);

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyGenerator?: (req: Request) => string;
  message?: string;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

/**
 * Creates a lightweight in-memory fixed-window rate limiter middleware.
 * Note: For multi-instance deployments, back with Redis or an API gateway limiter.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const {
    windowMs,
    max,
    keyGenerator = (req) => req.ip || 'unknown',
    message = 'Trop de requêtes. Veuillez patienter avant de réessayer.',
  } = options;
  const buckets = new Map<string, BucketEntry>();

  const prune = (now: number) => {
    if (buckets.size < 5000) return;
    for (const [k, entry] of buckets.entries()) {
      if (now >= entry.resetAt) buckets.delete(k);
    }
  };

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    prune(now);
    const key = keyGenerator(req);
    let entry = buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;

    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ success: false, error: message });
    }
    next();
  };
}

/**
 * Evaluates whether a user account is currently locked with time-bounded expiry.
 * Returns { locked: false, expired: true } if a previous lockout has expired.
 */
export function evaluateAccountLock(
  user: Pick<StoredUser, 'failed_attempts' | 'locked_until'>,
  nowMs: number = Date.now()
): { locked: boolean; expired: boolean } {
  if (user.locked_until) {
    const untilMs = Date.parse(user.locked_until);
    if (Number.isFinite(untilMs)) {
      if (nowMs < untilMs) {
        return { locked: true, expired: false };
      }
      return { locked: false, expired: true };
    }
    // Unparseable legacy lock marker stays locked until admin unlocks
    return { locked: true, expired: false };
  }
  return { locked: false, expired: false };
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to a loopback, private, link-local,
 * multicast, or cloud-metadata address range.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (!clean) return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
    return true;
  }

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (clean.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

/**
 * Strict validator for Google Apps Script webhook URLs:
 * - HTTPS only
 * - Allowlisted Google Apps Script hostnames only
 * - Resolves DNS and rejects any private/loopback/link-local IP
 */
export async function validateSheetsWebhookUrlStrict(
  rawUrl: string,
  options?: { skipDns?: boolean; allowAnyPublicHttpsHost?: boolean }
): Promise<{ valid: boolean; reason?: string; parsed?: URL }> {
  const base = validateExternalWebhookUrl(rawUrl);
  if (!base.valid || !base.parsed) {
    return base;
  }
  const host = base.parsed.hostname.toLowerCase();

  // Reject bare IP literals
  if (net.isIP(host) !== 0) {
    return { valid: false, reason: 'Les adresses IP directes ne sont pas autorisées.' };
  }

  if (!options?.allowAnyPublicHttpsHost && !ALLOWED_SHEETS_WEBHOOK_HOSTS.has(host)) {
    return {
      valid: false,
      reason: 'Seules les URL Google Apps Script (script.google.com) sont autorisées.',
    };
  }

  if (!options?.skipDns) {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records.length) {
        return { valid: false, reason: 'Impossible de résoudre le nom de domaine du webhook.' };
      }
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          return { valid: false, reason: 'Le domaine du webhook pointe vers une adresse IP interdite.' };
        }
      }
    } catch {
      return { valid: false, reason: 'Échec de résolution DNS pour le webhook.' };
    }
  }

  return { valid: true, parsed: base.parsed };
}

/**
 * Returns true if the caller's role is the locked super_admin role.
 */
export function isSuperAdminRole(roleOrKey: string | undefined, roles: Role[]): boolean {
  if (!roleOrKey) return false;
  const norm = normalizeRoleKey(roleOrKey);
  if (norm === 'super_admin' || norm === 'superadmin') return true;
  const roleObj = roles.find(
    (r) => r.id === roleOrKey || normalizeRoleKey(r.key) === norm
  );
  return roleObj ? normalizeRoleKey(roleObj.key) === 'super_admin' : false;
}

/**
 * Checks whether an authenticated actor is allowed to grant all requested permission keys.
 * Only super_admin may grant permissions they do not personally hold.
 */
export function canActorGrantPermissions(
  actorRole: string,
  requestedPermissions: PermissionKey[],
  roles: Role[]
): boolean {
  if (isSuperAdminRole(actorRole, roles)) return true;
  return requestedPermissions.every((perm) => hasPermission(actorRole, perm, roles));
}

/**
 * Returns true if the caller's role is super_admin or admin.
 */
export function isAdminLevelRole(roleOrKey: string | undefined, roles: Role[]): boolean {
  if (!roleOrKey) return false;
  if (isSuperAdminRole(roleOrKey, roles)) return true;
  const norm = normalizeRoleKey(roleOrKey);
  if (norm === 'admin') return true;
  const roleObj = roles.find(
    (r) => r.id === roleOrKey || normalizeRoleKey(r.key) === norm
  );
  return roleObj ? normalizeRoleKey(roleObj.key) === 'admin' : false;
}

/**
 * Returns true when targetRole matches the authenticated caller's own assigned role.
 */
export function isCallerOwnRole(
  targetRole: Pick<Role, 'id' | 'key'>,
  caller: Pick<StoredUser, 'role' | 'role_id'>
): boolean {
  if (caller.role_id && targetRole.id === caller.role_id) return true;
  return normalizeRoleKey(targetRole.key) === normalizeRoleKey(caller.role);
}

/**
 * Merges incoming row updates into an existing collection by id.
 * Rows absent from incoming are always preserved (never performs whole-array replacement).
 */
export function mergeCollectionRowsById<T extends { id?: string }>(
  existing: T[],
  incoming: unknown[]
): T[] {
  const byId = new Map<string, T>();
  const order: string[] = [];
  const withoutId: T[] = [];

  for (const row of existing) {
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    if (id) {
      byId.set(id, row);
      order.push(id);
    } else {
      withoutId.push(row);
    }
  }

  for (const raw of incoming) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id) continue;
    const current = byId.get(id);
    if (current) {
      byId.set(id, { ...current, ...rec, id } as T);
    } else {
      byId.set(id, { ...rec, id } as T);
      order.unshift(id);
    }
  }

  return [...order.map((id) => byId.get(id)!), ...withoutId];
}

/**
 * Checks whether an email matches the optional ALLOWED_GOOGLE_DOMAIN env var.
 */
export function isAllowedGoogleDomain(email: string, rawDomainEnv?: string): boolean {
  const configured = (rawDomainEnv ?? process.env.ALLOWED_GOOGLE_DOMAIN ?? '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '');
  if (!configured) return false;
  const normalizedEmail = email.trim().toLowerCase();
  return normalizedEmail.endsWith(`@${configured}`);
}

/**
 * Enforces ALLOWED_GOOGLE_DOMAIN only when explicitly configured.
 * When unset/empty, returns true so pre-existing active user matching governs access.
 */
export function passesOptionalGoogleDomainRestriction(email: string, rawDomainEnv?: string): boolean {
  const configured = (rawDomainEnv ?? process.env.ALLOWED_GOOGLE_DOMAIN ?? '').trim();
  if (!configured) return true;
  return isAllowedGoogleDomain(email, configured);
}

/**
 * Returns only non-sensitive display settings safe for any authenticated user.
 */
export function filterPublicSettings(
  settings: AppSettings
): Pick<AppSettings, 'company_name' | 'logo_url' | 'ville' | 'daily_report_cutoff_hour' | 'enable_gps'> {
  return {
    company_name: settings.company_name,
    logo_url: settings.logo_url,
    ville: settings.ville,
    daily_report_cutoff_hour: settings.daily_report_cutoff_hour,
    enable_gps: settings.enable_gps,
  };
}

/**
 * Returns settings scoped to the caller's permissions.
 * Secrets/webhooks and session timeout are exposed only to manage_settings callers.
 */
export function filterSettingsForUser(
  settings: AppSettings,
  user: Pick<StoredUser, 'role'>,
  roles: Role[]
): Partial<AppSettings> {
  const can = (perm: PermissionKey) => hasPermission(user.role, perm, roles);
  if (can('manage_settings')) {
    return settings;
  }
  const canSeeCompanyDocSettings =
    can('manage_invoices') ||
    can('manage_quotes') ||
    can('manage_reminders') ||
    can('manage_payroll') ||
    can('view_reports_exports');
  if (canSeeCompanyDocSettings) {
    const { sheets_webhook_url: _wh, session_timeout_hours: _st, ...docSafeSettings } = settings;
    return docSafeSettings;
  }
  return filterPublicSettings(settings);
}

/**
 * Filters the ERP bootstrap snapshot strictly to the collections and records
 * the authenticated user's role is permitted to view.
 */
export function filterBootstrapForUser(
  snapshot: ErpBusinessState,
  user: Pick<StoredUser, 'role' | 'employee_id'>,
  roles: Role[]
): Partial<ErpBusinessState> {
  const can = (perm: PermissionKey) => hasPermission(user.role, perm, roles);
  const canSeeCompanyFinance =
    can('manage_invoices') || can('manage_quotes') || can('manage_reminders') || can('view_reports_exports');
  const canSeeExpenses = can('manage_expenses') || can('view_reports_exports');
  const canSeeEmployeesFull = can('manage_employees') || can('manage_payroll');
  const canSeePayrolls = can('manage_payroll') || can('view_reports_exports');
  const canSeeAllReports = can('manage_team_reports') || can('view_reports_exports');
  const canSeeAllClients =
    can('manage_clients') ||
    can('manage_projects') ||
    can('manage_contracts') ||
    can('manage_invoices') ||
    can('manage_quotes') ||
    can('manage_reminders');
  const canSeeAuditLogs = can('view_audit_log') || can('manage_settings') || can('manage_users');

  const ownEmployeeId = (user.employee_id || '').trim();

  // Role-scoped settings: non-admins never receive webhook URLs or admin-only configuration
  const settingsOut = filterSettingsForUser(snapshot.settings, user, roles) as AppSettings;

  const result: Partial<ErpBusinessState> = {
    settings: settingsOut,
    counters: can('manage_invoices') || can('manage_quotes') || can('manage_contracts')
      ? snapshot.counters
      : { invoice: 0, quote: 0, creditNote: 0, contract: 0 },
  };

  if (canSeeAuditLogs) {
    result.auditLogs = snapshot.auditLogs;
  }

  if (canSeeEmployeesFull) {
    result.employees = snapshot.employees;
    result.employeeHistory = snapshot.employeeHistory;
  } else if (can('manage_team_reports') || can('manage_projects') || can('manage_site_visits') || can('fill_daily_report')) {
    // Minimal non-salary employee directory (own record or active names for dropdowns/reports)
    result.employees = snapshot.employees
      .filter((e) => can('manage_team_reports') || can('manage_projects') || (ownEmployeeId !== '' && e.id === ownEmployeeId))
      .map((e) => ({
        ...e,
        date_naissance: '',
        salaire_brut_base: 0,
        salaire_net_base: 0,
        hourly_cost: 0,
        rib: '',
        cin: '',
        numero_cnss: '',
        adresse: '',
        telephone: '',
      }));
    result.employeeHistory = [];
  }

  if (canSeePayrolls) {
    result.payrolls = snapshot.payrolls;
  }

  if (canSeeAllClients) {
    result.clients = snapshot.clients;
  } else if (can('manage_site_visits')) {
    // Minimal client reference so field staff can log site visits without exposing tax IDs/contacts
    result.clients = snapshot.clients.map((c) => ({
      ...c,
      ice: '',
      if: '',
      rc: '',
      email: '',
      telephone: '',
      adresse: '',
      notes: '',
    }));
  }

  if (can('manage_projects') || can('manage_contracts') || can('view_reports_exports')) {
    result.projects = snapshot.projects;
  }

  if (can('manage_contracts') || can('cancel_pack') || can('view_reports_exports')) {
    result.contracts = snapshot.contracts;
  }

  if (canSeeCompanyFinance) {
    result.invoices = snapshot.invoices;
    result.payments = snapshot.payments;
    result.quotes = snapshot.quotes;
  }

  if (canSeeExpenses) {
    result.expenses = snapshot.expenses;
    result.expenseCategories = snapshot.expenseCategories;
  }

  if (canSeeAllReports) {
    result.dailyReports = snapshot.dailyReports;
    result.attendanceRecords = snapshot.attendanceRecords;
  } else if (can('fill_daily_report')) {
    result.dailyReports = ownEmployeeId
      ? snapshot.dailyReports.filter((r) => r.employee_id === ownEmployeeId)
      : [];
    result.attendanceRecords = ownEmployeeId
      ? snapshot.attendanceRecords.filter((a) => a.employee_id === ownEmployeeId)
      : [];
  }

  if (can('manage_team_reports') || can('manage_projects') || can('view_reports_exports')) {
    result.siteVisits = snapshot.siteVisits;
  } else if (can('manage_site_visits')) {
    result.siteVisits = ownEmployeeId
      ? snapshot.siteVisits.filter((v) => v.employee_id === ownEmployeeId)
      : [];
  }

  return result;
}

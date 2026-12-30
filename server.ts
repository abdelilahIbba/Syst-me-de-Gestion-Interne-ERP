/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_PERMISSION_KEYS,
  hasPermission,
  canDeleteRole,
  canDeleteUser,
  canDemoteSuperAdmin,
  findRole,
  normalizeRoleKey,
} from './src/utils/rbac.ts';
import {
  canDeleteClientSafely,
  canDeleteContractSafely,
  canDeleteProjectSafely,
} from './src/utils/clientDelete.ts';
import {
  buildMonthlyPayrollBatch,
  calculateInvoiceTotals,
  recalculatePayrollRecord,
  round2,
  sanitizeForSheet,
} from './src/utils/calculations.ts';
import { upsertGroupAttendanceBatch } from './src/utils/attendance.ts';
import type { GroupAttendanceEntry } from './src/utils/attendance.ts';
import {
  AccessRequest,
  AttendanceRecord,
  AuditLogEntry,
  Client,
  Contract,
  DailyReport,
  Employee,
  Expense,
  ExpenseCategory,
  Invoice,
  Payment,
  PaymentReminder,
  Payroll,
  PermissionKey,
  Project,
  Quote,
  Role,
  SiteVisit,
  User,
} from './src/types/index.ts';
import {
  COLLECTION_WRITE_PERMISSIONS,
  ErpBusinessState,
  PersistedDatabase,
  PersistedSession,
  StoredUser,
  createSeedDatabase,
  extractBusinessSnapshot,
  loadDatabaseFromDisk,
  resolveStorePath,
  saveDatabaseToDisk,
  validateExternalWebhookUrl,
} from './server/store.ts';
import { isPostgresConfigured } from './src/db/index.ts';
import {
  deleteSessionByTokenHashFromDb,
  deleteSessionsByUserIdFromDb,
  getSessionByTokenHashFromDb,
  linkExistingFirebaseUser,
  loadDatabaseFromPostgres,
  saveDatabaseToPostgres,
  saveSessionInDb,
} from './server/postgresStore.ts';
import {
  listClientsFromDb,
  getClientByIdFromDb,
  findDuplicateClientInDb,
  createClientWithAuditInDb,
  createClientsBatchWithAuditInDb,
  updateClientWithAuditInDb,
  deleteClientWithAuditInDb,
  countClientDependenciesInDb,
} from './server/repositories/clientsRepo.ts';
import {
  listEmployeesFromDb,
  listPayrollsFromDb,
  getPayrollByIdFromDb,
  upsertPayrollWithAuditInDb,
  upsertPayrollsBatchWithAuditInDb,
  validatePayrollWithExpenseAndAuditInDb,
  deletePayrollWithAuditInDb,
  listDailyReportsFromDb,
  getDailyReportByIdFromDb,
  upsertDailyReportWithAuditInDb,
  deleteDailyReportWithAuditInDb,
  listAttendanceFromDb,
  upsertAttendanceWithAuditInDb,
  upsertAttendanceBatchWithAuditInDb,
  deleteAttendanceWithAuditInDb,
  listSiteVisitsFromDb,
  getSiteVisitByIdFromDb,
  upsertSiteVisitWithAuditInDb,
  validateSiteVisitWithExpensesAndAuditInDb,
  deleteSiteVisitWithAuditInDb,
} from './server/repositories/hrTerrainRepo.ts';
import {
  getIdempotencyKeyInDb,
  upsertInvoiceWithAuditInDb,
  deleteInvoiceWithAuditInDb,
  upsertContractWithAuditInDb,
  upsertQuoteWithAuditInDb,
  deleteQuoteWithAuditInDb,
  convertQuoteToInvoiceTransactionInDb,
  recordPaymentTransactionInDb,
  deletePaymentWithInvoiceAndAuditInDb,
  runRecurringBillingTransactionInDb,
  listPaymentRemindersFromDb,
  createPaymentReminderWithAuditInDb,
  upsertPaymentReminderWithAuditInDb,
  deletePaymentReminderWithAuditInDb,
  upsertExpenseWithAuditInDb,
  deleteExpenseWithAuditInDb,
  listExpenseCategoriesFromDb,
  upsertExpenseCategoryWithAuditInDb,
  deleteExpenseCategoryWithAuditInDb,
  listEmployeeHistoryFromDb,
  validateDailyReportWithExpensesAndAuditInDb,
  validateSiteVisitWithIdempotentExpensesInDb,
  saveSettingsWithAuditInDb,
  listAuditLogsFilteredFromDb,
} from './server/repositories/automationRepo.ts';
import {
  computeServerInvoiceFields,
  computeServerQuoteFields,
  planQuoteAcceptanceToInvoice,
  planCreditNote,
  planPaymentReconciliation,
  planRecurringBillingBatch,
  computeOverdueReminders,
  buildExpensesFromSiteVisitValidation,
  buildExpensesFromDailyReportValidation,
  computeDashboardKpis,
} from './server/services/automationService.ts';
import { dispatchPaymentReminder } from './server/services/notificationService.ts';
import {
  resolveSafeUploadFile,
  resolveUploadsDir,
  saveUploadedFile,
} from './server/services/uploadService.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import {
  MAX_LOGIN_ATTEMPTS,
  LOCKOUT_DURATION_MS,
  RATE_LIMIT_CONFIG,
  PAYLOAD_LIMIT_CONFIG,
  createRateLimiter,
  withTimeout,
  isReceiptUrlWithinLimit,
  validateSyncPayloadLimits,
  applyOptionalPagination,
  evaluateAccountLock,
  validateSheetsWebhookUrlStrict,
  isSuperAdminRole,
  isAdminLevelRole,
  isCallerOwnRole,
  canActorGrantPermissions,
  passesOptionalGoogleDomainRestriction,
  filterPublicSettings,
  filterBootstrapForUser,
  mergeCollectionRowsById,
} from './server/security.ts';
import {
  MAX_ACCESS_REQUESTS,
  isValidBadgeColor,
  stripDangerousKeys,
  validateAccessRequestFields,
  validateAttendanceFields,
  validateClientFields,
  validateContractFields,
  validateDailyReportFields,
  validateEmployeeFields,
  validateExpenseFields,
  validateInvoiceFields,
  validatePaymentFields,
  validatePayrollFields,
  validateProjectFields,
  validateQuoteFields,
  validateSettingsPatch,
  validateSiteVisitFields,
  validateSyncCollectionRows,
} from './server/validation.ts';

const GENERIC_LOGIN_ERROR = 'Identifiants invalides.';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIN_PASSWORD_LENGTH = 8;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_PERMISSION_SET = new Set<string>(ALL_PERMISSION_KEYS);

// Session signing secret from env with ephemeral CSPRNG fallback (dev/test only; required in production)
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://abdelilahibba.github.io',
  'http://localhost:8085',
  'http://localhost:9000',
];

export const REQUIRED_PRODUCTION_ENV_VARS = [
  'SQL_HOST',
  'SQL_USER',
  'SQL_PASSWORD',
  'SQL_DB_NAME',
] as const;

export function getAllowedOrigins(rawEnv?: string): string[] {
  const source = rawEnv !== undefined ? rawEnv : process.env.ALLOWED_ORIGINS;
  if (!source || !source.trim()) {
    return [...DEFAULT_ALLOWED_ORIGINS];
  }
  return source
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => Boolean(o) && o !== '*');
}

export function getMissingProductionEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return REQUIRED_PRODUCTION_ENV_VARS.filter((name) => !env[name] || !String(env[name]).trim());
}

export function validateProductionEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  const missing = getMissingProductionEnv(env);
  if (missing.length > 0) {
    throw new Error(`Missing required production environment variables: ${missing.join(', ')}`);
  }
}

interface SessionRecord {
  userId: string;
  role: string;
  tokenHash: string;
  expiresAt: number;
}

interface AuthenticatedRequest extends Request {
  auth?: {
    user: StoredUser;
    tokenId: string;
    token: string;
  };
}

// --- Password Hashing (scrypt + per-user salt + timing-safe compare) ---
export function hashPassword(plainPassword: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plainPassword, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(plainPassword: string, storedHash?: string): boolean {
  if (!plainPassword || !storedHash) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(plainPassword, salt, keyBuf.length);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

// --- Signed Session Tokens (HMAC-SHA256 + persistent session store) ---
function hashSessionTokenId(tokenId: string): string {
  return crypto.createHash('sha256').update(tokenId).digest('hex');
}

function restoreSessionsFromDb(sessions?: PersistedSession[]): Map<string, SessionRecord> {
  const map = new Map<string, SessionRecord>();
  const now = Date.now();
  for (const s of sessions || []) {
    if (s && s.tokenHash && s.userId && s.expiresAt > now) {
      map.set(s.tokenHash, {
        userId: s.userId,
        role: s.role || 'employe',
        tokenHash: s.tokenHash,
        expiresAt: s.expiresAt,
      });
    }
  }
  return map;
}

function signTokenPayload(payloadB64: string): string {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
}

async function issueSessionToken(
  userId: string,
  role = 'employe'
): Promise<{ token: string; tokenId: string; expiresAt: number }> {
  const tokenId = crypto.randomUUID();
  const tokenHash = hashSessionTokenId(tokenId);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payloadB64 = Buffer.from(JSON.stringify({ uid: userId, tid: tokenId, exp: expiresAt })).toString('base64url');
  const sig = signTokenPayload(payloadB64);

  activeSessions.set(tokenHash, { userId, role, tokenHash, expiresAt });
  const persisted: PersistedSession = {
    tokenHash,
    userId,
    role,
    expiresAt,
    createdAt: new Date().toISOString(),
  };
  const now = Date.now();
  db.sessions = [
    ...(db.sessions || []).filter((s) => s.expiresAt > now && s.tokenHash !== tokenHash),
    persisted,
  ];
  if (usePostgres && !persistOverride) {
    await saveSessionInDb(persisted);
  } else if (!usePostgres && !persistOverride) {
    saveDatabaseToDisk(currentStorePath, db);
  }
  return { token: `${payloadB64}.${sig}`, tokenId, expiresAt };
}

async function deleteSessionByHash(tokenHash: string): Promise<void> {
  activeSessions.delete(tokenHash);
  db.sessions = (db.sessions || []).filter((s) => s.tokenHash !== tokenHash);
  if (usePostgres && !persistOverride) {
    await deleteSessionByTokenHashFromDb(tokenHash).catch(() => undefined);
  } else if (!usePostgres && !persistOverride) {
    try {
      saveDatabaseToDisk(currentStorePath, db);
    } catch {
      // ignore disk cleanup error on expired session
    }
  }
}

async function verifySessionToken(token: string): Promise<SessionRecord | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = signTokenPayload(payloadB64);
  const sigBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      uid?: string;
      tid?: string;
      exp?: number;
    };
    if (!payload.uid || !payload.tid || typeof payload.exp !== 'number') return null;
    const tokenHash = hashSessionTokenId(payload.tid);
    if (Date.now() > payload.exp) {
      await deleteSessionByHash(tokenHash);
      return null;
    }

    let session = activeSessions.get(tokenHash);
    if (!session && usePostgres && !persistOverride) {
      const fromDb = await getSessionByTokenHashFromDb(tokenHash).catch(() => null);
      if (fromDb && fromDb.expiresAt > Date.now()) {
        session = {
          userId: fromDb.userId,
          role: fromDb.role,
          tokenHash: fromDb.tokenHash,
          expiresAt: fromDb.expiresAt,
        };
        activeSessions.set(tokenHash, session);
      }
    }
    if (!session || session.userId !== payload.uid || Date.now() > session.expiresAt) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

async function revokeUserSessions(userId: string): Promise<void> {
  for (const [tokenHash, session] of activeSessions.entries()) {
    if (session.userId === userId) {
      activeSessions.delete(tokenHash);
    }
  }
  db.sessions = (db.sessions || []).filter((s) => s.userId !== userId);
  if (usePostgres && !persistOverride) {
    await deleteSessionsByUserIdFromDb(userId).catch(() => undefined);
  } else if (!usePostgres && !persistOverride) {
    try {
      saveDatabaseToDisk(currentStorePath, db);
    } catch {
      // ignore
    }
  }
}

function sanitizeUser(user: StoredUser): User {
  const { passwordHash: _passwordHash, firebase_uid: _firebaseUid, ...safeUser } = user;
  return { ...safeUser };
}

function getEnvAdminPassword(): string {
  return (process.env.ADMIN_PASSWORD || '').trim();
}

function getEnvAdminPasswordHash(): string | undefined {
  const envPass = getEnvAdminPassword();
  return envPass ? hashPassword(envPass) : undefined;
}

// --- Persistent Backend Store (Cloud SQL PostgreSQL in prod/dev runtime, isolated file store for non-production offline tests only) ---
let usePostgres = isPostgresConfigured() || process.env.NODE_ENV === 'production';
let pgInitialized = false;
let pgInitPromise: Promise<void> | null = null;
let pgWriteQueue: Promise<void> = Promise.resolve();
let currentStorePath = resolveStorePath();
let db: PersistedDatabase =
  usePostgres || process.env.NODE_ENV === 'production'
    ? createSeedDatabase(getEnvAdminPasswordHash())
    : loadDatabaseFromDisk(currentStorePath, getEnvAdminPasswordHash());
let activeSessions = restoreSessionsFromDb(db.sessions);

async function ensurePostgresLoaded(): Promise<void> {
  if (!usePostgres || pgInitialized) return;
  if (!pgInitPromise) {
    pgInitPromise = (async () => {
      try {
        db = await loadDatabaseFromPostgres(getEnvAdminPasswordHash());
        activeSessions = restoreSessionsFromDb(db.sessions);
        pgInitialized = true;
      } catch (err) {
        pgInitPromise = null;
        throw err;
      }
    })();
  }
  await pgInitPromise;
}

const GENERIC_PERSIST_ERROR = 'Erreur interne lors de l’enregistrement des données.';

type PersistOverride = (snapshot: PersistedDatabase) => Promise<void> | void;
let persistOverride: PersistOverride | null = null;

export function setPersistOverrideForTests(fn: PersistOverride | null): void {
  persistOverride = fn;
}

function sanitizeServerErrorName(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' && code ? `${err.name} (${code})` : err.name;
  }
  return 'PersistenceError';
}

async function persistDb(): Promise<void> {
  const previousUpdatedAt = db.updatedAt;
  db.updatedAt = new Date().toISOString();
  if (persistOverride) {
    const snapshot = JSON.parse(JSON.stringify(db)) as PersistedDatabase;
    try {
      await persistOverride(snapshot);
    } catch (err) {
      db.updatedAt = previousUpdatedAt;
      console.error(`[DEVNAPP Server] Persistence failed: ${sanitizeServerErrorName(err)}`);
      throw new Error(GENERIC_PERSIST_ERROR);
    }
    return;
  }
  if (usePostgres) {
    const snapshot = JSON.parse(JSON.stringify(db)) as PersistedDatabase;
    const writeTask = pgWriteQueue.then(() => saveDatabaseToPostgres(snapshot));
    pgWriteQueue = writeTask.catch(() => undefined);
    try {
      await writeTask;
    } catch (err) {
      db.updatedAt = previousUpdatedAt;
      console.error(`[DEVNAPP Server] Failed to persist state to PostgreSQL: ${sanitizeServerErrorName(err)}`);
      throw new Error(GENERIC_PERSIST_ERROR);
    }
    return;
  }
  try {
    saveDatabaseToDisk(currentStorePath, db);
  } catch (err) {
    db.updatedAt = previousUpdatedAt;
    console.error(`[DEVNAPP Server] Failed to persist state to disk: ${sanitizeServerErrorName(err)}`);
    throw new Error(GENERIC_PERSIST_ERROR);
  }
}

async function persistOrRespondError(res: Response, rollback?: () => void): Promise<boolean> {
  try {
    await persistDb();
    return true;
  } catch {
    if (rollback) rollback();
    res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    return false;
  }
}

async function runDrizzleMutationOrRespondError(
  res: Response,
  pgWork: () => Promise<void>,
  rollback?: () => void
): Promise<boolean> {
  if (persistOverride || !usePostgres) {
    return persistOrRespondError(res, rollback);
  }
  const previousUpdatedAt = db.updatedAt;
  db.updatedAt = new Date().toISOString();
  const writeTask = pgWriteQueue.then(() => pgWork());
  pgWriteQueue = writeTask.catch(() => undefined);
  try {
    await writeTask;
    return true;
  } catch (err) {
    db.updatedAt = previousUpdatedAt;
    if (rollback) rollback();
    console.error(`[DEVNAPP Server] Targeted Drizzle mutation failed: ${sanitizeServerErrorName(err)}`);
    res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    return false;
  }
}

function canMutateClient(user: { role: string; employee_id?: string }, client: Client): boolean {
  const roleKey = String(user.role || '').toLowerCase();
  if (roleKey === 'super_admin' || roleKey === 'admin') return true;
  if (roleKey === 'commercial') {
    if (!client.commercial_id || !client.commercial_id.trim()) return true;
    return Boolean(user.employee_id) && client.commercial_id === user.employee_id;
  }
  return true;
}

export function getStorePath(): string {
  return currentStorePath;
}

export function getDbUsers(): User[] {
  return db.users.map(sanitizeUser);
}

export function getDbRoles(): Role[] {
  return db.roles.map((r) => ({ ...r, permissions: [...r.permissions] }));
}

export function resetServerState(options?: { storePath?: string }) {
  persistOverride = null;
  if (options?.storePath) {
    usePostgres = false;
    pgInitialized = false;
    pgInitPromise = null;
    currentStorePath = resolveStorePath(options.storePath);
  }
  db = createSeedDatabase(getEnvAdminPasswordHash());
  activeSessions = new Map<string, SessionRecord>();
  if (usePostgres) {
    void persistDb().catch(() => undefined);
  } else {
    saveDatabaseToDisk(currentStorePath, db);
  }
}

export function reloadServerStateFromDisk(storePath?: string) {
  usePostgres = false;
  pgInitialized = false;
  pgInitPromise = null;
  if (storePath) {
    currentStorePath = resolveStorePath(storePath);
  }
  db = loadDatabaseFromDisk(currentStorePath, getEnvAdminPasswordHash());
  activeSessions = restoreSessionsFromDb(db.sessions);
}

function getPrimarySuperAdmin(): StoredUser | undefined {
  return db.users.find((u) => normalizeRoleKey(u.role) === 'super_admin' && u.active);
}

function isSetupNeeded(): boolean {
  if (getEnvAdminPassword()) return false;
  if (db.adminBootstrapped) return false;
  const superAdmin = getPrimarySuperAdmin();
  return !superAdmin?.passwordHash;
}

function extractBearerToken(req: Request): string {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return '';
  return authHeader.slice(7).trim();
}

/**
 * Require a verified server-side session token (HMAC-SHA256 Bearer session OR Firebase ID token).
 * Client-supplied role/user headers are never trusted.
 */
export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  const token = extractBearerToken(req);
  if (!token || token.length > PAYLOAD_LIMIT_CONFIG.maxIdTokenLength) {
    return res.status(401).json({
      success: false,
      error: 'Authentification requise : session invalide ou expirée.',
    });
  }

  // 1) Try local HMAC-SHA256 session token
  const session = await verifySessionToken(token);
  if (session) {
    const user = db.users.find((u) => u.id === session.userId);
    if (!user || !user.active) {
      await deleteSessionByHash(session.tokenHash);
      return res.status(401).json({
        success: false,
        error: 'Session révoquée ou compte suspendu.',
      });
    }
    (req as AuthenticatedRequest).auth = { user, tokenId: session.tokenHash, token };
    return next();
  }

  // 2) Try Firebase Auth Google ID token (only valid when token has 3 JWT segments)
  if (token.split('.').length === 3) {
    try {
      const decoded = await withTimeout(
        adminAuth.verifyIdToken(token),
        PAYLOAD_LIMIT_CONFIG.firebaseVerifyTimeoutMs
      );
      if (
        decoded.email &&
        decoded.email_verified === true &&
        passesOptionalGoogleDomainRestriction(decoded.email)
      ) {
        let user = db.users.find((u) => u.email.toLowerCase() === decoded.email!.toLowerCase());
        if (!user && usePostgres) {
          const linked = await linkExistingFirebaseUser(decoded.uid, decoded.email);
          if (linked) {
            user = linked;
            db.users.push(user);
          }
        }
        if (user && user.active) {
          (req as AuthenticatedRequest).auth = { user, tokenId: `fb:${decoded.uid}`, token };
          return next();
        }
      }
    } catch {
      // Fall through to 401
    }
  }

  return res.status(401).json({
    success: false,
    error: 'Authentification requise : session invalide ou expirée.',
  });
};

/**
 * Enforce Role-Based Access Control (RBAC) server-side based strictly on the authenticated user's role.
 */
export const enforcePermission = (...requiredPermissions: PermissionKey[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    requireAuth(req, res, () => {
      const auth = (req as AuthenticatedRequest).auth!;
      const allowed = requiredPermissions.some((perm) =>
        hasPermission(auth.user.role, perm, db.roles)
      );
      if (!allowed) {
        return res.status(403).json({
          success: false,
          error: `Accès refusé : le rôle "${auth.user.role}" ne dispose pas des droits requis (${requiredPermissions.join(' ou ')}).`,
          requiredPermissions,
          role: auth.user.role,
        });
      }
      next();
    });
  };
};

/**
 * Restrict access strictly to admin or super_admin roles.
 */
const requireAdminLevel = (req: Request, res: Response, next: NextFunction) => {
  requireAuth(req, res, () => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (!isAdminLevelRole(auth.user.role, db.roles)) {
      return res.status(403).json({
        success: false,
        error: 'Accès refusé : réservé aux administrateurs et Super Admin.',
      });
    }
    next();
  });
};

function appendServerAudit(
  actor: { id: string; name: string },
  action: AuditLogEntry['action'],
  table: string,
  recordId: string,
  ancien: Record<string, unknown> | null,
  nouveau: Record<string, unknown> | null,
  ip: string
): AuditLogEntry {
  const entry: AuditLogEntry = {
    id: generateNextId('LOG'),
    horodatage: new Date().toISOString().replace('T', ' ').slice(0, 19),
    user_id: actor.id,
    user_name: actor.name,
    action,
    table,
    enregistrement_id: recordId,
    ancien,
    nouveau,
    ip: ip || 'server',
  };
  db.auditLogs = [entry, ...db.auditLogs].slice(0, PAYLOAD_LIMIT_CONFIG.maxAuditLogsStored);
  return entry;
}

function sanitizePermissions(input: unknown): PermissionKey[] | null {
  if (!Array.isArray(input)) return null;
  const filtered = Array.from(
    new Set(
      input.filter(
        (p): p is PermissionKey => typeof p === 'string' && VALID_PERMISSION_SET.has(p)
      )
    )
  );
  if (filtered.length !== input.length) return null;
  return filtered;
}

function generateNextId(prefix: string, _existingIds?: string[]): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

export async function createExpressApp() {
  validateProductionEnv();
  const app = express();
  app.disable('x-powered-by');
  const isProdRuntime = process.env.NODE_ENV === 'production';
  const hasExplicitOrigins = Boolean((process.env.ALLOWED_ORIGINS || '').trim());
  const runtimeOrigins =
    isProdRuntime && !hasExplicitOrigins
      ? getAllowedOrigins().filter((o) => !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o))
      : getAllowedOrigins();
  const allowedOrigins = new Set(runtimeOrigins);
  const rawTrustProxy = (process.env.TRUST_PROXY || '').trim();
  if (rawTrustProxy) {
    const parsedHops = Number(rawTrustProxy);
    if (Number.isInteger(parsedHops) && parsedHops >= 0 && parsedHops <= 5) {
      app.set('trust proxy', parsedHops);
    } else if (rawTrustProxy === 'loopback' || rawTrustProxy === 'linklocal' || rawTrustProxy === 'uniquelocal') {
      app.set('trust proxy', rawTrustProxy);
    }
  }

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, false);
        const normalized = origin.trim().replace(/\/+$/, '');
        if (allowedOrigins.has(normalized)) {
          return callback(null, normalized);
        }
        return callback(null, false);
      },
      credentials: false,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type'],
    })
  );

  // Safe baseline security headers (omit X-Frame-Options so preview iframe stays functional)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (
      process.env.NODE_ENV === 'production' &&
      (req.secure || req.headers['x-forwarded-proto'] === 'https')
    ) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Prevent browsers/proxies from caching sensitive API responses or auth payloads
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const userOrIpKey = (req: Request) => (req as AuthenticatedRequest).auth?.user.id || req.ip || 'unknown';

  const healthLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.health,
  });
  const apiGeneralLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.apiGeneral,
  });
  const bootstrapStatusLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.bootstrapStatus,
  });
  const loginIpLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.loginIp,
    message: 'Trop de tentatives de connexion. Réessayez dans quelques minutes.',
  });
  const loginEmailLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.loginEmail,
    keyGenerator: (req) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      return `${req.ip || 'unknown'}:${email.slice(0, PAYLOAD_LIMIT_CONFIG.maxEmailLength)}`;
    },
    message: 'Trop de tentatives de connexion pour ce compte. Réessayez dans quelques minutes.',
  });
  const firebaseLoginLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.firebaseLogin,
    message: 'Trop de tentatives de connexion Google. Réessayez dans quelques minutes.',
  });
  const setupLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.setup,
    message: 'Trop de tentatives de configuration initiale. Réessayez plus tard.',
  });
  const erpBootstrapIpLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.erpBootstrapIp,
    message: 'Trop de chargements initiaux depuis cette adresse. Veuillez patienter.',
  });
  const erpBootstrapUserLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.erpBootstrapUser,
    keyGenerator: userOrIpKey,
    message: 'Trop de chargements initiaux demandés. Veuillez patienter.',
  });
  const erpSyncIpLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.erpSyncIp,
    message: 'Trop de synchronisations depuis cette adresse. Veuillez patienter.',
  });
  const erpSyncUserLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.erpSyncUser,
    keyGenerator: userOrIpKey,
    message: 'Trop de synchronisations demandées. Veuillez patienter quelques secondes.',
  });
  const sheetsSyncIpLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.sheetsSyncIp,
    message: 'Trop de synchronisations externes depuis cette adresse. Veuillez patienter.',
  });
  const sheetsSyncUserLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.sheetsSyncUser,
    keyGenerator: userOrIpKey,
    message: 'Trop de synchronisations demandées. Veuillez patienter.',
  });
  const auditLogAppendLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.auditLogAppendUser,
    keyGenerator: userOrIpKey,
    message: 'Trop d’événements d’audit envoyés. Veuillez patienter.',
  });
  const passwordResetLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.passwordResetUser,
    keyGenerator: userOrIpKey,
    message: 'Trop de réinitialisations de mot de passe. Veuillez patienter.',
  });
  const userWriteLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.userWriteUser,
    keyGenerator: userOrIpKey,
    message: 'Trop de modifications de comptes utilisateurs. Veuillez patienter.',
  });
  const workflowActionLimiter = createRateLimiter({
    ...RATE_LIMIT_CONFIG.workflowActionUser,
    keyGenerator: userOrIpKey,
    message: 'Trop d’actions sensibles demandées. Veuillez patienter.',
  });

  // Rate limit before parsing JSON bodies so flooded requests fail fast
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') return healthLimiter(req, res, next);
    return apiGeneralLimiter(req, res, next);
  });

  // Lazily load PostgreSQL state on first API request (never runs startup probe on module import)
  app.use('/api', async (req, res, next) => {
    if (req.path === '/health' || !usePostgres || pgInitialized) {
      return next();
    }
    try {
      await ensurePostgresLoaded();
      next();
    } catch (error) {
      console.error(`[DEVNAPP Server] Database initialization failed: ${sanitizeServerErrorName(error)}`);
      res.status(503).json({
        success: false,
        error: 'Base de données temporairement indisponible.',
      });
    }
  });

  // Route-scoped JSON payload limits; authenticate before buffering large sync or receipt bodies
  const jsonDefault = express.json({ limit: PAYLOAD_LIMIT_CONFIG.defaultJson });
  const jsonSiteVisit = express.json({ limit: PAYLOAD_LIMIT_CONFIG.siteVisitJson });
  const jsonUpload = express.json({ limit: '4mb' });
  const jsonSync = express.json({ limit: PAYLOAD_LIMIT_CONFIG.syncJson });

  app.use('/api/erp/sync', erpSyncIpLimiter, requireAuth, erpSyncUserLimiter, jsonSync);
  app.use('/api/site-visits', requireAuth, jsonSiteVisit);
  app.use('/api/uploads', requireAuth, jsonUpload);
  app.use('/api', jsonDefault);

  // Safe JSON parsing / payload-size error responses (no internal parser stacks)
  app.use((err: { type?: string; status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (!err) return next();
    if (err.type === 'entity.too.large' || err.status === 413) {
      return res.status(413).json({
        success: false,
        error: 'Charge utile trop volumineuse.',
      });
    }
    if (err.type === 'entity.parse.failed' || err.status === 400) {
      return res.status(400).json({
        success: false,
        error: 'Format JSON invalide.',
      });
    }
    return next(err);
  });

  // Track in-flight Google Sheets webhook syncs to prevent concurrent duplicate outbound floods
  const inFlightSheetsSync = new Set<string>();

  // Health check endpoint (minimal metadata in production)
  app.get('/api/health', (_req, res) => {
    const payload: Record<string, string> = {
      status: 'ok',
      time: new Date().toISOString(),
    };
    if (process.env.NODE_ENV !== 'production') {
      payload.storage = usePostgres ? 'postgresql-cloudsql' : 'file-json';
      payload.updatedAt = db.updatedAt;
    }
    res.json(payload);
  });

  // --- FIRST-RUN ADMIN BOOTSTRAP ---
  const isRuntimeSetupAllowed = (): boolean => {
    if (process.env.NODE_ENV !== 'production') return true;
    return process.env.ALLOW_RUNTIME_ADMIN_SETUP === 'true' || Boolean((process.env.SETUP_TOKEN || '').trim());
  };

  app.get('/api/auth/bootstrap-status', bootstrapStatusLimiter, (_req, res) => {
    res.json({
      success: true,
      needsSetup: isSetupNeeded() && isRuntimeSetupAllowed(),
    });
  });

  app.post('/api/auth/setup', setupLimiter, async (req, res) => {
    if (!isSetupNeeded() || !isRuntimeSetupAllowed()) {
      return res.status(403).json({
        success: false,
        error: 'La configuration initiale est déjà verrouillée.',
      });
    }

    const expectedSetupToken = (process.env.SETUP_TOKEN || '').trim();
    if (process.env.NODE_ENV === 'production' && expectedSetupToken) {
      const provided =
        typeof req.headers['x-setup-token'] === 'string'
          ? req.headers['x-setup-token'].trim()
          : typeof req.body?.setupToken === 'string'
            ? req.body.setupToken.trim()
            : '';
      const a = Buffer.from(provided);
      const b = Buffer.from(expectedSetupToken);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({
          success: false,
          error: 'Jeton de configuration initiale invalide.',
        });
      }
    }

    const { password, confirmPassword } = req.body || {};
    if (
      typeof password !== 'string' ||
      password.length < MIN_PASSWORD_LENGTH ||
      password.length > PAYLOAD_LIMIT_CONFIG.maxPasswordLength
    ) {
      return res.status(400).json({
        success: false,
        error: `Le mot de passe administrateur doit contenir entre ${MIN_PASSWORD_LENGTH} et ${PAYLOAD_LIMIT_CONFIG.maxPasswordLength} caractères.`,
      });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({
        success: false,
        error: 'Les mots de passe ne correspondent pas.',
      });
    }

    const superAdmin = getPrimarySuperAdmin();
    if (!superAdmin) {
      return res.status(500).json({
        success: false,
        error: 'Compte Super Admin introuvable.',
      });
    }

    const prevAdmin = { ...superAdmin };
    const prevBootstrapped = db.adminBootstrapped;
    superAdmin.passwordHash = hashPassword(password);
    superAdmin.failed_attempts = 0;
    superAdmin.locked_until = null;
    superAdmin.must_change_password = false;
    superAdmin.last_login = new Date().toISOString().replace('T', ' ').slice(0, 16);
    db.adminBootstrapped = true;
    const saved = await persistOrRespondError(res, () => {
      Object.assign(superAdmin, prevAdmin);
      db.adminBootstrapped = prevBootstrapped;
    });
    if (!saved) return;

    const { token, expiresAt } = await issueSessionToken(superAdmin.id, superAdmin.role);
    const userRole = findRole(superAdmin.role_id || superAdmin.role, db.roles);

    return res.status(200).json({
      success: true,
      token,
      expiresAt,
      user: sanitizeUser(superAdmin),
      role: userRole,
      permissions: userRole ? userRole.permissions : [],
    });
  });

  // --- AUTHENTICATION & SESSION ---
  app.post('/api/auth/login', loginIpLimiter, loginEmailLimiter, async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ success: false, error: 'Email et mot de passe obligatoires.' });
    }
    if (
      email.trim().length > PAYLOAD_LIMIT_CONFIG.maxEmailLength ||
      password.length > PAYLOAD_LIMIT_CONFIG.maxPasswordLength
    ) {
      return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
    }

    const user = db.users.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
    if (!user || !user.active) {
      return res.status(401).json({ success: false, error: 'Identifiants invalides.' });
    }

    const lockState = evaluateAccountLock(user);
    if (lockState.expired) {
      const prevFailed = user.failed_attempts;
      const prevLocked = user.locked_until;
      user.failed_attempts = 0;
      user.locked_until = null;
      const saved = await persistOrRespondError(res, () => {
        user.failed_attempts = prevFailed;
        user.locked_until = prevLocked;
      });
      if (!saved) return;
    } else if (lockState.locked) {
      return res.status(429).json({
        success: false,
        error: 'Compte temporairement verrouillé après plusieurs tentatives échouées. Réessayez plus tard.',
      });
    }

    const envAdminPass = getEnvAdminPassword();
    const isEnvSuperAdminMatch =
      Boolean(envAdminPass) &&
      normalizeRoleKey(user.role) === 'super_admin' &&
      password.length === envAdminPass.length &&
      crypto.timingSafeEqual(Buffer.from(password), Buffer.from(envAdminPass));

    const validPassword = isEnvSuperAdminMatch || verifyPassword(password, user.passwordHash);
    if (!validPassword) {
      const prevFailed = user.failed_attempts;
      const prevLocked = user.locked_until;
      user.failed_attempts += 1;
      if (user.failed_attempts >= MAX_LOGIN_ATTEMPTS) {
        user.locked_until = new Date(Date.now() + LOCKOUT_DURATION_MS).toISOString();
      }
      const saved = await persistOrRespondError(res, () => {
        user.failed_attempts = prevFailed;
        user.locked_until = prevLocked;
      });
      if (!saved) return;
      return res.status(401).json({
        success: false,
        error: 'Identifiants invalides.',
      });
    }

    const prevFailed = user.failed_attempts;
    const prevLocked = user.locked_until;
    const prevLastLogin = user.last_login;
    user.failed_attempts = 0;
    user.locked_until = null;
    user.last_login = new Date().toISOString().replace('T', ' ').slice(0, 16);
    const saved = await persistOrRespondError(res, () => {
      user.failed_attempts = prevFailed;
      user.locked_until = prevLocked;
      user.last_login = prevLastLogin;
    });
    if (!saved) return;

    const { token, expiresAt } = await issueSessionToken(user.id, user.role);
    const userRole = findRole(user.role_id || user.role, db.roles);

    return res.json({
      success: true,
      token,
      expiresAt,
      user: sanitizeUser(user),
      role: userRole,
      permissions: userRole ? userRole.permissions : [],
    });
  });

  app.post('/api/auth/firebase', firebaseLoginLimiter, async (req, res) => {
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    if (!idToken) {
      return res.status(400).json({ success: false, error: 'Jeton Firebase manquant.' });
    }
    if (idToken.length > PAYLOAD_LIMIT_CONFIG.maxIdTokenLength) {
      return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
    }
    try {
      const decoded = await withTimeout(
        adminAuth.verifyIdToken(idToken),
        PAYLOAD_LIMIT_CONFIG.firebaseVerifyTimeoutMs
      );
      if (
        !decoded.email ||
        decoded.email_verified !== true ||
        !passesOptionalGoogleDomainRestriction(decoded.email)
      ) {
        return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
      }

      const normalizedEmail = decoded.email.trim().toLowerCase();
      const linkedUser = usePostgres
        ? await linkExistingFirebaseUser(decoded.uid, normalizedEmail)
        : db.users.find((u) => u.firebase_uid === decoded.uid || u.email.toLowerCase() === normalizedEmail) || null;

      if (linkedUser) {
        if (!linkedUser.active) {
          return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
        }

        const existingIdx = db.users.findIndex((u) => u.id === linkedUser.id);
        const prevUser = existingIdx >= 0 ? { ...db.users[existingIdx] } : null;
        const updatedUser: StoredUser = {
          ...linkedUser,
          firebase_uid: linkedUser.firebase_uid || decoded.uid,
          last_login: new Date().toISOString().replace('T', ' ').slice(0, 16),
        };
        if (existingIdx >= 0) db.users[existingIdx] = updatedUser;
        else db.users.push(updatedUser);

        const saved = await persistOrRespondError(res, () => {
          if (existingIdx >= 0 && prevUser) db.users[existingIdx] = prevUser;
          else db.users = db.users.filter((u) => u.id !== updatedUser.id);
        });
        if (!saved) return;

        const { token, expiresAt } = await issueSessionToken(linkedUser.id, linkedUser.role);
        const userRole = findRole(linkedUser.role_id || linkedUser.role, db.roles);
        return res.json({
          success: true,
          token,
          expiresAt,
          user: sanitizeUser(linkedUser),
          role: userRole,
          permissions: userRole ? userRole.permissions : [],
        });
      }

      // Check if email exists in db.users as a suspended/inactive account (keep uniform 401)
      const inactiveMatch = db.users.find((u) => u.email.toLowerCase() === normalizedEmail);
      if (inactiveMatch && !inactiveMatch.active) {
        return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
      }

      // Unknown verified Google user -> keep strictly out of the ERP and place on Admin/Super Admin waitlist
      if (!Array.isArray(db.accessRequests)) db.accessRequests = [];
      const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
      const displayName = (
        typeof decoded.name === 'string' && decoded.name.trim()
          ? decoded.name.trim()
          : normalizedEmail.split('@')[0]
      ).slice(0, 120);

      const existingReqIdx = db.accessRequests.findIndex(
        (r) => r.firebase_uid === decoded.uid || r.email.toLowerCase() === normalizedEmail
      );

      if (existingReqIdx >= 0) {
        const prevReq = { ...db.accessRequests[existingReqIdx] };
        const prevAuditLogs = db.auditLogs;
        const nextStatus = prevReq.status === 'rejected' ? 'rejected' : 'pending';
        db.accessRequests[existingReqIdx] = {
          ...prevReq,
          firebase_uid: decoded.uid,
          email: normalizedEmail,
          name: prevReq.name || displayName,
          status: nextStatus,
          attempt_count: (Number(prevReq.attempt_count) || 1) + 1,
          last_attempt_at: nowIso,
        };
        const saved = await persistOrRespondError(res, () => {
          db.accessRequests[existingReqIdx] = prevReq;
          db.auditLogs = prevAuditLogs;
        });
        if (!saved) return;

        if (nextStatus === 'rejected') {
          return res.status(403).json({
            success: false,
            status: 'waitlist_rejected',
            error: 'Votre demande d’accès Google a été refusée par un administrateur.',
          });
        }
        return res.status(403).json({
          success: false,
          status: 'waitlist_pending',
          error: 'Votre compte est en liste d’attente. Un Admin ou Super Admin doit confirmer votre accès.',
        });
      }

      if (db.accessRequests.length >= MAX_ACCESS_REQUESTS) {
        return res.status(429).json({
          success: false,
          error: 'La liste d’attente est temporairement pleine. Contactez un administrateur.',
        });
      }

      const newRequest: AccessRequest = {
        id: generateNextId('REQ'),
        firebase_uid: decoded.uid,
        email: normalizedEmail,
        name: displayName,
        status: 'pending',
        notes: '',
        attempt_count: 1,
        requested_at: nowIso,
        last_attempt_at: nowIso,
      };
      const prevAuditLogs = db.auditLogs;
      db.accessRequests = [newRequest, ...db.accessRequests];
      appendServerAudit(
        { id: newRequest.id, name: displayName },
        'créer',
        'AccessRequests',
        newRequest.id,
        null,
        { email: newRequest.email, name: newRequest.name, status: 'pending', provider: 'google' },
        req.ip || 'server'
      );
      const saved = await persistOrRespondError(res, () => {
        db.accessRequests = db.accessRequests.filter((r) => r.id !== newRequest.id);
        db.auditLogs = prevAuditLogs;
      });
      if (!saved) return;

      return res.status(403).json({
        success: false,
        status: 'waitlist_pending',
        error: 'Votre demande d’accès a été ajoutée à la liste d’attente. Un Admin ou Super Admin doit confirmer votre compte.',
      });
    } catch (error) {
      const code = (error as { code?: string; message?: string })?.code || 'verify_failed';
      console.error(`[DEVNAPP Auth] Firebase ID token verification failed (${code}).`);
      return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (!auth.tokenId.startsWith('fb:')) {
      await deleteSessionByHash(auth.tokenId);
    }
    res.json({ success: true });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const userRole = findRole(auth.user.role_id || auth.user.role, db.roles);
    res.json({
      success: true,
      user: sanitizeUser(auth.user),
      role: userRole,
      permissions: userRole ? userRole.permissions : [],
    });
  });

  // --- ERP BOOTSTRAP & ATOMIC SYNC API ---
  app.get('/api/erp/bootstrap', erpBootstrapIpLimiter, requireAuth, erpBootstrapUserLimiter, (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    res.json({
      success: true,
      data: filterBootstrapForUser(extractBusinessSnapshot(db), auth.user, db.roles),
      updatedAt: db.updatedAt,
    });
  });

  app.put('/api/erp/sync', requireAuth, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const payload = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ success: false, error: 'Charge utile de synchronisation invalide.' });
    }
    const batchCheck = validateSyncPayloadLimits(payload as Record<string, unknown>);
    if (!batchCheck.valid) {
      return res.status(400).json({ success: false, error: batchCheck.error });
    }

    if ('auditLogs' in payload) {
      return res.status(403).json({
        success: false,
        error: 'Le journal d’audit est en lecture seule et ne peut pas être remplacé depuis le client.',
      });
    }

    const keys = Object.keys(payload) as Array<keyof typeof COLLECTION_WRITE_PERMISSIONS>;
    const validKeys = keys.filter((k) => k in COLLECTION_WRITE_PERMISSIONS);
    if (validKeys.length === 0) {
      return res.status(400).json({ success: false, error: 'Aucune collection métier valide fournie.' });
    }

    // Strict server-side RBAC check for every supplied collection key
    for (const key of validKeys) {
      const requiredPerm = COLLECTION_WRITE_PERMISSIONS[key];
      if (!hasPermission(auth.user.role, requiredPerm, db.roles)) {
        return res.status(403).json({
          success: false,
          error: `Accès refusé pour la mise à jour de "${key}" (permission requise : ${requiredPerm}).`,
          collection: key,
          requiredPermission: requiredPerm,
        });
      }
    }

    const callerIsAdmin = isAdminLevelRole(auth.user.role, db.roles);
    const ownEmployeeId = (auth.user.employee_id || '').trim();

    const staged: Record<string, unknown> = {};
    for (const key of validKeys) {
      const value = payload[key];
      if (key === 'settings') {
        if (!callerIsAdmin) {
          return res.status(403).json({
            success: false,
            error: 'Seul un administrateur peut modifier les paramètres généraux.',
          });
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          const settingsCheck = validateSettingsPatch(value as Record<string, unknown>);
          if (!settingsCheck.valid) {
            return res.status(400).json({ success: false, error: settingsCheck.error });
          }
          const incomingSettings = settingsCheck.sanitized;
          if (
            typeof incomingSettings.sheets_webhook_url === 'string' &&
            incomingSettings.sheets_webhook_url.trim() !== ''
          ) {
            const check = await validateSheetsWebhookUrlStrict(incomingSettings.sheets_webhook_url.trim());
            if (!check.valid) {
              return res.status(400).json({
                success: false,
                error: `URL webhook refusée : ${check.reason}`,
              });
            }
          }
          staged.settings = { ...db.settings, ...incomingSettings };
        }
      } else if (key === 'counters') {
        if (!callerIsAdmin) {
          return res.status(403).json({
            success: false,
            error: 'Remplacement des compteurs réservé aux administrateurs.',
          });
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          const nextCounters = { ...db.counters };
          for (const cKey of ['invoice', 'quote', 'creditNote', 'contract'] as const) {
            const candidate = (value as Record<string, unknown>)[cKey];
            if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= nextCounters[cKey]) {
              nextCounters[cKey] = candidate;
            }
          }
          staged.counters = nextCounters;
        }
      } else if (key === 'dailyReports' && Array.isArray(value)) {
        const contentCheck = validateSyncCollectionRows(key, value);
        if (!contentCheck.valid) {
          return res.status(400).json({ success: false, error: contentCheck.error });
        }
        if (callerIsAdmin) {
          staged.dailyReports = mergeCollectionRowsById(db.dailyReports, value);
        } else if (ownEmployeeId) {
          const existingById = new Map(db.dailyReports.map((r) => [r.id, r]));
          for (const raw of value) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
            const rec = raw as Record<string, unknown>;
            if (rec.employee_id !== ownEmployeeId) {
              return res.status(403).json({
                success: false,
                error: 'Vous ne pouvez modifier que vos propres rapports journaliers.',
              });
            }
            const id = typeof rec.id === 'string' ? rec.id.trim() : '';
            const existing = id ? existingById.get(id) : undefined;
            if (existing && existing.employee_id !== ownEmployeeId) {
              return res.status(403).json({
                success: false,
                error: 'Accès refusé à ce rapport journalier.',
              });
            }
            const triesValidate = rec.statut === 'validé' && existing?.statut !== 'validé';
            const triesManagerNote =
              rec.commentaire_manager !== undefined &&
              rec.commentaire_manager !== (existing?.commentaire_manager ?? undefined);
            const triesValidePar =
              rec.valide_par !== undefined &&
              rec.valide_par !== (existing?.valide_par ?? undefined);
            if (triesValidate || triesManagerNote || triesValidePar) {
              return res.status(403).json({
                success: false,
                error: 'Seul un responsable peut valider ou annoter un rapport journalier.',
              });
            }
          }
          staged.dailyReports = mergeCollectionRowsById(db.dailyReports, value);
        } else {
          return res.status(403).json({
            success: false,
            error: 'Aucun profil employé associé pour modifier des rapports journaliers.',
          });
        }
      } else if (key === 'siteVisits' && Array.isArray(value)) {
        const contentCheck = validateSyncCollectionRows(key, value);
        if (!contentCheck.valid) {
          return res.status(400).json({ success: false, error: contentCheck.error });
        }
        if (callerIsAdmin) {
          staged.siteVisits = mergeCollectionRowsById(db.siteVisits, value);
        } else if (ownEmployeeId) {
          const existingById = new Map(db.siteVisits.map((v) => [v.id, v]));
          for (const raw of value) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
            const rec = raw as Record<string, unknown>;
            if (rec.employee_id !== ownEmployeeId) {
              return res.status(403).json({
                success: false,
                error: 'Vous ne pouvez modifier que vos propres visites terrain.',
              });
            }
            const id = typeof rec.id === 'string' ? rec.id.trim() : '';
            const existing = id ? existingById.get(id) : undefined;
            if (existing && existing.employee_id !== ownEmployeeId) {
              return res.status(403).json({
                success: false,
                error: 'Accès refusé à cette visite terrain.',
              });
            }
          }
          staged.siteVisits = mergeCollectionRowsById(db.siteVisits, value);
        } else {
          return res.status(403).json({
            success: false,
            error: 'Aucun profil employé associé pour modifier des visites terrain.',
          });
        }
      } else if (Array.isArray(value)) {
        if (!callerIsAdmin) {
          return res.status(403).json({
            success: false,
            error: `Remplacement de la collection "${key}" réservé aux administrateurs.`,
          });
        }
        const contentCheck = validateSyncCollectionRows(key, value);
        if (!contentCheck.valid) {
          return res.status(400).json({ success: false, error: contentCheck.error });
        }
        const existingRows = Array.isArray((db as any)[key]) ? (db as any)[key] : [];
        staged[key] = mergeCollectionRowsById(existingRows, value);
      }
    }

    const updatedKeys = Object.keys(staged);
    if (updatedKeys.length > 0) {
      const previousValues: Record<string, unknown> = {};
      for (const key of updatedKeys) {
        previousValues[key] = (db as any)[key];
        (db as any)[key] = staged[key];
      }
      const saved = await persistOrRespondError(res, () => {
        for (const key of updatedKeys) {
          (db as any)[key] = previousValues[key];
        }
      });
      if (!saved) return;
    }

    return res.json({
      success: true,
      updatedKeys,
      updatedAt: db.updatedAt,
    });
  });

  // --- BUSINESS REST ENDPOINTS ---
  // Clients (backed by targeted Drizzle queries when PostgreSQL is configured)
  const hasFullClientAccess = (roleKey: string): boolean =>
    [
      'manage_clients',
      'manage_projects',
      'manage_contracts',
      'manage_invoices',
      'manage_quotes',
      'manage_reminders',
    ].some((p) => hasPermission(roleKey, p as PermissionKey, db.roles));

  const scrubClientIfNeeded = (c: Client, fullAccess: boolean): Client =>
    fullAccess
      ? c
      : {
          ...c,
          ice: '',
          if: '',
          rc: '',
          email: '',
          telephone: '',
          adresse: '',
          notes: '',
        };

  app.get(
    '/api/clients',
    enforcePermission(
      'manage_clients',
      'manage_projects',
      'manage_contracts',
      'manage_invoices',
      'manage_quotes',
      'manage_reminders',
      'manage_site_visits'
    ),
    async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth!;
      const fullAccess = hasFullClientAccess(auth.user.role);
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';

      let sourceRows: Client[];
      try {
        if (usePostgres && !persistOverride) {
          sourceRows = await listClientsFromDb({
            search: search || undefined,
            statut: statut || undefined,
          });
          if (!search && (!statut || statut === 'all')) {
            db.clients = sourceRows;
          }
        } else {
          sourceRows = db.clients.filter((c) => {
            const matchStatut = !statut || statut === 'all' || c.statut === statut;
            const term = search.toLowerCase();
            const matchSearch =
              !term ||
              c.raison_sociale.toLowerCase().includes(term) ||
              c.code_client.toLowerCase().includes(term) ||
              c.ice.toLowerCase().includes(term) ||
              c.ville.toLowerCase().includes(term);
            return matchStatut && matchSearch;
          });
        }
      } catch (err) {
        console.error(`[DEVNAPP Server] Failed to list clients: ${sanitizeServerErrorName(err)}`);
        return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
      }

      const rows = sourceRows.map((c) => scrubClientIfNeeded(c, fullAccess));
      const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
      if (!page.valid) return res.status(400).json({ success: false, error: page.error });
      return res.json(
        page.paginated
          ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
          : { success: true, data: page.data }
      );
    }
  );

  app.get(
    '/api/clients/:id',
    enforcePermission(
      'manage_clients',
      'manage_projects',
      'manage_contracts',
      'manage_invoices',
      'manage_quotes',
      'manage_reminders',
      'manage_site_visits'
    ),
    async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth!;
      const clientId = req.params.id;
      let target: Client | null = null;
      try {
        target =
          usePostgres && !persistOverride
            ? await getClientByIdFromDb(clientId)
            : db.clients.find((c) => c.id === clientId) || null;
      } catch (err) {
        console.error(`[DEVNAPP Server] Failed to load client: ${sanitizeServerErrorName(err)}`);
        return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
      }
      if (!target) {
        return res.status(404).json({ success: false, error: 'Client introuvable.' });
      }
      return res.json({ success: true, data: scrubClientIfNeeded(target, hasFullClientAccess(auth.user.role)) });
    }
  );

  app.post('/api/clients', enforcePermission('manage_clients'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateClientFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const raisonSociale = typeof body.raison_sociale === 'string' ? body.raison_sociale.trim() : '';
    if (!raisonSociale) {
      return res.status(400).json({ success: false, error: 'La raison sociale est obligatoire.' });
    }
    const ice = typeof body.ice === 'string' ? body.ice.trim() : '';
    const meaningfulIce = ice && ice !== '000000000000000' ? ice : '';

    let duplicate: Client | null = null;
    try {
      duplicate =
        usePostgres && !persistOverride
          ? await findDuplicateClientInDb(raisonSociale, meaningfulIce)
          : db.clients.find(
              (c) =>
                c.raison_sociale.trim().toLowerCase() === raisonSociale.toLowerCase() ||
                (meaningfulIce !== '' && c.ice.trim() === meaningfulIce)
            ) || null;
    } catch (err) {
      console.error(`[DEVNAPP Server] Duplicate client check failed: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }
    if (duplicate) {
      return res.status(400).json({
        success: false,
        error: `Un client avec la même raison sociale ou le même ICE existe déjà (${duplicate.code_client}).`,
      });
    }

    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId) {
      const idExists =
        usePostgres && !persistOverride
          ? Boolean(await getClientByIdFromDb(requestedId))
          : db.clients.some((c) => c.id === requestedId);
      if (idExists) {
        return res.status(409).json({ success: false, error: 'Un client avec cet identifiant existe déjà.' });
      }
    }
    const id = requestedId || generateNextId('CLI', db.clients.map((c) => c.id));
    const existingCodes = new Set(db.clients.map((c) => c.code_client));
    const slug = raisonSociale.slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'CLIENT';
    let nextCode =
      typeof body.code_client === 'string' && body.code_client.trim()
        ? body.code_client.trim()
        : `CLI-${slug}`;
    if (existingCodes.has(nextCode)) {
      let suffix = 1;
      while (existingCodes.has(`${nextCode}-${String(suffix).padStart(2, '0')}`)) suffix++;
      nextCode = `${nextCode}-${String(suffix).padStart(2, '0')}`;
    }

    const requestedCommercialId = typeof body.commercial_id === 'string' ? body.commercial_id.trim() : '';
    const assignedCommercialId =
      auth.user.role === 'commercial' && auth.user.employee_id
        ? requestedCommercialId || auth.user.employee_id
        : requestedCommercialId;

    const newClient: Client = {
      id,
      code_client: nextCode,
      raison_sociale: sanitizeForSheet(raisonSociale),
      type: (body.type as Client['type']) || 'société',
      ice,
      if: typeof body.if === 'string' ? body.if.trim() : '',
      rc: typeof body.rc === 'string' ? body.rc.trim() : '',
      contact_nom: typeof body.contact_nom === 'string' ? sanitizeForSheet(body.contact_nom.trim()) : '',
      contact_fonction: typeof body.contact_fonction === 'string' ? sanitizeForSheet(body.contact_fonction.trim()) : '',
      telephone: typeof body.telephone === 'string' ? body.telephone.trim() : '',
      email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
      adresse: typeof body.adresse === 'string' ? sanitizeForSheet(body.adresse.trim()) : '',
      ville: typeof body.ville === 'string' && body.ville.trim() ? sanitizeForSheet(body.ville.trim()) : 'Casablanca',
      statut: (body.statut as Client['statut']) || 'actif',
      commercial_id: assignedCommercialId,
      date_creation: typeof body.date_creation === 'string' && body.date_creation.trim() ? body.date_creation.trim() : new Date().toISOString().split('T')[0],
      notes: typeof body.notes === 'string' ? sanitizeForSheet(body.notes.trim()) : '',
    };

    const prevClients = db.clients;
    const prevAuditLogs = db.auditLogs;
    db.clients = [newClient, ...prevClients];
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Clients',
      newClient.id,
      null,
      { id: newClient.id, code_client: newClient.code_client, raison_sociale: newClient.raison_sociale, ice: newClient.ice },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      async () => {
        await createClientWithAuditInDb(newClient, auditEntry);
      },
      () => {
        db.clients = prevClients;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: newClient });
  });

  app.post('/api/clients/import', enforcePermission('manage_clients'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const rawItems = (req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>).items : null);
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return res.status(400).json({ success: false, error: 'Aucun client à importer.' });
    }
    if (rawItems.length > 500) {
      return res.status(400).json({ success: false, error: 'Maximum 500 clients par import.' });
    }

    let currentClients = db.clients;
    if (usePostgres && !persistOverride) {
      try {
        currentClients = await listClientsFromDb();
        db.clients = currentClients;
      } catch (err) {
        console.error(`[DEVNAPP Server] Failed to read clients before import: ${sanitizeServerErrorName(err)}`);
        return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
      }
    }

    const existingNames = new Set(currentClients.map((c) => c.raison_sociale.trim().toLowerCase()));
    const existingIces = new Set(
      currentClients.map((c) => c.ice.trim()).filter((ice) => Boolean(ice) && ice !== '000000000000000')
    );
    const existingCodes = new Set(currentClients.map((c) => c.code_client));
    const existingIds = currentClients.map((c) => c.id);
    const today = new Date().toISOString().split('T')[0];

    const created: Client[] = [];
    let skipped = 0;

    for (let i = 0; i < rawItems.length; i++) {
      const itemRaw = rawItems[i];
      if (!itemRaw || typeof itemRaw !== 'object' || Array.isArray(itemRaw)) {
        skipped++;
        continue;
      }
      const body = stripDangerousKeys(itemRaw as Record<string, unknown>);
      const check = validateClientFields(body);
      if (!check.valid) {
        return res.status(400).json({ success: false, error: `Ligne ${i + 1} invalide : ${check.error}` });
      }
      const name = typeof body.raison_sociale === 'string' ? body.raison_sociale.trim() : '';
      const ice = typeof body.ice === 'string' ? body.ice.trim() : '';
      const meaningfulIce = ice && ice !== '000000000000000' ? ice : '';
      const nameKey = name.toLowerCase();

      if (!name || existingNames.has(nameKey) || (meaningfulIce && existingIces.has(meaningfulIce))) {
        skipped++;
        continue;
      }

      const id = generateNextId('CLI', [...existingIds, ...created.map((c) => c.id)]);
      const slug = name.slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'IMP';
      let code = `CLI-${slug}`;
      if (existingCodes.has(code)) {
        let suffix = 1;
        while (existingCodes.has(`${code}-${String(suffix).padStart(2, '0')}`)) suffix++;
        code = `${code}-${String(suffix).padStart(2, '0')}`;
      }

      const newClient: Client = {
        id,
        code_client: code,
        raison_sociale: sanitizeForSheet(name),
        type: (body.type as Client['type']) || 'société',
        ice,
        if: typeof body.if === 'string' ? body.if.trim() : '',
        rc: typeof body.rc === 'string' ? body.rc.trim() : '',
        contact_nom: typeof body.contact_nom === 'string' ? sanitizeForSheet(body.contact_nom.trim()) : '',
        contact_fonction: typeof body.contact_fonction === 'string' ? sanitizeForSheet(body.contact_fonction.trim()) : '',
        telephone: typeof body.telephone === 'string' ? body.telephone.trim() : '',
        email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
        adresse: typeof body.adresse === 'string' ? sanitizeForSheet(body.adresse.trim()) : '',
        ville: typeof body.ville === 'string' && body.ville.trim() ? sanitizeForSheet(body.ville.trim()) : 'Casablanca',
        statut: (body.statut as Client['statut']) || 'actif',
        commercial_id:
          typeof body.commercial_id === 'string' && body.commercial_id.trim()
            ? body.commercial_id.trim()
            : auth.user.role === 'commercial'
            ? auth.user.employee_id || ''
            : '',
        date_creation: typeof body.date_creation === 'string' && body.date_creation.trim() ? body.date_creation.trim() : today,
        notes: typeof body.notes === 'string' ? sanitizeForSheet(body.notes.trim()) : '',
      };

      existingNames.add(nameKey);
      if (meaningfulIce) existingIces.add(meaningfulIce);
      existingCodes.add(code);
      created.push(newClient);
    }

    if (created.length > 0) {
      const prevClients = db.clients;
      const prevAuditLogs = db.auditLogs;
      db.clients = [...created, ...prevClients];
      const auditEntry = appendServerAudit(
        { id: auth.user.id, name: auth.user.name },
        'créer',
        'Clients',
        `IMPORT-${created.length}`,
        null,
        { imported: created.length, skipped },
        req.ip || 'server'
      );
      const saved = await runDrizzleMutationOrRespondError(
        res,
        async () => {
          await createClientsBatchWithAuditInDb(created, auditEntry);
        },
        () => {
          db.clients = prevClients;
          db.auditLogs = prevAuditLogs;
        }
      );
      if (!saved) return;
    }

    return res.status(201).json({
      success: true,
      imported: created.length,
      skipped,
      data: created,
    });
  });

  app.put('/api/clients/:id', enforcePermission('manage_clients'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const clientId = req.params.id;
    let target: Client | null = null;
    try {
      target =
        usePostgres && !persistOverride
          ? await getClientByIdFromDb(clientId)
          : db.clients.find((c) => c.id === clientId) || null;
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to read client for update: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }
    if (!target) {
      return res.status(404).json({ success: false, error: 'Client introuvable.' });
    }
    if (!canMutateClient(auth.user, target)) {
      return res.status(403).json({
        success: false,
        error: 'Accès refusé : ce client est attribué à un autre commercial.',
      });
    }
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateClientFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });

    const prevClient = { ...target };
    const updatedClient: Client = { ...target };
    if (typeof body.raison_sociale === 'string') {
      const nextName = body.raison_sociale.trim();
      if (!nextName) {
        return res.status(400).json({ success: false, error: 'La raison sociale ne peut pas être vide.' });
      }
      const dupName =
        usePostgres && !persistOverride
          ? await findDuplicateClientInDb(nextName, '', clientId)
          : db.clients.find((c) => c.id !== clientId && c.raison_sociale.trim().toLowerCase() === nextName.toLowerCase()) || null;
      if (dupName) {
        return res.status(400).json({ success: false, error: 'Un autre client porte déjà cette raison sociale.' });
      }
      updatedClient.raison_sociale = sanitizeForSheet(nextName);
    }
    if (typeof body.ice === 'string') {
      const nextIce = body.ice.trim();
      if (nextIce && nextIce !== '000000000000000') {
        const dupIce =
          usePostgres && !persistOverride
            ? await findDuplicateClientInDb('__NO_NAME_MATCH__', nextIce, clientId)
            : db.clients.find((c) => c.id !== clientId && c.ice.trim() === nextIce) || null;
        if (dupIce) {
          return res.status(400).json({ success: false, error: 'Un autre client utilise déjà cet ICE.' });
        }
      }
      updatedClient.ice = nextIce;
    }
    const editableFields: Array<keyof Client> = [
      'type',
      'if',
      'rc',
      'contact_nom',
      'contact_fonction',
      'telephone',
      'email',
      'adresse',
      'ville',
      'statut',
      'commercial_id',
      'notes',
    ];
    for (const field of editableFields) {
      if (body[field] !== undefined) {
        const val = body[field];
        if (typeof val === 'string') {
          if (field === 'email') {
            (updatedClient as any)[field] = val.trim().toLowerCase();
          } else if (field === 'contact_nom' || field === 'contact_fonction' || field === 'adresse' || field === 'ville' || field === 'notes') {
            (updatedClient as any)[field] = sanitizeForSheet(val.trim());
          } else {
            (updatedClient as any)[field] = val.trim();
          }
        } else {
          (updatedClient as any)[field] = val;
        }
      }
    }
    const prevClients = [...db.clients];
    const prevAuditLogs = db.auditLogs;
    const idx = db.clients.findIndex((c) => c.id === clientId);
    if (idx >= 0) db.clients[idx] = updatedClient;
    else db.clients = [updatedClient, ...db.clients];

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Clients',
      clientId,
      { raison_sociale: prevClient.raison_sociale, ice: prevClient.ice, statut: prevClient.statut, email: prevClient.email },
      { raison_sociale: updatedClient.raison_sociale, ice: updatedClient.ice, statut: updatedClient.statut, email: updatedClient.email },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      async () => {
        await updateClientWithAuditInDb(updatedClient, auditEntry);
      },
      () => {
        db.clients = prevClients;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updatedClient });
  });

  app.delete('/api/clients/:id', enforcePermission('manage_clients'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const clientId = req.params.id;
    let target: Client | null = null;
    try {
      target =
        usePostgres && !persistOverride
          ? await getClientByIdFromDb(clientId)
          : db.clients.find((c) => c.id === clientId) || null;
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to read client for delete: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }
    if (!target) {
      return res.status(404).json({ success: false, error: 'Client introuvable.' });
    }
    if (!canMutateClient(auth.user, target)) {
      return res.status(403).json({
        success: false,
        error: 'Accès refusé : ce client est attribué à un autre commercial.',
      });
    }

    let counts: {
      projects: number;
      contracts: number;
      invoices: number;
      quotes: number;
      payments: number;
      siteVisits: number;
    };
    let allowed: boolean;
    try {
      if (usePostgres && !persistOverride) {
        counts = await countClientDependenciesInDb(clientId);
        allowed =
          counts.projects === 0 &&
          counts.contracts === 0 &&
          counts.invoices === 0 &&
          counts.quotes === 0 &&
          counts.payments === 0 &&
          counts.siteVisits === 0;
      } else {
        const check = canDeleteClientSafely(clientId, db.projects, db.contracts, db.invoices, {
          quotes: db.quotes,
          payments: db.payments,
          siteVisits: db.siteVisits,
        });
        counts = check.counts;
        allowed = check.allowed;
      }
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to check client dependencies: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }

    if (!allowed) {
      const parts: string[] = [];
      if (counts.projects > 0) parts.push(`${counts.projects} projet(s)`);
      if (counts.contracts > 0) parts.push(`${counts.contracts} contrat(s)`);
      if (counts.invoices > 0) parts.push(`${counts.invoices} facture(s)`);
      if (counts.quotes > 0) parts.push(`${counts.quotes} devis`);
      if (counts.payments > 0) parts.push(`${counts.payments} paiement(s)`);
      if (counts.siteVisits > 0) parts.push(`${counts.siteVisits} visite(s)`);
      return res.status(400).json({
        success: false,
        error: `Suppression impossible : ce client est lié à ${parts.join(', ')}.`,
        counts,
      });
    }
    const prevClients = db.clients;
    const prevAuditLogs = db.auditLogs;
    db.clients = prevClients.filter((c) => c.id !== clientId);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Clients',
      target.id,
      { id: target.id, code_client: target.code_client, raison_sociale: target.raison_sociale },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      async () => {
        await deleteClientWithAuditInDb(clientId, auditEntry);
      },
      () => {
        db.clients = prevClients;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Client supprimé.' });
  });

  // Projects
  app.get('/api/projects', enforcePermission('manage_projects', 'manage_contracts', 'view_reports_exports'), (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.trim() : '';
    const rows = db.projects.filter((p) => {
      if (statut && statut !== 'all' && p.statut !== statut) return false;
      if (clientId && clientId !== 'all' && p.client_id !== clientId) return false;
      if (search) {
        const hay = `${p.id || ''} ${p.nom_systeme || ''} ${p.type || ''} ${p.description || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });
  app.post('/api/projects', enforcePermission('manage_projects'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const clientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
    const nomSysteme = typeof body.nom_systeme === 'string' ? body.nom_systeme.trim() : '';
    if (!clientId || !nomSysteme) {
      return res.status(400).json({ success: false, error: 'client_id et nom_systeme sont obligatoires.' });
    }
    const validCheck = validateProjectFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    if (!db.clients.some((c) => c.id === clientId)) {
      return res.status(400).json({ success: false, error: 'Client associé introuvable.' });
    }
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.projects.some((p) => p.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un projet avec cet identifiant existe déjà.' });
    }
    const today = new Date().toISOString().split('T')[0];
    const project: Project = {
      id: requestedId || generateNextId('PRJ', db.projects.map((p) => p.id)),
      client_id: clientId,
      nom_systeme: sanitizeForSheet(nomSysteme),
      type: (body.type as Project['type']) || 'application',
      description: typeof body.description === 'string' ? sanitizeForSheet(body.description.trim()) : '',
      technologies: typeof body.technologies === 'string' ? sanitizeForSheet(body.technologies.trim()) : '',
      date_signature: typeof body.date_signature === 'string' && body.date_signature.trim() ? body.date_signature.trim() : today,
      date_livraison: typeof body.date_livraison === 'string' && body.date_livraison.trim() ? body.date_livraison.trim() : today,
      prix_vente_ht: typeof body.prix_vente_ht === 'number' && Number.isFinite(body.prix_vente_ht) ? body.prix_vente_ht : 0,
      statut: (body.statut as Project['statut']) || 'en cours',
      chef_projet_id: typeof body.chef_projet_id === 'string' ? body.chef_projet_id.trim() : '',
      url_production: typeof body.url_production === 'string' ? body.url_production.trim() : undefined,
      lien_documentation: typeof body.lien_documentation === 'string' ? body.lien_documentation.trim() : undefined,
    };
    const prevProjects = db.projects;
    const prevAuditLogs = db.auditLogs;
    db.projects = [project, ...prevProjects];
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Projects',
      project.id,
      null,
      { id: project.id, client_id: project.client_id, nom_systeme: project.nom_systeme, statut: project.statut },
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.projects = prevProjects;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: project });
  });
  app.put('/api/projects/:id', enforcePermission('manage_projects'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.projects.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Projet introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateProjectFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.projects[idx];
    if (body.client_id !== undefined) {
      const nextClientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
      if (!nextClientId || !db.clients.some((c) => c.id === nextClientId)) {
        return res.status(400).json({ success: false, error: 'Client associé introuvable.' });
      }
    }
    if (body.nom_systeme !== undefined && (typeof body.nom_systeme !== 'string' || !body.nom_systeme.trim())) {
      return res.status(400).json({ success: false, error: 'Le nom du système ne peut pas être vide.' });
    }
    const updated: Project = { ...prev };
    const fields: Array<keyof Project> = [
      'client_id',
      'nom_systeme',
      'type',
      'description',
      'technologies',
      'date_signature',
      'date_livraison',
      'prix_vente_ht',
      'statut',
      'chef_projet_id',
      'url_production',
      'lien_documentation',
    ];
    for (const f of fields) {
      if (body[f] !== undefined) {
        const val = body[f];
        if (typeof val === 'string') {
          if (f === 'nom_systeme' || f === 'description' || f === 'technologies') {
            (updated as any)[f] = sanitizeForSheet(val.trim());
          } else {
            (updated as any)[f] = val.trim();
          }
        } else {
          (updated as any)[f] = val;
        }
      }
    }
    const prevProjects = [...db.projects];
    const prevAuditLogs = db.auditLogs;
    db.projects[idx] = updated;
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Projects',
      prev.id,
      { nom_systeme: prev.nom_systeme, statut: prev.statut, prix_vente_ht: prev.prix_vente_ht },
      { nom_systeme: updated.nom_systeme, statut: updated.statut, prix_vente_ht: updated.prix_vente_ht },
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.projects = prevProjects;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.json({ success: true, data: updated });
  });
  app.delete('/api/projects/:id', enforcePermission('manage_projects'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const target = db.projects.find((p) => p.id === req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'Projet introuvable.' });
    const check = canDeleteProjectSafely(
      target.id,
      db.contracts,
      db.invoices,
      db.quotes,
      db.siteVisits,
      db.dailyReports
    );
    if (!check.allowed) {
      const parts: string[] = [];
      if (check.counts.contracts > 0) parts.push(`${check.counts.contracts} contrat(s)`);
      if (check.counts.invoices > 0) parts.push(`${check.counts.invoices} facture(s)`);
      if (check.counts.quotes > 0) parts.push(`${check.counts.quotes} devis`);
      if (check.counts.siteVisits > 0) parts.push(`${check.counts.siteVisits} visite(s)`);
      if (check.counts.reportTasks > 0) parts.push(`${check.counts.reportTasks} tâche(s) de rapport`);
      return res.status(409).json({
        success: false,
        error: `Suppression impossible : ce projet est lié à ${parts.join(', ')}.`,
        counts: check.counts,
      });
    }
    const prevProjects = db.projects;
    const prevAuditLogs = db.auditLogs;
    db.projects = prevProjects.filter((p) => p.id !== target.id);
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Projects',
      target.id,
      { id: target.id, client_id: target.client_id, nom_systeme: target.nom_systeme },
      null,
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.projects = prevProjects;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.json({ success: true, message: 'Projet supprimé.' });
  });

  // Contracts
  app.get('/api/contracts', enforcePermission('manage_contracts', 'cancel_pack', 'view_reports_exports'), (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.trim() : '';
    const rows = db.contracts.filter((c) => {
      if (statut && statut !== 'all' && c.statut !== statut) return false;
      if (clientId && clientId !== 'all' && c.client_id !== clientId) return false;
      if (search) {
        const hay = `${c.id || ''} ${c.numero_contrat || ''} ${c.periodicite || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });
  app.post('/api/contracts', enforcePermission('manage_contracts'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const clientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
    const projectId = typeof body.project_id === 'string' ? body.project_id.trim() : '';
    if (!clientId) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const validCheck = validateContractFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    if (!db.clients.some((c) => c.id === clientId)) {
      return res.status(400).json({ success: false, error: 'Client associé introuvable.' });
    }
    if (projectId && !db.projects.some((p) => p.id === projectId)) {
      return res.status(400).json({ success: false, error: 'Projet associé introuvable.' });
    }
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.contracts.some((c) => c.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un contrat avec cet identifiant existe déjà.' });
    }

    const prevContracts = db.contracts;
    const prevCounters = { ...db.counters };
    const prevAuditLogs = db.auditLogs;

    const year = new Date().getFullYear();
    const existingNums = new Set(db.contracts.map((c) => c.numero_contrat));
    let numeroContrat = typeof body.numero_contrat === 'string' ? body.numero_contrat.trim() : '';
    let nextCounter = db.counters.contract;
    if (!numeroContrat || existingNums.has(numeroContrat)) {
      do {
        nextCounter += 1;
        numeroContrat = `CTR-${year}-${String(nextCounter).padStart(3, '0')}`;
      } while (existingNums.has(numeroContrat));
      db.counters = { ...db.counters, contract: nextCounter };
    }

    const today = new Date().toISOString().split('T')[0];
    const contract: Contract = {
      id: requestedId || generateNextId('CTR', db.contracts.map((c) => c.id)),
      numero_contrat: numeroContrat,
      client_id: clientId,
      project_id: projectId,
      type: (body.type as Contract['type']) || 'complète',
      date_debut: typeof body.date_debut === 'string' && body.date_debut.trim() ? body.date_debut.trim() : today,
      date_fin: typeof body.date_fin === 'string' && body.date_fin.trim() ? body.date_fin.trim() : today,
      periodicite: (body.periodicite as Contract['periodicite']) || 'mensuelle',
      montant_ht: typeof body.montant_ht === 'number' && Number.isFinite(body.montant_ht) ? body.montant_ht : 0,
      renouvellement_auto: body.renouvellement_auto !== undefined ? Boolean(body.renouvellement_auto) : true,
      preavis_jours: typeof body.preavis_jours === 'number' && Number.isInteger(body.preavis_jours) ? body.preavis_jours : 30,
      prochaine_facturation:
        typeof body.prochaine_facturation === 'string' && body.prochaine_facturation.trim()
          ? body.prochaine_facturation.trim()
          : today,
      sla_description: typeof body.sla_description === 'string' ? sanitizeForSheet(body.sla_description.trim()) : '',
      heures_incluses: typeof body.heures_incluses === 'number' && Number.isFinite(body.heures_incluses) ? body.heures_incluses : 0,
      statut: (body.statut as Contract['statut']) || 'actif',
      fichier_pdf_url: typeof body.fichier_pdf_url === 'string' ? body.fichier_pdf_url.trim() : undefined,
    };

    db.contracts = [contract, ...prevContracts];
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Contracts',
      contract.id,
      null,
      { id: contract.id, numero_contrat: contract.numero_contrat, client_id: contract.client_id, montant_ht: contract.montant_ht },
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.contracts = prevContracts;
      db.counters = prevCounters;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: contract, counters: db.counters });
  });
  app.put('/api/contracts/:id', enforcePermission('manage_contracts'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.contracts.findIndex((c) => c.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Contrat introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateContractFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.contracts[idx];
    if (body.client_id !== undefined) {
      const nextClientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
      if (!nextClientId || !db.clients.some((c) => c.id === nextClientId)) {
        return res.status(400).json({ success: false, error: 'Client associé introuvable.' });
      }
    }
    if (body.project_id !== undefined) {
      const nextProjectId = typeof body.project_id === 'string' ? body.project_id.trim() : '';
      if (nextProjectId && !db.projects.some((p) => p.id === nextProjectId)) {
        return res.status(400).json({ success: false, error: 'Projet associé introuvable.' });
      }
    }
    const updated: Contract = { ...prev };
    const fields: Array<keyof Contract> = [
      'client_id',
      'project_id',
      'type',
      'date_debut',
      'date_fin',
      'periodicite',
      'montant_ht',
      'renouvellement_auto',
      'preavis_jours',
      'prochaine_facturation',
      'sla_description',
      'heures_incluses',
      'statut',
      'fichier_pdf_url',
    ];
    for (const f of fields) {
      if (body[f] !== undefined) {
        const val = body[f];
        if (typeof val === 'string') {
          (updated as any)[f] = f === 'sla_description' ? sanitizeForSheet(val.trim()) : val.trim();
        } else {
          (updated as any)[f] = val;
        }
      }
    }
    const prevContracts = [...db.contracts];
    const prevAuditLogs = db.auditLogs;
    db.contracts[idx] = updated;
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Contracts',
      prev.id,
      { numero_contrat: prev.numero_contrat, statut: prev.statut, montant_ht: prev.montant_ht, prochaine_facturation: prev.prochaine_facturation },
      { numero_contrat: updated.numero_contrat, statut: updated.statut, montant_ht: updated.montant_ht, prochaine_facturation: updated.prochaine_facturation },
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.contracts = prevContracts;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.json({ success: true, data: updated });
  });
  app.delete('/api/contracts/:id', enforcePermission('manage_contracts'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const target = db.contracts.find((c) => c.id === req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'Contrat introuvable.' });
    const check = canDeleteContractSafely(target.id, db.invoices, db.siteVisits);
    if (!check.allowed) {
      const parts: string[] = [];
      if (check.counts.invoices > 0) parts.push(`${check.counts.invoices} facture(s)`);
      if (check.counts.siteVisits > 0) parts.push(`${check.counts.siteVisits} visite(s)`);
      return res.status(409).json({
        success: false,
        error: `Suppression impossible : ce contrat est lié à ${parts.join(', ')}. Utilisez "Annuler le pack" pour résilier un contrat facturé.`,
        counts: check.counts,
      });
    }
    const prevContracts = db.contracts;
    const prevAuditLogs = db.auditLogs;
    db.contracts = prevContracts.filter((c) => c.id !== target.id);
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Contracts',
      target.id,
      { id: target.id, numero_contrat: target.numero_contrat, client_id: target.client_id },
      null,
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.contracts = prevContracts;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.json({ success: true, message: 'Contrat supprimé.' });
  });

  // Rule 4: Maintenance contract recurring billing job (idempotent per contract + period)
  app.post('/api/contracts/run-billing', enforcePermission('manage_contracts', 'manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const today =
      typeof body.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.today.trim())
        ? body.today.trim()
        : new Date().toISOString().split('T')[0];

    const usedKeys = new Set<string>(Object.keys(db.idempotencyKeys || {}));
    const plan = planRecurringBillingBatch({
      contracts: db.contracts,
      existingInvoices: db.invoices,
      clients: db.clients,
      settings: db.settings,
      today,
      usedIdempotencyKeys: usedKeys,
      idFactory: (idx) => `INV-REC-${today.replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}-${idx}`,
    });

    if (plan.newInvoices.length === 0) {
      return res.json({
        success: true,
        count: 0,
        invoices: [],
        updatedContracts: [],
        skipped: plan.skippedContracts,
      });
    }

    const prevInvoices = db.invoices;
    const prevContracts = db.contracts;
    const prevAuditLogs = db.auditLogs;
    const prevIdem = db.idempotencyKeys || {};

    db.invoices = [...plan.newInvoices, ...db.invoices];
    const updatedMap = new Map(plan.updatedContracts.map((c) => [c.id, c]));
    db.contracts = db.contracts.map((c) => updatedMap.get(c.id) || c);
    const nextIdem = { ...prevIdem };
    for (const k of plan.idempotencyKeys) {
      nextIdem[k.key] = { scope: k.scope, response: k.response, createdAt: new Date().toISOString() };
    }
    db.idempotencyKeys = nextIdem;

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Invoices',
      'RECURRING_BILLING',
      null,
      {
        today,
        invoicesCreated: plan.newInvoices.length,
        contractIds: plan.updatedContracts.map((c) => c.id),
      },
      req.ip || 'server'
    );

    const saved = await runDrizzleMutationOrRespondError(
      res,
      () =>
        runRecurringBillingTransactionInDb({
          invoices: plan.newInvoices,
          contracts: plan.updatedContracts,
          auditEntries: [auditEntry],
          idempotencyEntries: plan.idempotencyKeys,
        }),
      () => {
        db.invoices = prevInvoices;
        db.contracts = prevContracts;
        db.auditLogs = prevAuditLogs;
        db.idempotencyKeys = prevIdem;
      }
    );
    if (!saved) return;

    res.json({
      success: true,
      count: plan.newInvoices.length,
      invoices: plan.newInvoices,
      updatedContracts: plan.updatedContracts,
      skipped: plan.skippedContracts,
    });
  });

  // Invoices (server-computed totals, validation lock, sequential numbering, credit notes, audit logs)
  app.get('/api/invoices', enforcePermission('manage_invoices', 'manage_reminders', 'cancel_extras', 'view_reports_exports'), (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const type = typeof req.query.type === 'string' ? req.query.type.trim() : '';
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const rows = db.invoices.filter((inv) => {
      if (statut && statut !== 'all' && inv.statut !== statut) return false;
      if (type && type !== 'all' && inv.type !== type) return false;
      if (clientId && clientId !== 'all' && inv.client_id !== clientId) return false;
      if (from && inv.date_emission < from) return false;
      if (to && inv.date_emission > to) return false;
      if (search) {
        const hay = `${inv.id || ''} ${inv.numero || ''} ${inv.notes || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });

  app.post('/api/invoices', enforcePermission('manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const validCheck = validateInvoiceFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.invoices.some((i) => i.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Une facture avec cet identifiant existe déjà.' });
    }

    const invId = requestedId || generateNextId('INV', db.invoices.map((i) => i.id));
    const computed = computeServerInvoiceFields(body, db.settings, invId);
    const today = new Date().toISOString().split('T')[0];

    const invoice: Invoice = {
      ...(body as any),
      id: invId,
      numero: typeof body.numero === 'string' && body.numero.trim() && body.statut === 'brouillon'
        ? body.numero.trim()
        : 'BROUILLON',
      type: (body.type as Invoice['type']) || 'vente',
      client_id: String(body.client_id).trim(),
      date_emission: typeof body.date_emission === 'string' && body.date_emission.trim() ? body.date_emission.trim() : today,
      date_echeance: typeof body.date_echeance === 'string' && body.date_echeance.trim() ? body.date_echeance.trim() : today,
      statut: 'brouillon',
      items: computed.items,
      remise: computed.remise,
      taux_tva: computed.taux_tva,
      total_ht: computed.total_ht,
      montant_tva: computed.montant_tva,
      total_ttc: computed.total_ttc,
      montant_paye: 0,
      reste_a_payer: computed.total_ttc,
      notes: body.notes !== undefined ? sanitizeForSheet(String(body.notes)) : db.settings.invoice_legal_notes,
      created_at: today,
    };

    const prevInvoices = db.invoices;
    const prevAuditLogs = db.auditLogs;
    db.invoices = [invoice, ...db.invoices];
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Invoices',
      invoice.id,
      null,
      { numero: invoice.numero, client_id: invoice.client_id, total_ttc: invoice.total_ttc, statut: invoice.statut },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertInvoiceWithAuditInDb({ invoice, auditEntries: [auditEntry] }),
      () => {
        db.invoices = prevInvoices;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: invoice });
  });

  app.put('/api/invoices/:id', enforcePermission('manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.invoices.findIndex((i) => i.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    const prev = db.invoices[idx];
    if (prev.statut !== 'brouillon' && prev.statut !== 'envoyée') {
      return res.status(409).json({
        success: false,
        error: `Impossible de modifier la facture ${prev.numero} : elle est verrouillée (${prev.statut}). Veuillez émettre un avoir pour toute correction.`,
      });
    }
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateInvoiceFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });

    const computed = computeServerInvoiceFields(body, db.settings, prev.id, prev);
    const updated: Invoice = {
      ...prev,
      ...(body as any),
      id: prev.id,
      numero: prev.numero,
      statut: prev.statut,
      items: computed.items,
      remise: computed.remise,
      taux_tva: computed.taux_tva,
      total_ht: computed.total_ht,
      montant_tva: computed.montant_tva,
      total_ttc: computed.total_ttc,
      montant_paye: computed.montant_paye,
      reste_a_payer: computed.reste_a_payer,
      notes: body.notes !== undefined ? sanitizeForSheet(String(body.notes)) : prev.notes,
    };

    const prevInvoices = db.invoices;
    const prevAuditLogs = db.auditLogs;
    db.invoices[idx] = updated;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Invoices',
      prev.id,
      { total_ttc: prev.total_ttc, statut: prev.statut },
      { total_ttc: updated.total_ttc, statut: updated.statut },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertInvoiceWithAuditInDb({ invoice: updated, auditEntries: [auditEntry] }),
      () => {
        db.invoices = prevInvoices;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated });
  });

  app.post('/api/invoices/:id/validate', enforcePermission('manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.invoices.findIndex((i) => i.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    const prev = db.invoices[idx];
    if (['validée', 'payée', 'payée partiellement'].includes(prev.statut)) {
      return res.json({ success: true, replayed: true, data: prev, counters: db.counters });
    }
    if (prev.statut === 'annulée') {
      return res.status(409).json({ success: false, error: 'Une facture annulée ne peut pas être validée.' });
    }

    const computed = computeServerInvoiceFields({}, db.settings, prev.id, prev);
    const today = new Date().toISOString().split('T')[0];
    const year = today.slice(0, 4);
    const prevCounters = { ...db.counters };
    const nextInvoiceNum = (db.counters.invoice || 0) + 1;
    const nextCounters = { ...db.counters, invoice: nextInvoiceNum };
    const officialNum = `FA-${year}-${String(nextInvoiceNum).padStart(4, '0')}`;

    const updated: Invoice = {
      ...prev,
      numero: officialNum,
      statut: 'validée',
      items: computed.items,
      remise: computed.remise,
      taux_tva: computed.taux_tva,
      total_ht: computed.total_ht,
      montant_tva: computed.montant_tva,
      total_ttc: computed.total_ttc,
      montant_paye: computed.montant_paye,
      reste_a_payer: computed.reste_a_payer,
      validee_par: auth.user.name,
      date_validation: today,
    };

    const prevInvoices = db.invoices;
    const prevAuditLogs = db.auditLogs;
    db.invoices[idx] = updated;
    db.counters = nextCounters;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'valider',
      'Invoices',
      prev.id,
      { statut: prev.statut, numero: prev.numero },
      { statut: 'validée', numero: officialNum, total_ttc: updated.total_ttc },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertInvoiceWithAuditInDb({ invoice: updated, auditEntries: [auditEntry], counters: nextCounters }),
      () => {
        db.invoices = prevInvoices;
        db.counters = prevCounters;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated, counters: nextCounters });
  });

  app.post('/api/invoices/:id/credit-note', enforcePermission('manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const origin = db.invoices.find((i) => i.id === req.params.id);
    if (!origin) return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const rawHeaderKey = req.get('Idempotency-Key') || req.get('idempotency-key') || '';
    const idemKey = rawHeaderKey.trim() || (typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : '') || undefined;

    if (idemKey && !persistOverride && usePostgres) {
      const existingIdem = await getIdempotencyKeyInDb(idemKey).catch(() => null);
      if (existingIdem) {
        const existingInv = db.invoices.find((i) => i.id === existingIdem.response.credit_note_id);
        if (existingInv) {
          return res.json({ success: true, replayed: true, data: existingInv, counters: db.counters });
        }
      }
    }

    const plan = planCreditNote({
      origin,
      existingInvoices: db.invoices,
      counters: db.counters,
      requestedAmount: Number(body.amount ?? body.montant),
      motif: typeof body.motif === 'string' ? body.motif : '',
      creditNoteId: `AVOIR-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`,
      settings: db.settings,
      idempotencyKey: idemKey,
    });
    if (!plan.ok) return res.status(plan.status).json({ success: false, error: plan.error });
    if (plan.replayed) {
      return res.json({ success: true, replayed: true, data: plan.creditNote, counters: db.counters });
    }

    const prevInvoices = db.invoices;
    const prevCounters = { ...db.counters };
    const prevAuditLogs = db.auditLogs;
    const prevIdem = db.idempotencyKeys || {};

    db.invoices = [plan.creditNote, ...db.invoices];
    db.counters = plan.counters;
    const idemRecord = plan.idempotencyKey
      ? {
          key: plan.idempotencyKey,
          scope: 'invoice_credit_note',
          response: { credit_note_id: plan.creditNote.id, origin_invoice_id: origin.id },
        }
      : undefined;
    if (idemRecord) {
      db.idempotencyKeys = {
        ...prevIdem,
        [idemRecord.key]: { scope: idemRecord.scope, response: idemRecord.response, createdAt: new Date().toISOString() },
      };
    }

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Invoices',
      plan.creditNote.id,
      { facture_origine_id: origin.id },
      { numero: plan.creditNote.numero, total_ttc: plan.creditNote.total_ttc },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () =>
        upsertInvoiceWithAuditInDb({
          invoice: plan.creditNote,
          auditEntries: [auditEntry],
          counters: plan.counters,
          idempotency: idemRecord,
        }),
      () => {
        db.invoices = prevInvoices;
        db.counters = prevCounters;
        db.auditLogs = prevAuditLogs;
        db.idempotencyKeys = prevIdem;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: plan.creditNote, counters: plan.counters });
  });

  app.delete('/api/invoices/:id', enforcePermission('manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const target = db.invoices.find((i) => i.id === req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    if (target.statut !== 'brouillon') {
      return res.status(409).json({
        success: false,
        error: 'Seules les factures en brouillon peuvent être supprimées. Émettez un avoir pour toute facture validée.',
      });
    }
    const prevInvoices = db.invoices;
    const prevAuditLogs = db.auditLogs;
    db.invoices = db.invoices.filter((i) => i.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Invoices',
      target.id,
      { numero: target.numero, total_ttc: target.total_ttc },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deleteInvoiceWithAuditInDb(target.id, auditEntry),
      () => {
        db.invoices = prevInvoices;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Facture brouillon supprimée.' });
  });

  // Employees
  app.get(
    '/api/employees',
    enforcePermission('manage_employees', 'manage_payroll', 'manage_team_reports', 'manage_projects'),
    async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth!;
      const isComptable = String(auth.user.role || '').toLowerCase() === 'comptable';
      const fullAccess =
        hasPermission(auth.user.role, 'manage_employees', db.roles) ||
        (hasPermission(auth.user.role, 'manage_payroll', db.roles) && !isComptable);

      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
      const departement =
        typeof req.query.departement === 'string' ? req.query.departement.trim() : '';

      let sourceRows: Employee[];
      try {
        if (usePostgres && !persistOverride) {
          sourceRows = await listEmployeesFromDb({
            search: search || undefined,
            statut: statut || undefined,
            departement: departement || undefined,
          });
          if (!search && (!statut || statut === 'all') && (!departement || departement === 'all')) {
            db.employees = sourceRows;
          }
        } else {
          const term = search.toLowerCase();
          sourceRows = db.employees.filter((e) => {
            if (statut && statut !== 'all' && e.statut !== statut) return false;
            if (departement && departement !== 'all' && e.departement !== departement) return false;
            if (term) {
              const hay = `${e.nom || ''} ${e.prenom || ''} ${e.matricule || ''} ${e.poste || ''} ${e.email || ''} ${e.departement || ''}`.toLowerCase();
              if (!hay.includes(term)) return false;
            }
            return true;
          });
        }
      } catch (err) {
        console.error(`[DEVNAPP Server] Failed to list employees: ${sanitizeServerErrorName(err)}`);
        return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
      }

      const finalRows = fullAccess
        ? sourceRows
        : sourceRows.map((e) => ({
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

      const page = applyOptionalPagination(finalRows, req.query as Record<string, unknown>);
      if (!page.valid) return res.status(400).json({ success: false, error: page.error });
      return res.json(
        page.paginated
          ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
          : { success: true, data: page.data }
      );
    }
  );
  const generateNextEmployeeMatricule = (): string => {
    let maxNum = 0;
    for (const e of db.employees) {
      const m = /^MAT-(\d+)$/i.exec((e.matricule || '').trim());
      if (m) {
        const n = Number.parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    }
    let next = maxNum + 1;
    let candidate = `MAT-${String(next).padStart(3, '0')}`;
    const taken = new Set(db.employees.map((e) => (e.matricule || '').trim().toUpperCase()));
    while (taken.has(candidate.toUpperCase())) {
      next += 1;
      candidate = `MAT-${String(next).padStart(3, '0')}`;
    }
    return candidate;
  };

  app.post('/api/employees', enforcePermission('manage_employees'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const nom = typeof body.nom === 'string' ? body.nom.trim() : '';
    const prenom = typeof body.prenom === 'string' ? body.prenom.trim() : '';
    if (!nom || !prenom) {
      return res.status(400).json({ success: false, error: 'Nom et prénom sont obligatoires.' });
    }
    const normalizedBody: Record<string, unknown> = {
      ...body,
      nom: sanitizeForSheet(nom),
      prenom: sanitizeForSheet(prenom),
      email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
      telephone: typeof body.telephone === 'string' ? body.telephone.trim() : '',
    };
    const validCheck = validateEmployeeFields(normalizedBody);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.employees.some((e) => e.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un employé avec cet identifiant existe déjà.' });
    }
    const requestedMatricule = typeof body.matricule === 'string' ? body.matricule.trim() : '';
    const finalMatricule =
      requestedMatricule && !db.employees.some((e) => (e.matricule || '').trim().toUpperCase() === requestedMatricule.toUpperCase())
        ? requestedMatricule
        : generateNextEmployeeMatricule();
    const today = new Date().toISOString().split('T')[0];
    const employee = {
      ...(normalizedBody as any),
      id: requestedId || generateNextId('EMP'),
      matricule: finalMatricule,
      statut: normalizedBody.statut || 'actif',
      type_contrat: normalizedBody.type_contrat || 'CDI',
      mode_paiement: normalizedBody.mode_paiement || 'virement',
      salaire_brut_base: Number(normalizedBody.salaire_brut_base) || 0,
      salaire_net_base: Number(normalizedBody.salaire_net_base) || 0,
      hourly_cost: Number(normalizedBody.hourly_cost) || 0,
      date_embauche: (normalizedBody.date_embauche as string) || today,
      created_at: today,
    };
    const prevAuditLogs = db.auditLogs;
    db.employees.push(employee);
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Employees',
      employee.id,
      null,
      { id: employee.id, matricule: employee.matricule, nom: employee.nom, prenom: employee.prenom, poste: employee.poste },
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.employees = db.employees.filter((e) => e.id !== employee.id);
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: employee });
  });

  app.put('/api/employees/:id', enforcePermission('manage_employees'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.employees.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Employé introuvable.' });
    const rawBody = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const motif = typeof rawBody.motif === 'string' ? rawBody.motif.trim().slice(0, 500) : '';
    const { motif: _motif, id: _id, created_at: _createdAt, ...body } = rawBody;
    if (typeof body.nom === 'string') body.nom = sanitizeForSheet(body.nom.trim());
    if (typeof body.prenom === 'string') body.prenom = sanitizeForSheet(body.prenom.trim());
    if (typeof body.email === 'string') body.email = body.email.trim().toLowerCase();
    if (typeof body.telephone === 'string') body.telephone = body.telephone.trim();
    const validCheck = validateEmployeeFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });

    const prev = db.employees[idx];
    const updated = { ...prev, ...(body as any), id: prev.id, created_at: prev.created_at };
    if (body.matricule && typeof body.matricule === 'string') {
      const matUpper = body.matricule.trim().toUpperCase();
      const matClash = db.employees.some((e, i) => i !== idx && (e.matricule || '').trim().toUpperCase() === matUpper);
      if (matClash) {
        return res.status(409).json({ success: false, error: 'Ce matricule est déjà utilisé par un autre employé.' });
      }
      updated.matricule = body.matricule.trim();
    }

    const today = new Date().toISOString().split('T')[0];
    let historyEntry: (typeof db.employeeHistory)[number] | null = null;
    if (
      (body.salaire_brut_base !== undefined && Number(body.salaire_brut_base) !== prev.salaire_brut_base) ||
      (body.poste !== undefined && body.poste !== prev.poste) ||
      (body.type_contrat !== undefined && body.type_contrat !== prev.type_contrat) ||
      (body.statut !== undefined && body.statut !== prev.statut)
    ) {
      const histType: 'salaire' | 'changement poste' | 'contrat' =
        body.salaire_brut_base !== undefined && Number(body.salaire_brut_base) !== prev.salaire_brut_base
          ? 'salaire'
          : body.poste !== undefined && body.poste !== prev.poste
          ? 'changement poste'
          : 'contrat';
      const oldVal =
        histType === 'salaire'
          ? `${prev.salaire_brut_base} DH`
          : histType === 'changement poste'
          ? prev.poste
          : body.statut !== undefined && body.statut !== prev.statut
          ? prev.statut
          : prev.type_contrat;
      const newVal =
        histType === 'salaire'
          ? `${updated.salaire_brut_base} DH`
          : histType === 'changement poste'
          ? updated.poste
          : body.statut !== undefined && body.statut !== prev.statut
          ? updated.statut
          : updated.type_contrat;
      historyEntry = {
        id: generateNextId('HIST'),
        employee_id: prev.id,
        type: histType,
        ancienne_valeur: String(oldVal ?? ''),
        nouvelle_valeur: String(newVal ?? ''),
        date_effet: today,
        motif: motif || (body.statut !== undefined && body.statut !== prev.statut ? `Changement de statut : ${updated.statut}` : 'Mise à jour RH'),
        created_at: today,
      };
    }

    const prevHistory = db.employeeHistory;
    const prevAuditLogs = db.auditLogs;
    db.employees[idx] = updated;
    if (historyEntry) {
      db.employeeHistory = [historyEntry, ...db.employeeHistory];
    }
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Employees',
      prev.id,
      { poste: prev.poste, salaire_brut_base: prev.salaire_brut_base, statut: prev.statut },
      { poste: updated.poste, salaire_brut_base: updated.salaire_brut_base, statut: updated.statut, motif },
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.employees[idx] = prev;
      db.employeeHistory = prevHistory;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.json({ success: true, data: updated, historyEntry });
  });

  app.delete('/api/employees/:id', enforcePermission('manage_employees'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.employees.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Employé introuvable.' });
    const target = db.employees[idx];

    const hasPayrolls = db.payrolls.some((p) => p.employee_id === target.id);
    const hasLinkedUser = db.users.some((u) => u.employee_id === target.id);
    if (hasPayrolls || hasLinkedUser) {
      return res.status(409).json({
        success: false,
        error: hasPayrolls
          ? 'Impossible de supprimer cet employé car il possède des bulletins de paie. Utilisez "Suspendre" à la place.'
          : 'Impossible de supprimer cet employé car il est lié à un compte utilisateur actif. Utilisez "Suspendre" à la place.',
      });
    }

    const prevEmployees = db.employees;
    const prevAuditLogs = db.auditLogs;
    db.employees = prevEmployees.filter((e) => e.id !== target.id);
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Employees',
      target.id,
      { id: target.id, matricule: target.matricule, nom: target.nom, prenom: target.prenom },
      null,
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.employees = prevEmployees;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.json({ success: true, message: 'Employé supprimé.' });
  });

  app.get('/api/employees/:id/history', enforcePermission('manage_employees'), async (req, res) => {
    const employeeId = req.params.id;
    const emp = db.employees.find((e) => e.id === employeeId);
    if (!emp) {
      return res.status(404).json({ success: false, error: 'Employé introuvable.' });
    }
    let rows = db.employeeHistory
      .filter((h) => h.employee_id === employeeId)
      .sort((a, b) => (b.date_effet || b.created_at || '').localeCompare(a.date_effet || a.created_at || ''));
    if (usePostgres && !persistOverride) {
      try {
        rows = await listEmployeeHistoryFromDb(employeeId);
      } catch (err) {
        console.error(`[DEVNAPP Server] Failed to list employee history: ${sanitizeServerErrorName(err)}`);
        return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
      }
    }
    res.json({ success: true, data: rows });
  });

  // Payrolls (Paie) — direct Drizzle persistence, workflow locks, comptable totals-only privacy
  app.get('/api/payrolls', enforcePermission('manage_payroll', 'view_reports_exports'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const isComptable = String(auth.user.role || '').toLowerCase() === 'comptable';
    const mois = typeof req.query.mois === 'string' ? req.query.mois.trim() : '';
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const employeeId = typeof req.query.employee_id === 'string' ? req.query.employee_id.trim() : '';
    const departement = typeof req.query.departement === 'string' ? req.query.departement.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    let sourceRows: Payroll[];
    try {
      if (usePostgres && !persistOverride) {
        sourceRows = await listPayrollsFromDb({
          mois: mois || undefined,
          statut: statut || undefined,
          employeeId: employeeId || undefined,
          departement: departement || undefined,
          search: search || undefined,
        });
        if (!mois && (!statut || statut === 'all') && !employeeId && (!departement || departement === 'all') && !search) {
          db.payrolls = sourceRows;
        }
      } else {
        const empById = new Map(db.employees.map((e) => [e.id, e]));
        const term = search.toLowerCase();
        sourceRows = db.payrolls.filter((p) => {
          if (mois && mois !== 'all' && p.mois !== mois) return false;
          if (statut && statut !== 'all' && p.statut !== statut) return false;
          if (employeeId && employeeId !== 'all' && p.employee_id !== employeeId) return false;
          const emp = empById.get(p.employee_id);
          if (departement && departement !== 'all' && emp?.departement !== departement) return false;
          if (term) {
            const hay = `${p.id || ''} ${p.mois || ''} ${emp?.nom || ''} ${emp?.prenom || ''} ${emp?.matricule || ''} ${emp?.poste || ''}`.toLowerCase();
            if (!hay.includes(term)) return false;
          }
          return true;
        });
      }
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to list payrolls: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }

    const totals = {
      count: sourceRows.length,
      salaire_brut: round2(sourceRows.reduce((s, p) => s + (Number(p.salaire_brut) || 0), 0)),
      cnss_salarie: round2(sourceRows.reduce((s, p) => s + (Number(p.cnss_salarie) || 0), 0)),
      amo: round2(sourceRows.reduce((s, p) => s + (Number(p.amo) || 0), 0)),
      ir: round2(sourceRows.reduce((s, p) => s + (Number(p.ir) || 0), 0)),
      net_a_payer: round2(sourceRows.reduce((s, p) => s + (Number(p.net_a_payer) || 0), 0)),
    };

    if (isComptable) {
      return res.json({
        success: true,
        data: [],
        totalsOnly: true,
        totals,
        total: 0,
        limit: 0,
        offset: 0,
      });
    }

    const page = applyOptionalPagination(sourceRows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    return res.json(
      page.paginated
        ? { success: true, data: page.data, totals, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data, totals }
    );
  });

  app.post('/api/payrolls/generate', enforcePermission('manage_payroll'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (String(auth.user.role || '').toLowerCase() === 'comptable') {
      return res.status(403).json({ success: false, error: 'Le rôle comptable a un accès en lecture seule (totaux uniquement) sur la paie.' });
    }
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const mois = typeof body.mois === 'string' ? body.mois.trim() : '';
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mois)) {
      return res.status(400).json({ success: false, error: 'mois invalide (format YYYY-MM requis).' });
    }
    const result = buildMonthlyPayrollBatch({
      monthStr: mois,
      employees: db.employees,
      siteVisits: db.siteVisits,
      existingPayrolls: db.payrolls,
      attendanceRecords: db.attendanceRecords,
      settings: db.settings,
    });
    const monthRows = result.payrolls.filter((p) => p.mois === mois);
    const prevPayrolls = db.payrolls;
    const prevAuditLogs = db.auditLogs;
    db.payrolls = result.payrolls;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Payrolls',
      mois,
      null,
      { created: result.created, updated: result.updated, preserved: result.preserved },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertPayrollsBatchWithAuditInDb(monthRows, auditEntry),
      () => {
        db.payrolls = prevPayrolls;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(200).json({
      success: true,
      data: monthRows,
      summary: { created: result.created, updated: result.updated, preserved: result.preserved },
    });
  });

  app.post('/api/payrolls', enforcePermission('manage_payroll'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (String(auth.user.role || '').toLowerCase() === 'comptable') {
      return res.status(403).json({ success: false, error: 'Le rôle comptable ne peut pas créer de bulletin de paie.' });
    }
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.employee_id || !body.mois) {
      return res.status(400).json({ success: false, error: 'employee_id et mois sont obligatoires.' });
    }
    const validCheck = validatePayrollFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.payrolls.some((p) => p.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un bulletin de paie avec cet identifiant existe déjà.' });
    }
    const payroll: Payroll = {
      ...(body as any),
      id: requestedId || generateNextId('PAY', db.payrolls.map((p) => p.id)),
      statut: (body.statut as Payroll['statut']) || 'brouillon',
    };
    const prevPayrolls = db.payrolls;
    const prevAuditLogs = db.auditLogs;
    db.payrolls = [payroll, ...db.payrolls];
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Payrolls',
      payroll.id,
      null,
      { id: payroll.id, employee_id: payroll.employee_id, mois: payroll.mois, net_a_payer: payroll.net_a_payer },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertPayrollWithAuditInDb(payroll, auditEntry).then(() => undefined),
      () => {
        db.payrolls = prevPayrolls;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: payroll });
  });

  app.put('/api/payrolls/:id', enforcePermission('manage_payroll'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (String(auth.user.role || '').toLowerCase() === 'comptable') {
      return res.status(403).json({ success: false, error: 'Le rôle comptable ne peut pas modifier de bulletin de paie.' });
    }
    const idx = db.payrolls.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Bulletin de paie introuvable.' });
    const prev = db.payrolls[idx];
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validatePayrollFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });

    const nextStatus = typeof body.statut === 'string' ? (body.statut as Payroll['statut']) : prev.statut;
    const variableKeys = ['primes', 'heures_sup', 'indemnites_deplacement', 'avances', 'autres_retenues', 'salaire_brut', 'cnss_salarie', 'amo', 'ir', 'net_a_payer'];
    const touchesFinancials = variableKeys.some((k) => body[k] !== undefined);

    if (prev.statut === 'payée') {
      return res.status(409).json({ success: false, error: 'Ce bulletin est déjà payé et verrouillé.' });
    }
    if (prev.statut === 'validée' && (touchesFinancials || nextStatus === 'brouillon')) {
      return res.status(409).json({ success: false, error: 'Un bulletin validé ne peut plus être modifié. Seul le passage en "payée" est autorisé.' });
    }
    if (prev.statut === 'brouillon' && nextStatus === 'payée') {
      return res.status(400).json({ success: false, error: 'Un bulletin doit être validé avant d’être marqué payé.' });
    }

    let updated: Payroll;
    if (
      prev.statut === 'brouillon' &&
      (body.primes !== undefined ||
        body.heures_sup !== undefined ||
        body.indemnites_deplacement !== undefined ||
        body.avances !== undefined ||
        body.autres_retenues !== undefined)
    ) {
      const emp = db.employees.find((e) => e.id === prev.employee_id);
      const calcRes = recalculatePayrollRecord({
        payroll: prev,
        employee: emp,
        updates: {
          primes: body.primes !== undefined ? Number(body.primes) : undefined,
          heures_sup: body.heures_sup !== undefined ? Number(body.heures_sup) : undefined,
          indemnites_deplacement:
            body.indemnites_deplacement !== undefined ? Number(body.indemnites_deplacement) : undefined,
          avances: body.avances !== undefined ? Number(body.avances) : undefined,
          autres_retenues: body.autres_retenues !== undefined ? Number(body.autres_retenues) : undefined,
        },
        settings: db.settings,
      });
      if (!calcRes.success || !calcRes.payroll) {
        return res.status(400).json({ success: false, error: calcRes.error || 'Calcul de paie invalide.' });
      }
      updated = {
        ...calcRes.payroll,
        statut: nextStatus,
        date_paiement: typeof body.date_paiement === 'string' ? body.date_paiement : calcRes.payroll.date_paiement,
      };
    } else {
      updated = {
        ...prev,
        ...(body as any),
        id: prev.id,
        employee_id: prev.employee_id,
        mois: prev.mois,
        statut: nextStatus,
      };
    }

    if (prev.statut === 'validée' && nextStatus === 'payée' && !updated.date_paiement) {
      updated.date_paiement = new Date().toISOString().split('T')[0];
    }

    let autoExpense: Expense | null = null;
    if (prev.statut === 'brouillon' && nextStatus === 'validée' && !updated.expense_id) {
      const emp = db.employees.find((e) => e.id === updated.employee_id);
      const expId = `EXP-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 4).toUpperCase()}`;
      autoExpense = {
        id: expId,
        date: new Date().toISOString().split('T')[0],
        categorie_id: 'CAT-001',
        libelle: `Salaire ${updated.mois} - ${emp ? emp.prenom + ' ' + emp.nom : updated.employee_id}`,
        fournisseur: emp ? `${emp.prenom} ${emp.nom}` : 'Salarié',
        montant_ht: updated.salaire_brut,
        tva: 0,
        montant_ttc: updated.salaire_brut,
        mode_paiement: emp?.mode_paiement || 'virement',
        recurrente: true,
        periodicite: 'mensuelle',
        source: 'paie',
        payroll_id: updated.id,
        statut: 'validée',
        valide_par: auth.user.name,
        created_at: new Date().toISOString().split('T')[0],
      };
      updated = { ...updated, expense_id: expId };
    }

    const prevPayrolls = db.payrolls;
    const prevExpenses = db.expenses;
    const prevAuditLogs = db.auditLogs;
    db.payrolls[idx] = updated;
    if (autoExpense) {
      db.expenses = [autoExpense, ...db.expenses];
    }
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      prev.statut === 'brouillon' && nextStatus === 'validée'
        ? 'valider'
        : prev.statut === 'validée' && nextStatus === 'payée'
        ? 'paiement'
        : 'modifier',
      'Payrolls',
      prev.id,
      { statut: prev.statut, net_a_payer: prev.net_a_payer },
      { statut: updated.statut, net_a_payer: updated.net_a_payer, expense_id: updated.expense_id },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => validatePayrollWithExpenseAndAuditInDb(updated, autoExpense, auditEntry),
      () => {
        db.payrolls = prevPayrolls;
        db.expenses = prevExpenses;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated, expense: autoExpense });
  });

  app.delete('/api/payrolls/:id', enforcePermission('manage_payroll'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (String(auth.user.role || '').toLowerCase() === 'comptable') {
      return res.status(403).json({ success: false, error: 'Le rôle comptable ne peut pas supprimer de bulletin de paie.' });
    }
    const target = db.payrolls.find((p) => p.id === req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'Bulletin de paie introuvable.' });
    if (target.statut !== 'brouillon') {
      return res.status(409).json({
        success: false,
        error: 'Seul un bulletin en brouillon peut être supprimé.',
      });
    }
    const prevPayrolls = db.payrolls;
    const prevAuditLogs = db.auditLogs;
    db.payrolls = db.payrolls.filter((p) => p.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Payrolls',
      target.id,
      { id: target.id, employee_id: target.employee_id, mois: target.mois },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deletePayrollWithAuditInDb(target.id, auditEntry),
      () => {
        db.payrolls = prevPayrolls;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Bulletin supprimé.' });
  });

  // Quotes (Devis)
  app.get('/api/quotes', enforcePermission('manage_quotes', 'manage_invoices', 'view_reports_exports'), (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const rows = db.quotes.filter((q) => {
      if (statut && statut !== 'all' && q.statut !== statut) return false;
      if (clientId && clientId !== 'all' && q.client_id !== clientId) return false;
      if (from && q.date_emission < from) return false;
      if (to && q.date_emission > to) return false;
      if (search) {
        const hay = `${q.id || ''} ${q.numero || ''} ${q.notes || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });
  app.post('/api/quotes', enforcePermission('manage_quotes'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const validCheck = validateQuoteFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.quotes.some((q) => q.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un devis avec cet identifiant existe déjà.' });
    }

    const quoteId = requestedId || generateNextId('QUO', db.quotes.map((q) => q.id));
    const computed = computeServerQuoteFields(body, db.settings, quoteId);
    const today = new Date().toISOString().split('T')[0];
    const year = today.slice(0, 4);
    const prevCounters = { ...db.counters };
    const nextQuoteNum = (db.counters.quote || 0) + 1;
    const nextCounters = { ...db.counters, quote: nextQuoteNum };
    const numero =
      typeof body.numero === 'string' && body.numero.trim()
        ? body.numero.trim()
        : `DE-${year}-${String(nextQuoteNum).padStart(4, '0')}`;

    const quote: Quote = {
      ...(body as any),
      id: quoteId,
      numero,
      client_id: String(body.client_id).trim(),
      date_emission: typeof body.date_emission === 'string' && body.date_emission.trim() ? body.date_emission.trim() : today,
      date_validite: typeof body.date_validite === 'string' && body.date_validite.trim() ? body.date_validite.trim() : today,
      statut: (body.statut as Quote['statut']) || 'envoyé',
      items: computed.items,
      taux_tva: computed.taux_tva,
      total_ht: computed.total_ht,
      montant_tva: computed.montant_tva,
      total_ttc: computed.total_ttc,
      notes: body.notes !== undefined ? sanitizeForSheet(String(body.notes)) : '',
    };

    const prevQuotes = db.quotes;
    const prevAuditLogs = db.auditLogs;
    db.quotes = [quote, ...db.quotes];
    db.counters = nextCounters;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Quotes',
      quote.id,
      null,
      { numero: quote.numero, client_id: quote.client_id, total_ttc: quote.total_ttc },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertQuoteWithAuditInDb({ quote, auditEntries: [auditEntry], counters: nextCounters }),
      () => {
        db.quotes = prevQuotes;
        db.counters = prevCounters;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: quote, counters: nextCounters });
  });

  app.put('/api/quotes/:id', enforcePermission('manage_quotes'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.quotes.findIndex((q) => q.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Devis introuvable.' });
    const prev = db.quotes[idx];
    if (prev.statut === 'converti') {
      return res.status(409).json({ success: false, error: 'Un devis déjà converti en facture ne peut plus être modifié.' });
    }
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateQuoteFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });

    const computed = computeServerQuoteFields(body, db.settings, prev.id, prev);
    const updated: Quote = {
      ...prev,
      ...(body as any),
      id: prev.id,
      numero: prev.numero,
      items: computed.items,
      taux_tva: computed.taux_tva,
      total_ht: computed.total_ht,
      montant_tva: computed.montant_tva,
      total_ttc: computed.total_ttc,
    };

    const prevQuotes = db.quotes;
    const prevAuditLogs = db.auditLogs;
    db.quotes[idx] = updated;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Quotes',
      prev.id,
      { statut: prev.statut, total_ttc: prev.total_ttc },
      { statut: updated.statut, total_ttc: updated.total_ttc },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertQuoteWithAuditInDb({ quote: updated, auditEntries: [auditEntry] }),
      () => {
        db.quotes = prevQuotes;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated });
  });

  app.delete('/api/quotes/:id', enforcePermission('manage_quotes'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.quotes.findIndex((q) => q.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Devis introuvable.' });
    const target = db.quotes[idx];
    if (target.statut === 'converti') {
      return res.status(409).json({
        success: false,
        error: 'Impossible de supprimer un devis déjà converti en facture.',
      });
    }
    const prevQuotes = db.quotes;
    const prevAuditLogs = db.auditLogs;
    db.quotes = prevQuotes.filter((q) => q.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Quotes',
      target.id,
      { numero: target.numero, statut: target.statut, total_ttc: target.total_ttc },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deleteQuoteWithAuditInDb(target.id, auditEntry),
      () => {
        db.quotes = prevQuotes;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Devis supprimé.' });
  });
  const handleQuoteAcceptConvert = async (req: Request, res: Response) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.quotes.findIndex((q) => q.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Devis introuvable.' });
    const quote = db.quotes[idx];
    const rawHeaderKey = req.get('Idempotency-Key') || req.get('idempotency-key') || '';
    const idemKey = rawHeaderKey.trim() || `quote-accept:${quote.id}`;

    if (!persistOverride && usePostgres) {
      const existingIdem = await getIdempotencyKeyInDb(idemKey).catch(() => null);
      if (existingIdem) {
        const inv = db.invoices.find((i) => i.id === existingIdem.response.invoice_id);
        if (inv) {
          return res.json({ success: true, replayed: true, quote, invoice: inv });
        }
      }
    }

    const plan = planQuoteAcceptanceToInvoice({
      quote,
      existingInvoices: db.invoices,
      settings: db.settings,
      invoiceId: `INV-QUO-${quote.id}`,
      idempotencyKey: idemKey,
    });
    if (!plan.ok) return res.status(plan.status).json({ success: false, error: plan.error });
    if (plan.replayed) {
      return res.json({ success: true, replayed: true, quote: plan.quote, invoice: plan.invoice });
    }

    const prevQuotes = db.quotes;
    const prevInvoices = db.invoices;
    const prevAuditLogs = db.auditLogs;
    const prevIdem = db.idempotencyKeys || {};

    db.quotes[idx] = plan.quote;
    db.invoices = [plan.invoice, ...db.invoices];
    const idemRecord = {
      key: plan.idempotencyKey,
      scope: 'quote_accept',
      response: { quote_id: quote.id, invoice_id: plan.invoice.id },
    };
    db.idempotencyKeys = {
      ...prevIdem,
      [idemRecord.key]: { scope: idemRecord.scope, response: idemRecord.response, createdAt: new Date().toISOString() },
    };

    const invAudit = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Invoices',
      plan.invoice.id,
      null,
      { from_quote: quote.numero, total_ttc: plan.invoice.total_ttc, statut: plan.invoice.statut },
      req.ip || 'server'
    );
    const quoAudit = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'valider',
      'Quotes',
      quote.id,
      { statut: quote.statut },
      { statut: 'converti', converted_invoice_id: plan.invoice.id },
      req.ip || 'server'
    );

    const saved = await runDrizzleMutationOrRespondError(
      res,
      () =>
        convertQuoteToInvoiceTransactionInDb({
          quote: plan.quote,
          invoice: plan.invoice,
          auditEntries: [invAudit, quoAudit],
          idempotency: idemRecord,
        }),
      () => {
        db.quotes = prevQuotes;
        db.invoices = prevInvoices;
        db.auditLogs = prevAuditLogs;
        db.idempotencyKeys = prevIdem;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, replayed: false, quote: plan.quote, invoice: plan.invoice });
  };
  app.post('/api/quotes/:id/accept', enforcePermission('manage_quotes', 'manage_invoices'), handleQuoteAcceptConvert);
  app.post('/api/quotes/:id/convert', enforcePermission('manage_quotes', 'manage_invoices'), handleQuoteAcceptConvert);

  // Payments (Paiements) — Rule 3: transactional balance & status update + idempotency
  app.get('/api/payments', enforcePermission('manage_invoices', 'manage_reminders', 'view_reports_exports'), (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const rows = db.payments.filter((p) => {
      if (statut && statut !== 'all' && p.statut !== statut) return false;
      if (clientId && clientId !== 'all' && p.client_id !== clientId) return false;
      if (from && p.date_paiement < from) return false;
      if (to && p.date_paiement > to) return false;
      if (search) {
        const hay = `${p.id || ''} ${p.reference || ''} ${p.invoice_id || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });

  app.post('/api/payments', enforcePermission('manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const invIdx = db.invoices.findIndex((i) => i.id === String(body.invoice_id));
    if (invIdx === -1) return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    const targetInvoice = db.invoices[invIdx];

    if (!body.client_id) {
      body.client_id = targetInvoice.client_id;
    }
    if (!body.invoice_id || !body.client_id) {
      return res.status(400).json({ success: false, error: 'invoice_id et client_id sont obligatoires.' });
    }

    const rawHeaderKey = req.get('Idempotency-Key') || req.get('idempotency-key') || '';
    const idemKey = rawHeaderKey.trim() || (typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : '') || undefined;

    if (idemKey && !persistOverride && usePostgres) {
      const existingIdem = await getIdempotencyKeyInDb(idemKey).catch(() => null);
      if (existingIdem) {
        const existingPay = db.payments.find((p) => p.id === existingIdem.response.payment_id);
        const existingInv = db.invoices.find((i) => i.id === existingIdem.response.invoice_id);
        if (existingPay && existingInv) {
          return res.json({ success: true, replayed: true, data: existingPay, invoice: existingInv });
        }
      }
    }

    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.payments.some((p) => p.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un paiement avec cet identifiant existe déjà.' });
    }

    const plan = planPaymentReconciliation({
      invoice: targetInvoice,
      existingPayments: db.payments,
      paymentId: requestedId || generateNextId('PAY', db.payments.map((p) => p.id)),
      montant: Number(body.montant),
      mode: (body.mode as Payment['mode']) || 'virement',
      reference: String(body.reference || ''),
      banque: String(body.banque || ''),
      datePaiement: typeof body.date_paiement === 'string' ? body.date_paiement : new Date().toISOString().split('T')[0],
      actorId: auth.user.id,
      justificatifUrl: typeof body.justificatif_url === 'string' ? body.justificatif_url : undefined,
      idempotencyKey: idemKey,
    });
    if (!plan.ok) return res.status(plan.status).json({ success: false, error: plan.error });
    if (plan.replayed) {
      return res.json({ success: true, replayed: true, data: plan.payment, invoice: plan.invoice });
    }

    const prevPayments = db.payments;
    const prevInvoices = db.invoices;
    const prevAuditLogs = db.auditLogs;
    const prevIdem = db.idempotencyKeys || {};

    db.payments = [plan.payment, ...db.payments];
    db.invoices[invIdx] = plan.invoice;
    const idemRecord = plan.idempotencyKey
      ? {
          key: plan.idempotencyKey,
          scope: 'payment_record',
          response: { payment_id: plan.payment.id, invoice_id: plan.invoice.id },
        }
      : undefined;
    if (idemRecord) {
      db.idempotencyKeys = {
        ...prevIdem,
        [idemRecord.key]: { scope: idemRecord.scope, response: idemRecord.response, createdAt: new Date().toISOString() },
      };
    }

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'paiement',
      'Payments',
      plan.payment.id,
      { reste_a_payer: targetInvoice.reste_a_payer, statut: targetInvoice.statut },
      {
        invoice_id: plan.invoice.id,
        montant: plan.payment.montant,
        reste_a_payer: plan.invoice.reste_a_payer,
        statut: plan.invoice.statut,
      },
      req.ip || 'server'
    );

    const saved = await runDrizzleMutationOrRespondError(
      res,
      () =>
        recordPaymentTransactionInDb({
          payment: plan.payment,
          invoice: plan.invoice,
          auditEntry,
          idempotency: idemRecord,
        }),
      () => {
        db.payments = prevPayments;
        db.invoices = prevInvoices;
        db.auditLogs = prevAuditLogs;
        db.idempotencyKeys = prevIdem;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: plan.payment, invoice: plan.invoice });
  });

  const recalculateInvoiceFromPayments = (invoiceId: string): Invoice | undefined => {
    const invIdx = db.invoices.findIndex((i) => i.id === invoiceId);
    if (invIdx === -1) return undefined;
    const parentInv = db.invoices[invIdx];
    const totalPaid = round2(
      db.payments
        .filter((p) => p.invoice_id === invoiceId && p.statut === 'encaissé')
        .reduce((sum, p) => sum + (Number(p.montant) || 0), 0)
    );
    const newReste = round2(Math.max(0, (Number(parentInv.total_ttc) || 0) - totalPaid));
    const nextStatut: Invoice['statut'] =
      parentInv.statut === 'annulée'
        ? 'annulée'
        : newReste <= 0.01 && totalPaid > 0
        ? 'payée'
        : totalPaid > 0
        ? 'payée partiellement'
        : 'validée';
    const updatedInvoice: Invoice = {
      ...parentInv,
      montant_paye: totalPaid,
      reste_a_payer: newReste,
      statut: nextStatut,
    };
    db.invoices[invIdx] = updatedInvoice;
    return updatedInvoice;
  };

  app.put('/api/payments/:id', enforcePermission('manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.payments.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Paiement introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validatePaymentFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.payments[idx];
    const updated: Payment = { ...prev, ...(body as any), id: prev.id, invoice_id: prev.invoice_id, montant: prev.montant };
    const prevPayments = db.payments;
    const prevInvoices = db.invoices;
    const prevAuditLogs = db.auditLogs;

    db.payments = db.payments.map((p, i) => (i === idx ? updated : p));
    const updatedInvoice = recalculateInvoiceFromPayments(prev.invoice_id);

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Payments',
      prev.id,
      { statut: prev.statut, reference: prev.reference },
      {
        statut: updated.statut,
        reference: updated.reference,
        ...(updatedInvoice
          ? {
              invoice_id: updatedInvoice.id,
              montant_paye: updatedInvoice.montant_paye,
              reste_a_payer: updatedInvoice.reste_a_payer,
              invoice_statut: updatedInvoice.statut,
            }
          : {}),
      },
      req.ip || 'server'
    );
    const rollback = () => {
      db.payments = prevPayments;
      db.invoices = prevInvoices;
      db.auditLogs = prevAuditLogs;
    };
    const saved = updatedInvoice
      ? await runDrizzleMutationOrRespondError(
          res,
          () =>
            recordPaymentTransactionInDb({
              payment: updated,
              invoice: updatedInvoice,
              auditEntry,
            }),
          rollback
        )
      : await persistOrRespondError(res, rollback);
    if (!saved) return;
    res.json({ success: true, data: updated, ...(updatedInvoice ? { invoice: updatedInvoice } : {}) });
  });

  app.delete('/api/payments/:id', enforcePermission('manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.payments.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Paiement introuvable.' });
    const target = db.payments[idx];
    const prevPayments = db.payments;
    const prevInvoices = db.invoices;
    const prevAuditLogs = db.auditLogs;

    db.payments = prevPayments.filter((p) => p.id !== target.id);
    const updatedInvoice = recalculateInvoiceFromPayments(target.invoice_id);

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Payments',
      target.id,
      { invoice_id: target.invoice_id, montant: target.montant, statut: target.statut },
      updatedInvoice
        ? {
            invoice_id: updatedInvoice.id,
            montant_paye: updatedInvoice.montant_paye,
            reste_a_payer: updatedInvoice.reste_a_payer,
            invoice_statut: updatedInvoice.statut,
          }
        : null,
      req.ip || 'server'
    );
    const rollback = () => {
      db.payments = prevPayments;
      db.invoices = prevInvoices;
      db.auditLogs = prevAuditLogs;
    };
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () =>
        deletePaymentWithInvoiceAndAuditInDb({
          paymentId: target.id,
          invoice: updatedInvoice,
          auditEntry,
        }),
      rollback
    );
    if (!saved) return;
    res.json({
      success: true,
      message: 'Paiement supprimé.',
      ...(updatedInvoice ? { invoice: updatedInvoice } : {}),
    });
  });

  // Rule 5: Overdue invoice reminders (computed from DB dates + persisted sent reminders)
  app.get('/api/reminders', enforcePermission('manage_reminders', 'manage_invoices', 'view_reports_exports'), async (req, res) => {
    const today =
      typeof req.query.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.today.trim())
        ? req.query.today.trim()
        : new Date().toISOString().split('T')[0];
    const onlyEligible = req.query.eligible === 'true' || req.query.eligible === '1';

    let history: PaymentReminder[] = Array.isArray(db.paymentReminders) ? db.paymentReminders : [];
    try {
      if (usePostgres && !persistOverride) {
        history = await listPaymentRemindersFromDb();
        db.paymentReminders = history;
      }
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to list reminders: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }

    const overdueAll = computeOverdueReminders({
      invoices: db.invoices,
      clients: db.clients,
      reminders: history,
      settings: db.settings,
      today,
    });
    const overdue = onlyEligible ? overdueAll.filter((r) => r.eligible_for_reminder) : overdueAll;
    const page = applyOptionalPagination(overdue, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset, history, reminder_delay_days: db.settings.reminder_delay_days }
        : { success: true, data: page.data, history, reminder_delay_days: db.settings.reminder_delay_days }
    );
  });

  app.post('/api/reminders', enforcePermission('manage_reminders', 'manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const invoiceId = typeof body.invoice_id === 'string' ? body.invoice_id.trim() : '';
    const type = body.type === 'email' ? 'email' : body.type === 'whatsapp' ? 'whatsapp' : '';
    if (!invoiceId || !type) {
      return res.status(400).json({ success: false, error: 'invoice_id et type (whatsapp/email) sont obligatoires.' });
    }
    const invoice = db.invoices.find((i) => i.id === invoiceId);
    if (!invoice) return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    if (invoice.type === 'avoir' || !['validée', 'payée partiellement'].includes(invoice.statut) || invoice.reste_a_payer <= 0) {
      return res.status(409).json({ success: false, error: 'Cette facture ne nécessite pas de relance.' });
    }

    const rawHeaderKey = req.get('Idempotency-Key') || req.get('idempotency-key') || '';
    const idemKey = rawHeaderKey.trim() || (typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : '') || undefined;
    const prevReminders = Array.isArray(db.paymentReminders) ? db.paymentReminders : [];
    if (idemKey) {
      const existing = prevReminders.find((r) => r.idempotency_key === idemKey);
      if (existing) return res.json({ success: true, replayed: true, data: existing });
    }

    const client = db.clients.find((c) => c.id === invoice.client_id);
    const reminder: PaymentReminder = {
      id: `REM-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`,
      invoice_id: invoice.id,
      client_id: invoice.client_id,
      date_envoi: new Date().toISOString().replace('T', ' ').slice(0, 16),
      type,
      destinataire: sanitizeForSheet(
        String(body.destinataire || (type === 'email' ? client?.email : client?.telephone) || '')
      ),
      message: sanitizeForSheet(String(body.message || '')).slice(0, 2000),
      statut: 'envoyé',
      ...(idemKey ? { idempotency_key: idemKey } : {}),
    };

    const prevAuditLogs = db.auditLogs;
    const prevIdem = db.idempotencyKeys || {};
    db.paymentReminders = [reminder, ...prevReminders];
    const idemRecord = idemKey
      ? { key: idemKey, scope: 'payment_reminder', response: { reminder_id: reminder.id, invoice_id: invoice.id } }
      : undefined;
    if (idemRecord) {
      db.idempotencyKeys = {
        ...prevIdem,
        [idemRecord.key]: { scope: idemRecord.scope, response: idemRecord.response, createdAt: new Date().toISOString() },
      };
    }
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'PaymentReminders',
      reminder.id,
      null,
      { invoice_id: reminder.invoice_id, client_id: reminder.client_id, type: reminder.type },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => createPaymentReminderWithAuditInDb({ reminder, auditEntry, idempotency: idemRecord }),
      () => {
        db.paymentReminders = prevReminders;
        db.auditLogs = prevAuditLogs;
        db.idempotencyKeys = prevIdem;
      }
    );
    if (!saved) return;

    const dispatch = await dispatchPaymentReminder({
      type,
      destinataire: reminder.destinataire,
      subject: `Relance facture ${invoice.numero}`,
      message: reminder.message || `Rappel de paiement pour la facture ${invoice.numero} (${invoice.reste_a_payer} DH).`,
    });

    res.status(201).json({
      success: true,
      data: reminder,
      deliveryMode: dispatch.deliveryMode,
      ...(dispatch.provider ? { provider: dispatch.provider } : {}),
      ...(dispatch.error ? { deliveryError: dispatch.error } : {}),
    });
  });

  app.put('/api/reminders/:id', enforcePermission('manage_reminders', 'manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const list = Array.isArray(db.paymentReminders) ? db.paymentReminders : [];
    const idx = list.findIndex((r) => r.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Relance introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const prev = list[idx];
    const allowedStatuts = ['en attente', 'envoyé', 'lu'] as const;
    let nextStatut = prev.statut;
    if (body.statut !== undefined) {
      if (typeof body.statut !== 'string' || !allowedStatuts.includes(body.statut as any)) {
        return res.status(400).json({ success: false, error: 'Statut de relance invalide (en attente, envoyé, lu).' });
      }
      nextStatut = body.statut as PaymentReminder['statut'];
    }
    const updated: PaymentReminder = {
      ...prev,
      statut: nextStatut,
      ...(body.destinataire !== undefined ? { destinataire: sanitizeForSheet(String(body.destinataire)).slice(0, 200) } : {}),
      ...(body.message !== undefined ? { message: sanitizeForSheet(String(body.message)).slice(0, 2000) } : {}),
    };
    const prevReminders = list;
    const prevAuditLogs = db.auditLogs;
    db.paymentReminders = list.map((r, i) => (i === idx ? updated : r));
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'PaymentReminders',
      prev.id,
      { statut: prev.statut },
      { statut: updated.statut },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertPaymentReminderWithAuditInDb(updated, auditEntry),
      () => {
        db.paymentReminders = prevReminders;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated });
  });

  app.delete('/api/reminders/:id', enforcePermission('manage_reminders', 'manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const list = Array.isArray(db.paymentReminders) ? db.paymentReminders : [];
    const idx = list.findIndex((r) => r.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Relance introuvable.' });
    const target = list[idx];
    const prevReminders = list;
    const prevAuditLogs = db.auditLogs;
    db.paymentReminders = list.filter((r) => r.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'PaymentReminders',
      target.id,
      { invoice_id: target.invoice_id, type: target.type, statut: target.statut },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deletePaymentReminderWithAuditInDb(target.id, auditEntry),
      () => {
        db.paymentReminders = prevReminders;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Relance supprimée.' });
  });

  // Expenses (Charges) — audit logged & Drizzle persisted
  app.get('/api/expenses', enforcePermission('manage_expenses', 'view_reports_exports'), (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const categorieId = typeof req.query.categorie_id === 'string' ? req.query.categorie_id.trim() : '';
    const projectId = typeof req.query.project_id === 'string' ? req.query.project_id.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const rows = db.expenses.filter((e) => {
      if (statut && statut !== 'all' && e.statut !== statut) return false;
      if (categorieId && categorieId !== 'all' && e.categorie_id !== categorieId) return false;
      if (projectId && projectId !== 'all' && e.project_id !== projectId) return false;
      if (from && e.date < from) return false;
      if (to && e.date > to) return false;
      if (search) {
        const hay = `${e.id || ''} ${e.libelle || ''} ${e.fournisseur || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });
  app.post('/api/expenses', enforcePermission('manage_expenses'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.libelle) {
      return res.status(400).json({ success: false, error: 'Le libellé est obligatoire.' });
    }
    const validCheck = validateExpenseFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.expenses.some((e) => e.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Une charge avec cet identifiant existe déjà.' });
    }
    const montantHt = round2(Math.max(0, Number(body.montant_ht) || 0));
    const tva = round2(Math.max(0, Number(body.tva) || 0));
    const expense: Expense = {
      ...(body as any),
      id: requestedId || generateNextId('EXP', db.expenses.map((e) => e.id)),
      libelle: sanitizeForSheet(String(body.libelle)),
      fournisseur: sanitizeForSheet(String(body.fournisseur || '')),
      montant_ht: montantHt,
      tva,
      montant_ttc: round2(montantHt + tva),
      statut: body.statut === 'validée' ? 'validée' : 'en attente',
      ...(body.statut === 'validée' ? { valide_par: auth.user.name } : {}),
      created_at: new Date().toISOString().split('T')[0],
    };
    const prevExpenses = db.expenses;
    const prevAuditLogs = db.auditLogs;
    db.expenses = [expense, ...db.expenses];
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Expenses',
      expense.id,
      null,
      { libelle: expense.libelle, montant_ttc: expense.montant_ttc, statut: expense.statut },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertExpenseWithAuditInDb(expense, auditEntry),
      () => {
        db.expenses = prevExpenses;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: expense });
  });
  app.put('/api/expenses/:id', enforcePermission('manage_expenses'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.expenses.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Charge introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateExpenseFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.expenses[idx];
    const montantHt = body.montant_ht !== undefined ? round2(Math.max(0, Number(body.montant_ht) || 0)) : prev.montant_ht;
    const tva = body.tva !== undefined ? round2(Math.max(0, Number(body.tva) || 0)) : prev.tva;
    const nextStatut = (body.statut as Expense['statut']) || prev.statut;
    const updated: Expense = {
      ...prev,
      ...(body as any),
      id: prev.id,
      libelle: body.libelle !== undefined ? sanitizeForSheet(String(body.libelle)) : prev.libelle,
      fournisseur: body.fournisseur !== undefined ? sanitizeForSheet(String(body.fournisseur)) : prev.fournisseur,
      montant_ht: montantHt,
      tva,
      montant_ttc: round2(montantHt + tva),
      statut: nextStatut,
      valide_par: nextStatut === 'validée' && prev.statut !== 'validée' ? auth.user.name : prev.valide_par,
    };
    const prevExpenses = db.expenses;
    const prevAuditLogs = db.auditLogs;
    db.expenses[idx] = updated;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      prev.statut !== 'validée' && updated.statut === 'validée' ? 'valider' : 'modifier',
      'Expenses',
      prev.id,
      { statut: prev.statut, montant_ttc: prev.montant_ttc },
      { statut: updated.statut, montant_ttc: updated.montant_ttc },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertExpenseWithAuditInDb(updated, auditEntry),
      () => {
        db.expenses = prevExpenses;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated });
  });

  app.delete('/api/expenses/:id', enforcePermission('manage_expenses'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.expenses.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Charge introuvable.' });
    const target = db.expenses[idx];
    if (target.statut === 'validée' || target.payroll_id || target.visit_expense_id) {
      return res.status(409).json({
        success: false,
        error: 'Impossible de supprimer une charge validée ou liée à une paie / un déplacement.',
      });
    }
    const prevExpenses = db.expenses;
    const prevAuditLogs = db.auditLogs;
    db.expenses = prevExpenses.filter((e) => e.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Expenses',
      target.id,
      { libelle: target.libelle, montant_ttc: target.montant_ttc, statut: target.statut },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deleteExpenseWithAuditInDb(target.id, auditEntry),
      () => {
        db.expenses = prevExpenses;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Charge supprimée.' });
  });

  // Expense Categories CRUD
  app.get('/api/expense-categories', enforcePermission('manage_expenses', 'view_reports_exports'), async (_req, res) => {
    let categories = db.expenseCategories;
    if (usePostgres && !persistOverride) {
      try {
        categories = await listExpenseCategoriesFromDb();
        db.expenseCategories = categories;
      } catch (err) {
        console.error(`[DEVNAPP Server] Failed to list expense categories: ${sanitizeServerErrorName(err)}`);
        return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
      }
    }
    res.json({ success: true, data: categories });
  });

  app.post('/api/expense-categories', enforcePermission('manage_expenses'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const nom = typeof body.nom === 'string' ? sanitizeForSheet(body.nom.trim()) : '';
    const type = body.type === 'fixe' ? 'fixe' : body.type === 'variable' ? 'variable' : '';
    if (!nom || !type) {
      return res.status(400).json({ success: false, error: 'nom et type (fixe/variable) sont obligatoires.' });
    }
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.expenseCategories.some((c) => c.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Une catégorie avec cet identifiant existe déjà.' });
    }
    if (db.expenseCategories.some((c) => c.nom.trim().toLowerCase() === nom.toLowerCase())) {
      return res.status(409).json({ success: false, error: 'Une catégorie avec ce nom existe déjà.' });
    }
    const category: ExpenseCategory = {
      id: requestedId || generateNextId('CAT', db.expenseCategories.map((c) => c.id)),
      nom: nom.slice(0, 120),
      type,
      ...(typeof body.parent_id === 'string' && body.parent_id.trim() ? { parent_id: body.parent_id.trim() } : {}),
    };
    const prevCats = db.expenseCategories;
    const prevAuditLogs = db.auditLogs;
    db.expenseCategories = [...db.expenseCategories, category];
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'ExpenseCategories',
      category.id,
      null,
      { nom: category.nom, type: category.type },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertExpenseCategoryWithAuditInDb(category, auditEntry),
      () => {
        db.expenseCategories = prevCats;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: category });
  });

  app.put('/api/expense-categories/:id', enforcePermission('manage_expenses'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.expenseCategories.findIndex((c) => c.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Catégorie introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const prev = db.expenseCategories[idx];
    const nom = body.nom !== undefined ? sanitizeForSheet(String(body.nom).trim()) : prev.nom;
    if (!nom) return res.status(400).json({ success: false, error: 'Le nom de catégorie est obligatoire.' });
    const type =
      body.type !== undefined
        ? body.type === 'fixe'
          ? 'fixe'
          : body.type === 'variable'
          ? 'variable'
          : null
        : prev.type;
    if (!type) return res.status(400).json({ success: false, error: 'Type invalide (fixe ou variable).' });
    if (db.expenseCategories.some((c, i) => i !== idx && c.nom.trim().toLowerCase() === nom.toLowerCase())) {
      return res.status(409).json({ success: false, error: 'Une autre catégorie porte déjà ce nom.' });
    }
    const updated: ExpenseCategory = {
      ...prev,
      nom: nom.slice(0, 120),
      type,
      ...(body.parent_id !== undefined
        ? { parent_id: typeof body.parent_id === 'string' && body.parent_id.trim() ? body.parent_id.trim() : undefined }
        : {}),
    };
    const prevCats = db.expenseCategories;
    const prevAuditLogs = db.auditLogs;
    db.expenseCategories = db.expenseCategories.map((c, i) => (i === idx ? updated : c));
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'ExpenseCategories',
      prev.id,
      { nom: prev.nom, type: prev.type },
      { nom: updated.nom, type: updated.type },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertExpenseCategoryWithAuditInDb(updated, auditEntry),
      () => {
        db.expenseCategories = prevCats;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated });
  });

  app.delete('/api/expense-categories/:id', enforcePermission('manage_expenses'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.expenseCategories.findIndex((c) => c.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Catégorie introuvable.' });
    const target = db.expenseCategories[idx];
    if (db.expenses.some((e) => e.categorie_id === target.id)) {
      return res.status(409).json({
        success: false,
        error: 'Impossible de supprimer cette catégorie car elle est utilisée par des charges existantes.',
      });
    }
    const prevCats = db.expenseCategories;
    const prevAuditLogs = db.auditLogs;
    db.expenseCategories = prevCats.filter((c) => c.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'ExpenseCategories',
      target.id,
      { nom: target.nom, type: target.type },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deleteExpenseCategoryWithAuditInDb(target.id, auditEntry),
      () => {
        db.expenseCategories = prevCats;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Catégorie supprimée.' });
  });
  app.get('/api/daily-reports', requireAuth, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const canSeeAll =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'view_reports_exports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    if (!canSeeAll && !ownId) {
      return res.json({ success: true, data: [] });
    }
    // Never allow query params to bypass ownership isolation
    const requestedEmpId = typeof req.query.employee_id === 'string' ? req.query.employee_id.trim() : '';
    const effectiveEmployeeId = canSeeAll ? (requestedEmpId || undefined) : ownId;
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const departement = typeof req.query.departement === 'string' ? req.query.departement.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    let rows: DailyReport[];
    try {
      if (usePostgres && !persistOverride) {
        rows = await listDailyReportsFromDb({
          employeeId: effectiveEmployeeId,
          statut: statut || undefined,
          date: date || undefined,
          from: from || undefined,
          to: to || undefined,
          departement: departement || undefined,
          search: search || undefined,
        });
        if (
          canSeeAll &&
          !requestedEmpId &&
          (!statut || statut === 'all') &&
          !date &&
          !from &&
          !to &&
          (!departement || departement === 'all') &&
          !search
        ) {
          db.dailyReports = rows;
        }
      } else {
        const empById = new Map(db.employees.map((e) => [e.id, e]));
        const term = search.toLowerCase();
        rows = db.dailyReports.filter((r) => {
          if (effectiveEmployeeId && effectiveEmployeeId !== 'all' && r.employee_id !== effectiveEmployeeId) return false;
          if (statut && statut !== 'all' && r.statut !== statut) return false;
          if (date && r.date !== date) return false;
          if (from && r.date < from) return false;
          if (to && r.date > to) return false;
          const emp = empById.get(r.employee_id);
          if (departement && departement !== 'all' && emp?.departement !== departement) return false;
          if (term) {
            const hay = `${r.id || ''} ${r.blocages || ''} ${r.plan_demain || ''} ${r.lieu || ''} ${emp?.nom || ''} ${emp?.prenom || ''} ${(r.tasks || []).map((t) => t.description).join(' ')}`.toLowerCase();
            if (!hay.includes(term)) return false;
          }
          return true;
        });
      }
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to list daily reports: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }

    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });

  app.post('/api/daily-reports', enforcePermission('fill_daily_report'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.employee_id || !body.date) {
      return res.status(400).json({ success: false, error: 'employee_id et date sont obligatoires.' });
    }
    const validCheck = validateDailyReportFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const canManageTeam = hasPermission(auth.user.role, 'manage_team_reports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    if (!canManageTeam && (!ownId || String(body.employee_id).trim() !== ownId)) {
      return res.status(403).json({ success: false, error: 'Vous ne pouvez saisir que votre propre rapport journalier.' });
    }
    if (!canManageTeam && (body.statut === 'validé' || body.valide_par !== undefined || body.commentaire_manager !== undefined)) {
      return res.status(403).json({ success: false, error: 'Seul un responsable peut valider ou annoter un rapport journalier.' });
    }
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.dailyReports.some((r) => r.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un rapport avec cet identifiant existe déjà.' });
    }
    const targetEmpId = canManageTeam ? String(body.employee_id).trim() : ownId;
    const tasks = Array.isArray(body.tasks) ? body.tasks : [];
    const totalHours = round2(tasks.reduce((sum: number, t: any) => sum + (Number(t?.heures) || 0), 0));
    const reportId = requestedId || generateNextId('REP', db.dailyReports.map((r) => r.id));

    const report: DailyReport = {
      ...(body as any),
      id: reportId,
      employee_id: targetEmpId,
      date: String(body.date).trim(),
      lieu: (body.lieu as DailyReport['lieu']) || 'bureau',
      heures_total: body.heures_total !== undefined ? Number(body.heures_total) : totalHours,
      blocages: sanitizeForSheet(typeof body.blocages === 'string' ? body.blocages : ''),
      plan_demain: sanitizeForSheet(typeof body.plan_demain === 'string' ? body.plan_demain : ''),
      statut: (body.statut as DailyReport['statut']) || 'soumis',
      soumis_le: (body.soumis_le as string) || new Date().toISOString().replace('T', ' ').slice(0, 16),
      tasks: tasks.map((t: any, idx: number) => ({
        ...t,
        id: t.id || `TSK-${Date.now().toString().slice(-4)}-${idx}`,
        report_id: reportId,
        description: sanitizeForSheet(typeof t.description === 'string' ? t.description : ''),
      })),
    };
    const prevReports = db.dailyReports;
    const prevAuditLogs = db.auditLogs;
    db.dailyReports = [report, ...db.dailyReports];
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'DailyReports',
      report.id,
      null,
      { id: report.id, employee_id: report.employee_id, date: report.date, statut: report.statut },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertDailyReportWithAuditInDb(report, auditEntry).then(() => undefined),
      () => {
        db.dailyReports = prevReports;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: report });
  });

  app.put('/api/daily-reports/:id', enforcePermission('fill_daily_report', 'manage_team_reports'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.dailyReports.findIndex((r) => r.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Rapport introuvable.' });
    const canManageTeam = hasPermission(auth.user.role, 'manage_team_reports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    const prev = db.dailyReports[idx];
    if (!canManageTeam && (!ownId || prev.employee_id !== ownId)) {
      return res.status(403).json({ success: false, error: 'Accès refusé à ce rapport journalier.' });
    }
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateDailyReportFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    if (
      !canManageTeam &&
      ((body.statut === 'validé' && prev.statut !== 'validé') ||
        (body.valide_par !== undefined && body.valide_par !== prev.valide_par) ||
        (body.commentaire_manager !== undefined && body.commentaire_manager !== prev.commentaire_manager))
    ) {
      return res.status(403).json({ success: false, error: 'Seul un responsable peut valider ou annoter un rapport journalier.' });
    }
    const nextTasks = Array.isArray(body.tasks) ? body.tasks : prev.tasks;
    const updated: DailyReport = {
      ...prev,
      ...(body as any),
      id: prev.id,
      employee_id: canManageTeam ? String(body.employee_id || prev.employee_id) : prev.employee_id,
      blocages: body.blocages !== undefined ? sanitizeForSheet(String(body.blocages)) : prev.blocages,
      plan_demain: body.plan_demain !== undefined ? sanitizeForSheet(String(body.plan_demain)) : prev.plan_demain,
      heures_total:
        body.heures_total !== undefined
          ? Number(body.heures_total)
          : round2((nextTasks || []).reduce((sum: number, t: any) => sum + (Number(t?.heures) || 0), 0)),
      valide_par:
        canManageTeam && body.statut === 'validé' && prev.statut !== 'validé'
          ? String(body.valide_par || auth.user.name)
          : body.valide_par !== undefined
          ? String(body.valide_par)
          : prev.valide_par,
    };
    const prevReports = db.dailyReports;
    const prevVisits = db.siteVisits;
    const prevExpenses = db.expenses;
    const prevAuditLogs = db.auditLogs;
    const prevIdem = db.idempotencyKeys || {};

    let finalReport = updated;
    let createdExpenses: Expense[] = [];
    let idemEntries: Array<{ key: string; scope: string; response: Record<string, unknown> }> = [];
    let updatedLinkedVisits: SiteVisit[] = [];

    if (prev.statut !== 'validé' && updated.statut === 'validé') {
      const linkedVisits = db.siteVisits.filter((v) => v.report_id === prev.id);
      const expRes = buildExpensesFromDailyReportValidation({
        report: updated,
        linkedVisits,
        existingExpenses: db.expenses,
        usedIdempotencyKeys: new Set<string>(Object.keys(prevIdem)),
        actorName: auth.user.name,
      });
      finalReport = expRes.updatedReport;
      updatedLinkedVisits = expRes.updatedVisits;
      createdExpenses = expRes.newExpenses;
      idemEntries = expRes.idempotencyEntries;
      if (updatedLinkedVisits.length > 0) {
        const vMap = new Map(updatedLinkedVisits.map((v) => [v.id, v]));
        db.siteVisits = db.siteVisits.map((v) => vMap.get(v.id) || v);
      }
      if (createdExpenses.length > 0) {
        db.expenses = [...createdExpenses, ...db.expenses];
      }
      if (idemEntries.length > 0) {
        const nextIdem = { ...prevIdem };
        for (const k of idemEntries) {
          nextIdem[k.key] = { scope: k.scope, response: k.response, createdAt: new Date().toISOString() };
        }
        db.idempotencyKeys = nextIdem;
      }
    }

    db.dailyReports[idx] = finalReport;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      prev.statut !== 'validé' && finalReport.statut === 'validé' ? 'valider' : 'modifier',
      'DailyReports',
      prev.id,
      { statut: prev.statut },
      {
        statut: finalReport.statut,
        commentaire_manager: finalReport.commentaire_manager,
        ...(createdExpenses.length > 0 ? { expensesCreated: createdExpenses.length } : {}),
      },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () =>
        createdExpenses.length > 0 || updatedLinkedVisits.length > 0
          ? validateDailyReportWithExpensesAndAuditInDb({
              report: finalReport,
              linkedVisits: updatedLinkedVisits,
              expenses: createdExpenses,
              auditEntry,
              idempotencyEntries: idemEntries,
            })
          : upsertDailyReportWithAuditInDb(finalReport, auditEntry).then(() => undefined),
      () => {
        db.dailyReports = prevReports;
        db.siteVisits = prevVisits;
        db.expenses = prevExpenses;
        db.auditLogs = prevAuditLogs;
        db.idempotencyKeys = prevIdem;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: finalReport, expenses: createdExpenses });
  });

  app.delete('/api/daily-reports/:id', enforcePermission('fill_daily_report', 'manage_team_reports'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const target = db.dailyReports.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'Rapport introuvable.' });
    const canManageTeam = hasPermission(auth.user.role, 'manage_team_reports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    if (!canManageTeam && (!ownId || target.employee_id !== ownId)) {
      return res.status(403).json({ success: false, error: 'Accès refusé à ce rapport journalier.' });
    }
    if (!canManageTeam && target.statut === 'validé') {
      return res.status(409).json({ success: false, error: 'Un rapport validé ne peut pas être supprimé.' });
    }
    const prevReports = db.dailyReports;
    const prevAuditLogs = db.auditLogs;
    db.dailyReports = db.dailyReports.filter((r) => r.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'DailyReports',
      target.id,
      { id: target.id, employee_id: target.employee_id, date: target.date },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deleteDailyReportWithAuditInDb(target.id, auditEntry),
      () => {
        db.dailyReports = prevReports;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Rapport supprimé.' });
  });

  // Site Visits (Déplacements & visites terrain) — strict ownership isolation & expense validation guard
  app.get('/api/site-visits', requireAuth, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const canSeeAll =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'manage_projects', db.roles) ||
      hasPermission(auth.user.role, 'view_reports_exports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    if (!canSeeAll && !ownId) {
      return res.json({ success: true, data: [] });
    }
    // Never allow query params to bypass ownership isolation
    const requestedEmpId = typeof req.query.employee_id === 'string' ? req.query.employee_id.trim() : '';
    const effectiveEmployeeId = canSeeAll ? (requestedEmpId || undefined) : ownId;
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.trim() : '';
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const departement = typeof req.query.departement === 'string' ? req.query.departement.trim() : '';
    const resultat = typeof req.query.resultat === 'string' ? req.query.resultat.trim() : '';
    const expenseStatut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    let rows: SiteVisit[];
    try {
      if (usePostgres && !persistOverride) {
        rows = await listSiteVisitsFromDb({
          employeeId: effectiveEmployeeId,
          clientId: clientId || undefined,
          date: date || undefined,
          from: from || undefined,
          to: to || undefined,
          departement: departement || undefined,
          resultat: resultat || undefined,
          expenseStatut: expenseStatut || undefined,
          search: search || undefined,
        });
        if (
          canSeeAll &&
          !requestedEmpId &&
          (!clientId || clientId === 'all') &&
          !date &&
          !from &&
          !to &&
          (!departement || departement === 'all') &&
          (!resultat || resultat === 'all') &&
          (!expenseStatut || expenseStatut === 'all') &&
          !search
        ) {
          db.siteVisits = rows;
        }
      } else {
        const empById = new Map(db.employees.map((e) => [e.id, e]));
        const term = search.toLowerCase();
        rows = db.siteVisits.filter((v) => {
          if (effectiveEmployeeId && effectiveEmployeeId !== 'all' && v.employee_id !== effectiveEmployeeId) return false;
          if (clientId && clientId !== 'all' && v.client_id !== clientId) return false;
          if (date && v.date !== date) return false;
          if (from && v.date < from) return false;
          if (to && v.date > to) return false;
          if (resultat && resultat !== 'all' && v.resultat !== resultat) return false;
          if (expenseStatut && expenseStatut !== 'all') {
            const exps = v.expenses || [];
            if (expenseStatut === 'validé') {
              if (!(exps.length > 0 && exps.every((e) => e.statut === 'validé'))) return false;
            } else if (!exps.some((e) => e.statut !== 'validé')) {
              return false;
            }
          }
          const emp = empById.get(v.employee_id);
          if (departement && departement !== 'all' && emp?.departement !== departement) return false;
          if (term) {
            const hay = `${v.id || ''} ${v.motif || ''} ${v.travail_effectue || ''} ${emp?.nom || ''} ${emp?.prenom || ''}`.toLowerCase();
            if (!hay.includes(term)) return false;
          }
          return true;
        });
      }
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to list site visits: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }

    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });

  app.post('/api/site-visits', enforcePermission('manage_site_visits'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.employee_id || !body.client_id || !body.date) {
      return res.status(400).json({ success: false, error: 'employee_id, client_id et date sont obligatoires.' });
    }
    if (!isReceiptUrlWithinLimit(body.justificatif_url)) {
      return res.status(413).json({ success: false, error: 'Justificatif trop volumineux.' });
    }
    const validCheck = validateSiteVisitFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const canManageTeam =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'manage_projects', db.roles);
    const canValidateExpenses =
      hasPermission(auth.user.role, 'manage_expenses', db.roles) ||
      hasPermission(auth.user.role, 'manage_invoices', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    if (!canManageTeam && (!ownId || String(body.employee_id).trim() !== ownId)) {
      return res.status(403).json({ success: false, error: 'Vous ne pouvez enregistrer que vos propres déplacements.' });
    }
    if (!canValidateExpenses && Array.isArray(body.expenses) && body.expenses.some((e: any) => e?.statut === 'validé')) {
      return res.status(403).json({ success: false, error: 'Vous ne pouvez pas auto-valider vos frais de déplacement.' });
    }
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.siteVisits.some((v) => v.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Une visite avec cet identifiant existe déjà.' });
    }
    const visit: SiteVisit = {
      ...(body as any),
      id: requestedId || generateNextId('VIS', db.siteVisits.map((v) => v.id)),
      employee_id: canManageTeam ? String(body.employee_id).trim() : ownId,
      motif: sanitizeForSheet(typeof body.motif === 'string' ? body.motif : ''),
      travail_effectue: sanitizeForSheet(typeof body.travail_effectue === 'string' ? body.travail_effectue : ''),
      expenses: Array.isArray(body.expenses)
        ? body.expenses.map((e: any) => ({
            ...e,
            statut: canValidateExpenses ? e.statut || 'en attente' : 'en attente',
          }))
        : [],
    };
    const prevVisits = db.siteVisits;
    const prevAuditLogs = db.auditLogs;
    db.siteVisits = [visit, ...db.siteVisits];
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'SiteVisits',
      visit.id,
      null,
      { id: visit.id, employee_id: visit.employee_id, client_id: visit.client_id, date: visit.date },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertSiteVisitWithAuditInDb(visit, auditEntry).then(() => undefined),
      () => {
        db.siteVisits = prevVisits;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: visit });
  });

  app.put('/api/site-visits/:id', enforcePermission('manage_site_visits'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.siteVisits.findIndex((v) => v.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Visite introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!isReceiptUrlWithinLimit(body.justificatif_url)) {
      return res.status(413).json({ success: false, error: 'Justificatif trop volumineux.' });
    }
    const validCheck = validateSiteVisitFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const canManageTeam =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'manage_projects', db.roles);
    const canValidateExpenses =
      hasPermission(auth.user.role, 'manage_expenses', db.roles) ||
      hasPermission(auth.user.role, 'manage_invoices', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    const prev = db.siteVisits[idx];
    if (!canManageTeam && (!ownId || prev.employee_id !== ownId)) {
      return res.status(403).json({ success: false, error: 'Accès refusé à cette visite terrain.' });
    }
    if (!canValidateExpenses && Array.isArray(body.expenses)) {
      const prevById = new Map((prev.expenses || []).map((e) => [e.id, e]));
      for (const exp of body.expenses as any[]) {
        const prevExp = prevById.get(exp?.id);
        if (exp?.statut === 'validé' && prevExp?.statut !== 'validé') {
          return res.status(403).json({ success: false, error: 'Seul un responsable habilité peut valider des frais de déplacement.' });
        }
      }
    }
    const updated: SiteVisit = {
      ...prev,
      ...(body as any),
      id: prev.id,
      employee_id: canManageTeam ? String(body.employee_id || prev.employee_id) : prev.employee_id,
      travail_effectue:
        body.travail_effectue !== undefined ? sanitizeForSheet(String(body.travail_effectue)) : prev.travail_effectue,
    };
    const prevVisits = db.siteVisits;
    const prevAuditLogs = db.auditLogs;
    db.siteVisits[idx] = updated;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'SiteVisits',
      prev.id,
      { id: prev.id },
      { id: updated.id, resultat: updated.resultat },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertSiteVisitWithAuditInDb(updated, auditEntry).then(() => undefined),
      () => {
        db.siteVisits = prevVisits;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated });
  });

  app.post('/api/site-visits/:id/validate', enforcePermission('manage_expenses', 'manage_invoices'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.siteVisits.findIndex((v) => v.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Visite introuvable.' });
    const prev = db.siteVisits[idx];
    const prevVisits = db.siteVisits;
    const prevExpenses = db.expenses;
    const prevAuditLogs = db.auditLogs;
    const prevIdem = db.idempotencyKeys || {};

    const resPlan = buildExpensesFromSiteVisitValidation({
      visit: prev,
      existingExpenses: db.expenses,
      usedIdempotencyKeys: new Set<string>(Object.keys(prevIdem)),
      actorName: auth.user.name,
    });
    const updated = resPlan.updatedVisit;
    const autoExpenses = resPlan.newExpenses;

    db.siteVisits[idx] = updated;
    if (autoExpenses.length > 0) {
      db.expenses = [...autoExpenses, ...db.expenses];
    }
    if (resPlan.idempotencyEntries.length > 0) {
      const nextIdem = { ...prevIdem };
      for (const k of resPlan.idempotencyEntries) {
        nextIdem[k.key] = { scope: k.scope, response: k.response, createdAt: new Date().toISOString() };
      }
      db.idempotencyKeys = nextIdem;
    }

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'valider',
      'SiteVisits',
      prev.id,
      null,
      { expensesCreated: autoExpenses.length, project_id: prev.project_id || null },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () =>
        validateSiteVisitWithIdempotentExpensesInDb({
          visit: updated,
          expenses: autoExpenses,
          auditEntry,
          idempotencyEntries: resPlan.idempotencyEntries,
        }),
      () => {
        db.siteVisits = prevVisits;
        db.expenses = prevExpenses;
        db.auditLogs = prevAuditLogs;
        db.idempotencyKeys = prevIdem;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated, expenses: autoExpenses });
  });

  app.delete('/api/site-visits/:id', enforcePermission('manage_site_visits'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const target = db.siteVisits.find((v) => v.id === req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'Visite introuvable.' });
    const canManageTeam =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'manage_projects', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    if (!canManageTeam && (!ownId || target.employee_id !== ownId)) {
      return res.status(403).json({ success: false, error: 'Accès refusé à cette visite terrain.' });
    }
    const prevVisits = db.siteVisits;
    const prevAuditLogs = db.auditLogs;
    db.siteVisits = db.siteVisits.filter((v) => v.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'SiteVisits',
      target.id,
      { id: target.id, employee_id: target.employee_id, date: target.date },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deleteSiteVisitWithAuditInDb(target.id, auditEntry),
      () => {
        db.siteVisits = prevVisits;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Visite supprimée.' });
  });

  // Attendance (Présence & pointage) — strict ownership isolation, batch upsert, server-side filters
  app.get('/api/attendance', requireAuth, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const canSeeAll =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'view_reports_exports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    if (!canSeeAll && !ownId) {
      return res.json({ success: true, data: [] });
    }
    // Never allow query params to bypass ownership isolation
    const requestedEmpId = typeof req.query.employee_id === 'string' ? req.query.employee_id.trim() : '';
    const effectiveEmployeeId = canSeeAll ? (requestedEmpId || undefined) : ownId;
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : (typeof req.query.statut === 'string' ? req.query.statut.trim() : '');
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const departement = typeof req.query.departement === 'string' ? req.query.departement.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    let rows: AttendanceRecord[];
    try {
      if (usePostgres && !persistOverride) {
        rows = await listAttendanceFromDb({
          employeeId: effectiveEmployeeId,
          status: status || undefined,
          date: date || undefined,
          from: from || undefined,
          to: to || undefined,
          departement: departement || undefined,
          search: search || undefined,
        });
        if (
          canSeeAll &&
          !requestedEmpId &&
          (!status || status === 'all') &&
          !date &&
          !from &&
          !to &&
          (!departement || departement === 'all') &&
          !search
        ) {
          db.attendanceRecords = rows;
        }
      } else {
        const empById = new Map(db.employees.map((e) => [e.id, e]));
        const term = search.toLowerCase();
        rows = db.attendanceRecords.filter((a) => {
          if (effectiveEmployeeId && effectiveEmployeeId !== 'all' && a.employee_id !== effectiveEmployeeId) return false;
          if (status && status !== 'all' && a.status !== status) return false;
          if (date && a.date !== date) return false;
          if (from && a.date < from) return false;
          if (to && a.date > to) return false;
          const emp = empById.get(a.employee_id);
          if (departement && departement !== 'all' && emp?.departement !== departement) return false;
          if (term) {
            const hay = `${a.note || ''} ${emp?.nom || ''} ${emp?.prenom || ''} ${emp?.matricule || ''} ${emp?.departement || ''}`.toLowerCase();
            if (!hay.includes(term)) return false;
          }
          return true;
        });
      }
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to list attendance: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }

    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });

  app.post('/api/attendance/batch', enforcePermission('manage_team_reports'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const rawEntries = body.entries;
    if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
      return res.status(400).json({ success: false, error: 'La liste entries est obligatoire.' });
    }
    if (rawEntries.length > 500) {
      return res.status(400).json({ success: false, error: 'Maximum 500 pointages par lot.' });
    }
    const cleanEntries: GroupAttendanceEntry[] = [];
    for (const raw of rawEntries) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return res.status(400).json({ success: false, error: 'Entrée de pointage invalide.' });
      }
      const entryObj = stripDangerousKeys(raw as Record<string, unknown>);
      const statusValue = entryObj.status || entryObj.statut;
      if (!entryObj.employee_id || !entryObj.date || !statusValue) {
        return res.status(400).json({ success: false, error: 'employee_id, date et status sont obligatoires pour chaque entrée.' });
      }
      const validCheck = validateAttendanceFields(entryObj);
      if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
      cleanEntries.push({
        employee_id: String(entryObj.employee_id).trim(),
        date: String(entryObj.date).trim(),
        status: statusValue as GroupAttendanceEntry['status'],
        check_in: typeof entryObj.check_in === 'string' && entryObj.check_in.trim() ? entryObj.check_in.trim() : undefined,
        note: typeof entryObj.note === 'string' ? entryObj.note : undefined,
      });
    }

    const result = upsertGroupAttendanceBatch(
      db.attendanceRecords,
      cleanEntries,
      auth.user.name || auth.user.email || 'Admin'
    );
    const touchedKeys = new Set(cleanEntries.map((e) => `${e.employee_id}::${e.date}`));
    const touchedRecords = result.records.filter((r) => touchedKeys.has(`${r.employee_id}::${r.date}`));
    const prevAttendance = db.attendanceRecords;
    const prevAuditLogs = db.auditLogs;
    db.attendanceRecords = result.records;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Attendance',
      cleanEntries[0]?.date || 'BATCH',
      null,
      { count: cleanEntries.length, created: result.created, updated: result.updated },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertAttendanceBatchWithAuditInDb(touchedRecords, auditEntry),
      () => {
        db.attendanceRecords = prevAttendance;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({
      success: true,
      data: touchedRecords,
      summary: { created: result.created, updated: result.updated },
    });
  });

  app.post('/api/attendance', enforcePermission('manage_team_reports'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const statusValue = body.status || body.statut;
    if (!body.employee_id || !body.date || !statusValue) {
      return res.status(400).json({ success: false, error: 'employee_id, date et status sont obligatoires.' });
    }
    const validCheck = validateAttendanceFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const normalizedRecord = {
      ...(body as any),
      status: statusValue,
      marked_by: auth.user.name || auth.user.email || 'Admin',
      marked_at: new Date().toISOString().replace('T', ' ').slice(0, 16),
    };
    const existingIdx = db.attendanceRecords.findIndex(
      (r) => r.employee_id === body.employee_id && r.date === body.date
    );
    const prevAttendance = db.attendanceRecords;
    const prevAuditLogs = db.auditLogs;
    if (existingIdx >= 0) {
      const prev = db.attendanceRecords[existingIdx];
      const updated: AttendanceRecord = { ...prev, ...normalizedRecord, id: prev.id };
      db.attendanceRecords = prevAttendance.map((r, i) => (i === existingIdx ? updated : r));
      const auditEntry = appendServerAudit(
        { id: auth.user.id, name: auth.user.name },
        'modifier',
        'Attendance',
        updated.id,
        { status: prev.status },
        { status: updated.status },
        req.ip || 'server'
      );
      const saved = await runDrizzleMutationOrRespondError(
        res,
        () => upsertAttendanceWithAuditInDb(updated, auditEntry).then(() => undefined),
        () => {
          db.attendanceRecords = prevAttendance;
          db.auditLogs = prevAuditLogs;
        }
      );
      if (!saved) return;
      return res.json({ success: true, data: updated });
    }
    const record: AttendanceRecord = {
      ...normalizedRecord,
      id: (typeof body.id === 'string' && body.id.trim()) || generateNextId('ATT', db.attendanceRecords.map((a) => a.id)),
    };
    db.attendanceRecords = [record, ...db.attendanceRecords];
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'Attendance',
      record.id,
      null,
      { id: record.id, employee_id: record.employee_id, date: record.date, status: record.status },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertAttendanceWithAuditInDb(record, auditEntry).then(() => undefined),
      () => {
        db.attendanceRecords = prevAttendance;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: record });
  });

  app.put('/api/attendance/:id', enforcePermission('manage_team_reports'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const idx = db.attendanceRecords.findIndex((r) => r.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Pointage introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateAttendanceFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.attendanceRecords[idx];
    const updated: AttendanceRecord = {
      ...prev,
      ...(body as any),
      status: (body.status || body.statut || prev.status) as AttendanceRecord['status'],
      id: prev.id,
      marked_by: auth.user.name || auth.user.email || prev.marked_by,
    };
    const prevAttendance = db.attendanceRecords;
    const prevAuditLogs = db.auditLogs;
    db.attendanceRecords[idx] = updated;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Attendance',
      prev.id,
      { status: prev.status },
      { status: updated.status },
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertAttendanceWithAuditInDb(updated, auditEntry).then(() => undefined),
      () => {
        db.attendanceRecords = prevAttendance;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated });
  });

  app.delete('/api/attendance/:id', enforcePermission('manage_team_reports'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const target = db.attendanceRecords.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'Pointage introuvable.' });
    const prevAttendance = db.attendanceRecords;
    const prevAuditLogs = db.auditLogs;
    db.attendanceRecords = db.attendanceRecords.filter((r) => r.id !== target.id);
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'Attendance',
      target.id,
      { id: target.id, employee_id: target.employee_id, date: target.date },
      null,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => deleteAttendanceWithAuditInDb(target.id, auditEntry),
      () => {
        db.attendanceRecords = prevAttendance;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Pointage supprimé.' });
  });

  // Settings (full config restricted to manage_settings; non-sensitive display subset on /public)
  app.get('/api/settings/public', requireAuth, (_req, res) => {
    res.json({ success: true, data: filterPublicSettings(db.settings) });
  });
  app.get('/api/settings', enforcePermission('manage_settings'), (_req, res) => {
    res.json({ success: true, data: db.settings });
  });
  app.put('/api/settings', enforcePermission('manage_settings'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ success: false, error: 'Paramètres invalides.' });
    }
    const settingsCheck = validateSettingsPatch(req.body as Record<string, unknown>);
    if (!settingsCheck.valid) {
      return res.status(400).json({ success: false, error: settingsCheck.error });
    }
    const sanitizedSettings = settingsCheck.sanitized;
    if (typeof sanitizedSettings.sheets_webhook_url === 'string' && sanitizedSettings.sheets_webhook_url.trim() !== '') {
      const check = await validateSheetsWebhookUrlStrict(sanitizedSettings.sheets_webhook_url.trim());
      if (!check.valid) {
        return res.status(400).json({ success: false, error: `URL webhook refusée : ${check.reason}` });
      }
    }
    const prevSettings = db.settings;
    const prevAuditLogs = db.auditLogs;
    const nextSettings = { ...prevSettings, ...sanitizedSettings };
    db.settings = nextSettings;
    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Settings',
      'GLOBAL',
      { company_name: prevSettings.company_name, default_vat_rate: prevSettings.default_vat_rate, reminder_delay_days: prevSettings.reminder_delay_days },
      sanitizedSettings as Record<string, unknown>,
      req.ip || 'server'
    );
    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => saveSettingsWithAuditInDb(nextSettings, auditEntry),
      () => {
        db.settings = prevSettings;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: db.settings });
  });

  // Dashboard KPIs computed directly from DB / server state with RBAC redaction
  app.get('/api/dashboard/kpis', enforcePermission('view_dashboard'), (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const rawPeriod = typeof req.query.period === 'string' ? req.query.period.trim() : 'mois';
    const period: 'mois' | 'trimestre' | 'annee' =
      rawPeriod === 'trimestre' || rawPeriod === 'annee' ? rawPeriod : 'mois';
    const roleKey = String(auth.user.role || '').toLowerCase();
    const canViewFinance =
      hasPermission(auth.user.role, 'manage_invoices', db.roles) ||
      hasPermission(auth.user.role, 'manage_expenses', db.roles) ||
      hasPermission(auth.user.role, 'view_reports_exports', db.roles) ||
      ['super_admin', 'admin', 'comptable', 'commercial', 'cashier'].includes(roleKey);
    const canViewProfit = ['super_admin', 'admin'].includes(roleKey);
    const canViewPayroll =
      ['super_admin', 'admin', 'rh', 'comptable'].includes(roleKey) ||
      hasPermission(auth.user.role, 'manage_payroll', db.roles);

    const kpis = computeDashboardKpis({
      invoices: db.invoices,
      payments: db.payments,
      expenses: db.expenses,
      employees: db.employees,
      contracts: db.contracts,
      dailyReports: db.dailyReports,
      siteVisits: db.siteVisits,
      clients: db.clients,
      settings: db.settings,
      period,
      permissions: { canViewFinance, canViewProfit, canViewPayroll },
    });
    res.json({ success: true, data: kpis });
  });

  // Audit logs (server-side filters + indexed Drizzle query + pagination)
  app.get('/api/audit-logs', enforcePermission('view_audit_log', 'manage_settings', 'manage_users'), async (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const table = typeof req.query.table === 'string' ? req.query.table.trim() : '';
    const action = typeof req.query.action === 'string' ? req.query.action.trim() : '';
    const userId = typeof req.query.user_id === 'string' ? req.query.user_id.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';

    let rows: AuditLogEntry[];
    try {
      if (usePostgres && !persistOverride) {
        rows = await listAuditLogsFilteredFromDb({
          search: search || undefined,
          table: table || undefined,
          action: action || undefined,
          userId: userId || undefined,
          from: from || undefined,
          to: to || undefined,
        });
      } else {
        const term = search.toLowerCase();
        const toEnd = to && to.length === 10 ? `${to} 23:59:59` : to;
        rows = db.auditLogs.filter((log) => {
          if (table && table !== 'all' && log.table !== table) return false;
          if (action && action !== 'all' && log.action !== action) return false;
          if (userId && userId !== 'all' && log.user_id !== userId) return false;
          if (from && log.horodatage < from) return false;
          if (toEnd && log.horodatage > toEnd) return false;
          if (term) {
            const hay = `${log.id || ''} ${log.user_name || ''} ${log.user_id || ''} ${log.table || ''} ${log.enregistrement_id || ''} ${log.action || ''}`.toLowerCase();
            if (!hay.includes(term)) return false;
          }
          return true;
        });
      }
    } catch (err) {
      console.error(`[DEVNAPP Server] Failed to filter audit logs: ${sanitizeServerErrorName(err)}`);
      return res.status(500).json({ success: false, error: GENERIC_PERSIST_ERROR });
    }

    const tables = Array.from(new Set(db.auditLogs.map((l) => l.table))).sort();
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset, tables }
        : { success: true, data: page.data, tables }
    );
  });
  app.post('/api/audit-logs', requireAuth, auditLogAppendLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = req.body || {};
    const entry = {
      id: generateNextId('LOG'),
      horodatage: new Date().toISOString().replace('T', ' ').slice(0, 19),
      user_id: auth.user.id,
      user_name: auth.user.name,
      action: typeof body.action === 'string' ? body.action.slice(0, 40) : 'modifier',
      table: String(body.table || 'System').slice(0, 60),
      enregistrement_id: String(body.enregistrement_id || '').slice(0, 60),
      ancien: null,
      nouveau: null,
      ip: req.ip || 'server',
    };
    const prevAuditLogs = db.auditLogs;
    db.auditLogs = [entry, ...prevAuditLogs].slice(0, PAYLOAD_LIMIT_CONFIG.maxAuditLogsStored);
    const saved = await persistOrRespondError(res, () => {
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: entry });
  });

  // --- REAL EXTERNAL INTEGRATIONS PROXY ---
  app.post(
    '/api/integrations/sheets-sync',
    sheetsSyncIpLimiter,
    enforcePermission('manage_settings'),
    sheetsSyncUserLimiter,
    async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth!;
      if (inFlightSheetsSync.has(auth.user.id)) {
        res.setHeader('Retry-After', '5');
        return res.status(429).json({
          success: false,
          mode: 'error',
          error: 'Une synchronisation Google Sheets est déjà en cours. Veuillez patienter.',
        });
      }
      const requestedUrl = typeof req.body?.webhookUrl === 'string' ? req.body.webhookUrl.trim() : undefined;
      const savedUrl = (db.settings.sheets_webhook_url || '').trim();
      const rawWebhookUrl = requestedUrl !== undefined ? requestedUrl : savedUrl;

      // Always flush the current server database first
      if (!(await persistOrRespondError(res))) return;

    const counts = {
      clients: db.clients.length,
      projects: db.projects.length,
      contracts: db.contracts.length,
      invoices: db.invoices.length,
      payments: db.payments.length,
      employees: db.employees.length,
      payrolls: db.payrolls.length,
      expenses: db.expenses.length,
      dailyReports: db.dailyReports.length,
      attendanceRecords: db.attendanceRecords.length,
      siteVisits: db.siteVisits.length,
      auditLogs: db.auditLogs.length,
    };

    const syncedAt = new Date().toISOString();

    if (!rawWebhookUrl) {
      return res.json({
        success: true,
        mode: 'local_persisted',
        syncedAt,
        counts,
        message:
          'Données enregistrées sur le serveur local. Aucune URL webhook Google Apps Script configurée dans Paramètres.',
      });
    }

    const validation = await validateSheetsWebhookUrlStrict(rawWebhookUrl);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        mode: 'error',
        error: `URL webhook refusée : ${validation.reason}`,
      });
    }

    // Refuse outbound requests to an unsaved override URL (must match saved setting)
    if (requestedUrl !== undefined && savedUrl && requestedUrl !== savedUrl) {
      return res.status(400).json({
        success: false,
        mode: 'error',
        error: 'Enregistrez d’abord la nouvelle URL webhook dans Paramètres avant de synchroniser.',
      });
    }
    if (requestedUrl !== undefined && !savedUrl) {
      return res.status(400).json({
        success: false,
        mode: 'error',
        error: 'Enregistrez d’abord l’URL webhook dans Paramètres avant de synchroniser.',
      });
    }

    inFlightSheetsSync.add(auth.user.id);
    try {
      const response = await fetch(validation.parsed!.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify({
          source: 'DEVNAPP_ERP',
          triggeredBy: auth.user.email,
          syncedAt,
          counts,
          snapshot: {
            clients: db.clients,
            projects: db.projects,
            contracts: db.contracts,
            invoices: db.invoices,
            payments: db.payments,
            expenses: db.expenses,
            employees: db.employees,
            payrolls: db.payrolls,
            attendanceRecords: db.attendanceRecords,
          },
        }),
        signal: AbortSignal.timeout(PAYLOAD_LIMIT_CONFIG.externalFetchTimeoutMs),
      });

      if (!response.ok) {
        return res.status(502).json({
          success: false,
          mode: 'error',
          status: response.status,
          syncedAt,
          counts,
          error: `Le webhook Google Sheets a répondu avec le statut HTTP ${response.status}.`,
        });
      }

      return res.json({
        success: true,
        mode: 'webhook',
        status: response.status,
        syncedAt,
        counts,
        message: 'Synchronisation envoyée au webhook Google Sheets avec succès.',
      });
    } catch {
      return res.status(502).json({
        success: false,
        mode: 'error',
        syncedAt,
        counts,
        error: 'Échec de connexion au webhook Google Sheets.',
      });
    } finally {
      inFlightSheetsSync.delete(auth.user.id);
    }
  });

  // --- USERS CRUD ---
  app.get('/api/users', enforcePermission('manage_users', 'manage_roles'), (_req, res) => {
    res.json({ success: true, data: db.users.map(sanitizeUser) });
  });

  app.post('/api/users', enforcePermission('manage_users'), userWriteLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const { name, email, role, employee_id, password, active } = req.body || {};
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.trim().length > 120 ||
      typeof email !== 'string' ||
      email.trim().length > PAYLOAD_LIMIT_CONFIG.maxEmailLength ||
      !EMAIL_REGEX.test(email.trim())
    ) {
      return res.status(400).json({ success: false, error: 'Nom (max 120 car.) et adresse email valide sont obligatoires.' });
    }
    if (employee_id !== undefined && (typeof employee_id !== 'string' || employee_id.trim().length > 80)) {
      return res.status(400).json({ success: false, error: 'Identifiant employé invalide (max 80 car.).' });
    }
    if (typeof role !== 'string' || !role.trim() || role.trim().length > 60) {
      return res.status(400).json({ success: false, error: 'Le rôle assigné est obligatoire.' });
    }

    const roleObj = findRole(role, db.roles);
    if (!roleObj) {
      return res.status(400).json({ success: false, error: 'Le rôle sélectionné est introuvable.' });
    }

    if (isSuperAdminRole(roleObj.key, db.roles) && !isSuperAdminRole(auth.user.role, db.roles)) {
      return res.status(403).json({
        success: false,
        error: 'Seul un Super Admin peut créer un compte Super Admin.',
      });
    }

    if (password !== undefined && password !== '') {
      if (
        typeof password !== 'string' ||
        password.length < MIN_PASSWORD_LENGTH ||
        password.length > PAYLOAD_LIMIT_CONFIG.maxPasswordLength
      ) {
        return res.status(400).json({
          success: false,
          error: `Le mot de passe doit contenir entre ${MIN_PASSWORD_LENGTH} et ${PAYLOAD_LIMIT_CONFIG.maxPasswordLength} caractères.`,
        });
      }
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (db.users.some((u) => u.email.toLowerCase() === normalizedEmail)) {
      return res.status(400).json({ success: false, error: 'Un utilisateur avec cette adresse email existe déjà.' });
    }

    const newUser: StoredUser = {
      id: generateNextId('USR', db.users.map((u) => u.id)),
      name: name.trim(),
      email: normalizedEmail,
      role: roleObj.key,
      role_id: roleObj.id,
      employee_id: typeof employee_id === 'string' ? employee_id.trim() : '',
      passwordHash:
        typeof password === 'string' && password.length >= MIN_PASSWORD_LENGTH
          ? hashPassword(password)
          : undefined,
      active: active !== undefined ? Boolean(active) : true,
      failed_attempts: 0,
      locked_until: null,
      must_change_password: false,
      created_at: new Date().toISOString().split('T')[0],
    };

    db.users.push(newUser);
    const saved = await persistOrRespondError(res, () => {
      db.users = db.users.filter((u) => u.id !== newUser.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: sanitizeUser(newUser) });
  });

  app.put('/api/users/:id', enforcePermission('manage_users'), userWriteLimiter, async (req, res) => {
    const userId = req.params.id;
    const auth = (req as AuthenticatedRequest).auth!;
    const userIndex = db.users.findIndex((u) => u.id === userId);
    if (userIndex === -1) {
      return res.status(404).json({ success: false, error: 'Utilisateur introuvable.' });
    }

    const target = db.users[userIndex];
    const updated: StoredUser = { ...target };
    let shouldRevokeSessions = false;
    const body = req.body || {};
    const actorIsSuperAdmin = isSuperAdminRole(auth.user.role, db.roles);
    const targetIsSuperAdmin = isSuperAdminRole(target.role, db.roles);

    if (targetIsSuperAdmin && !actorIsSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Seul un Super Admin peut modifier un compte Super Admin.',
      });
    }

    if (userId === auth.user.id && body.active === false) {
      return res.status(400).json({ success: false, error: 'Vous ne pouvez pas suspendre votre propre compte.' });
    }

    if (typeof body.email === 'string') {
      const normalizedEmail = body.email.trim().toLowerCase();
      if (normalizedEmail.length > PAYLOAD_LIMIT_CONFIG.maxEmailLength || !EMAIL_REGEX.test(normalizedEmail)) {
        return res.status(400).json({ success: false, error: 'Adresse email invalide.' });
      }
      if (db.users.some((u) => u.id !== userId && u.email.toLowerCase() === normalizedEmail)) {
        return res.status(400).json({ success: false, error: 'Un utilisateur avec cette adresse email existe déjà.' });
      }
      updated.email = normalizedEmail;
    }

    if (typeof body.role === 'string' && body.role.trim()) {
      const roleObj = findRole(body.role, db.roles);
      if (!roleObj) {
        return res.status(400).json({ success: false, error: 'Le rôle sélectionné est introuvable.' });
      }
      if (roleObj.key !== target.role) {
        if (userId === auth.user.id && !actorIsSuperAdmin) {
          return res.status(403).json({
            success: false,
            error: 'Vous ne pouvez pas modifier votre propre rôle.',
          });
        }
        if (isSuperAdminRole(roleObj.key, db.roles) && !actorIsSuperAdmin) {
          return res.status(403).json({
            success: false,
            error: 'Seul un Super Admin peut attribuer le rôle Super Admin.',
          });
        }
        const demoteCheck = canDemoteSuperAdmin(userId, roleObj.key, db.users.map(sanitizeUser), db.roles);
        if (!demoteCheck.allowed) {
          return res.status(400).json({ success: false, error: demoteCheck.reason });
        }
        updated.role = roleObj.key;
        updated.role_id = roleObj.id;
      }
    }

    if (typeof body.name === 'string' && body.name.trim()) {
      updated.name = body.name.trim();
    }
    if (typeof body.employee_id === 'string') {
      const nextEmployeeId = body.employee_id.trim();
      if (userId === auth.user.id && nextEmployeeId !== (target.employee_id || '')) {
        return res.status(403).json({
          success: false,
          error: 'Vous ne pouvez pas modifier votre propre identifiant employé.',
        });
      }
      updated.employee_id = nextEmployeeId;
    }
    if (typeof body.active === 'boolean') {
      updated.active = body.active;
      if (!body.active) {
        shouldRevokeSessions = true;
      }
    }
    if (typeof body.failed_attempts === 'number' && body.failed_attempts >= 0) {
      const nextAttempts = Math.floor(body.failed_attempts);
      if (userId === auth.user.id && nextAttempts !== target.failed_attempts) {
        return res.status(403).json({
          success: false,
          error: 'Vous ne pouvez pas modifier vos propres paramètres de verrouillage.',
        });
      }
      updated.failed_attempts = nextAttempts;
    }
    if (body.locked_until === null || typeof body.locked_until === 'string') {
      if (userId === auth.user.id && body.locked_until !== (target.locked_until ?? null)) {
        return res.status(403).json({
          success: false,
          error: 'Vous ne pouvez pas modifier vos propres paramètres de verrouillage.',
        });
      }
      updated.locked_until = body.locked_until;
    }
    if (typeof body.must_change_password === 'boolean') {
      if (userId === auth.user.id && body.must_change_password !== Boolean(target.must_change_password)) {
        return res.status(403).json({
          success: false,
          error: 'Vous ne pouvez pas modifier cette exigence de mot de passe sur votre propre compte.',
        });
      }
      updated.must_change_password = body.must_change_password;
    }
    if (typeof body.password === 'string' && body.password.length > 0) {
      if (body.password.length < MIN_PASSWORD_LENGTH || body.password.length > PAYLOAD_LIMIT_CONFIG.maxPasswordLength) {
        return res.status(400).json({
          success: false,
          error: `Le mot de passe doit contenir entre ${MIN_PASSWORD_LENGTH} et ${PAYLOAD_LIMIT_CONFIG.maxPasswordLength} caractères.`,
        });
      }
      updated.passwordHash = hashPassword(body.password);
      if (userId !== auth.user.id) {
        updated.failed_attempts = 0;
        updated.locked_until = null;
        shouldRevokeSessions = true;
      }
    }

    db.users[userIndex] = updated;
    const saved = await persistOrRespondError(res, () => {
      db.users[userIndex] = target;
    });
    if (!saved) return;
    if (shouldRevokeSessions) {
      await revokeUserSessions(userId);
    }
    res.json({ success: true, data: sanitizeUser(updated) });
  });

  app.post('/api/users/:id/reset-password', enforcePermission('manage_users'), passwordResetLimiter, async (req, res) => {
    const userId = req.params.id;
    const auth = (req as AuthenticatedRequest).auth!;
    const targetIdx = db.users.findIndex((u) => u.id === userId);
    if (targetIdx === -1) {
      return res.status(404).json({ success: false, error: 'Utilisateur introuvable.' });
    }
    const target = db.users[targetIdx];
    if (isSuperAdminRole(target.role, db.roles) && !isSuperAdminRole(auth.user.role, db.roles)) {
      return res.status(403).json({
        success: false,
        error: 'Seul un Super Admin peut réinitialiser le mot de passe d’un Super Admin.',
      });
    }

    const { password } = req.body || {};
    if (
      typeof password !== 'string' ||
      password.length < MIN_PASSWORD_LENGTH ||
      password.length > PAYLOAD_LIMIT_CONFIG.maxPasswordLength
    ) {
      return res.status(400).json({
        success: false,
        error: `Le nouveau mot de passe doit contenir entre ${MIN_PASSWORD_LENGTH} et ${PAYLOAD_LIMIT_CONFIG.maxPasswordLength} caractères.`,
      });
    }

    const updated: StoredUser = {
      ...target,
      passwordHash: hashPassword(password),
      must_change_password: true,
      failed_attempts: 0,
      locked_until: null,
    };
    db.users[targetIdx] = updated;
    const saved = await persistOrRespondError(res, () => {
      db.users[targetIdx] = target;
    });
    if (!saved) return;
    if (userId !== auth.user.id) {
      await revokeUserSessions(userId);
    }
    res.json({ success: true, data: sanitizeUser(updated) });
  });

  app.delete('/api/users/:id', enforcePermission('manage_users'), async (req, res) => {
    const userId = req.params.id;
    const auth = (req as AuthenticatedRequest).auth!;
    const target = db.users.find((u) => u.id === userId);
    if (target && isSuperAdminRole(target.role, db.roles) && !isSuperAdminRole(auth.user.role, db.roles)) {
      return res.status(403).json({
        success: false,
        error: 'Seul un Super Admin peut supprimer un compte Super Admin.',
      });
    }

    const check = canDeleteUser(userId, auth.user.id, db.users.map(sanitizeUser), db.roles);
    if (!check.allowed) {
      return res.status(400).json({ success: false, error: check.reason });
    }

    const prevUsers = db.users;
    db.users = prevUsers.filter((u) => u.id !== userId);
    const saved = await persistOrRespondError(res, () => {
      db.users = prevUsers;
    });
    if (!saved) return;
    await revokeUserSessions(userId);
    res.json({ success: true, message: 'Utilisateur supprimé avec succès.' });
  });

  // --- ROLES CRUD ---
  app.get('/api/roles', requireAuth, (_req, res) => {
    res.json({ success: true, data: getDbRoles() });
  });

  app.post('/api/roles', enforcePermission('manage_roles'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const { name, key, description, permissions, badgeColor } = req.body || {};
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.trim().length > 100 ||
      typeof key !== 'string' ||
      !key.trim() ||
      key.trim().length > 60
    ) {
      return res.status(400).json({ success: false, error: 'Nom et identifiant de rôle (clé) sont obligatoires.' });
    }
    if (description !== undefined && (typeof description !== 'string' || description.length > 500)) {
      return res.status(400).json({ success: false, error: 'Description de rôle trop longue (max 500 car.).' });
    }
    if (badgeColor !== undefined && !isValidBadgeColor(badgeColor)) {
      return res.status(400).json({ success: false, error: 'Couleur de badge invalide.' });
    }

    const normKey = normalizeRoleKey(key);
    if (normKey === 'super_admin' || normKey === 'superadmin') {
      return res.status(403).json({ success: false, error: 'Identifiant de rôle réservé au système.' });
    }
    if (normKey === normalizeRoleKey(auth.user.role)) {
      return res.status(403).json({ success: false, error: 'Vous ne pouvez pas modifier votre propre rôle.' });
    }
    if (!normKey || db.roles.some((r) => normalizeRoleKey(r.key) === normKey)) {
      return res.status(400).json({ success: false, error: 'Un rôle avec cet identifiant existe déjà.' });
    }

    const validPermissions =
      permissions === undefined ? (['view_dashboard'] as PermissionKey[]) : sanitizePermissions(permissions);
    if (!validPermissions) {
      return res.status(400).json({ success: false, error: 'Liste de permissions invalide.' });
    }
    if (!canActorGrantPermissions(auth.user.role, validPermissions, db.roles)) {
      return res.status(403).json({
        success: false,
        error: 'Vous ne pouvez pas attribuer des permissions que vous ne possédez pas.',
      });
    }

    const newRole: Role = {
      id: generateNextId('ROLE', db.roles.map((r) => r.id)),
      name: name.trim(),
      key: normKey,
      description: typeof description === 'string' ? description.trim() : '',
      permissions: validPermissions,
      isSystem: false,
      badgeColor:
        typeof badgeColor === 'string' && badgeColor.trim()
          ? badgeColor.trim()
          : 'bg-cyan-50 text-cyan-800 border-cyan-300',
      created_at: new Date().toISOString().split('T')[0],
    };

    db.roles.push(newRole);
    const saved = await persistOrRespondError(res, () => {
      db.roles = db.roles.filter((r) => r.id !== newRole.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: newRole });
  });

  app.put('/api/roles/:id', enforcePermission('manage_roles'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const roleId = req.params.id;
    const roleIndex = db.roles.findIndex((r) => r.id === roleId);
    if (roleIndex === -1) {
      return res.status(404).json({ success: false, error: 'Rôle introuvable.' });
    }

    const target = db.roles[roleIndex];
    const { name, description, permissions, badgeColor } = req.body || {};

    if (normalizeRoleKey(target.key) === 'super_admin' && permissions !== undefined) {
      return res.status(400).json({ success: false, error: 'Les droits du rôle Super Admin sont verrouillés.' });
    }
    if (isCallerOwnRole(target, auth.user)) {
      return res.status(403).json({
        success: false,
        error: 'Vous ne pouvez pas modifier votre propre rôle.',
      });
    }

    const updatedRole: Role = { ...target };
    if (permissions !== undefined) {
      const validPermissions = sanitizePermissions(permissions);
      if (!validPermissions) {
        return res.status(400).json({ success: false, error: 'Liste de permissions invalide.' });
      }
      if (!canActorGrantPermissions(auth.user.role, validPermissions, db.roles)) {
        return res.status(403).json({
          success: false,
          error: 'Vous ne pouvez pas attribuer des permissions que vous ne possédez pas.',
        });
      }
      updatedRole.permissions = validPermissions;
    }

    if (typeof name === 'string' && name.trim()) {
      if (name.trim().length > 100) {
        return res.status(400).json({ success: false, error: 'Nom de rôle trop long (max 100 car.).' });
      }
      updatedRole.name = name.trim();
    }
    if (typeof description === 'string') {
      if (description.length > 500) {
        return res.status(400).json({ success: false, error: 'Description de rôle trop longue (max 500 car.).' });
      }
      updatedRole.description = description.trim();
    }
    if (typeof badgeColor === 'string' && badgeColor.trim()) {
      if (!isValidBadgeColor(badgeColor)) {
        return res.status(400).json({ success: false, error: 'Couleur de badge invalide.' });
      }
      updatedRole.badgeColor = badgeColor.trim();
    }

    db.roles[roleIndex] = updatedRole;
    const saved = await persistOrRespondError(res, () => {
      db.roles[roleIndex] = target;
    });
    if (!saved) return;
    res.json({ success: true, data: updatedRole });
  });

  app.delete('/api/roles/:id', enforcePermission('manage_roles'), async (req, res) => {
    const roleId = req.params.id;
    const check = canDeleteRole(roleId, db.users.map(sanitizeUser), db.roles);
    if (!check.allowed) {
      return res.status(400).json({ success: false, error: check.reason });
    }

    const prevRoles = db.roles;
    db.roles = prevRoles.filter((r) => r.id !== roleId);
    const saved = await persistOrRespondError(res, () => {
      db.roles = prevRoles;
    });
    if (!saved) return;
    res.json({ success: true, message: 'Rôle supprimé avec succès.' });
  });

  app.put('/api/roles/:id/permissions', enforcePermission('manage_roles'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const roleId = req.params.id;
    const validPermissions = sanitizePermissions(req.body?.permissions);
    if (!validPermissions) {
      return res.status(400).json({ success: false, error: 'Format des permissions invalide.' });
    }

    const roleIndex = db.roles.findIndex((r) => r.id === roleId || r.key === roleId);
    if (roleIndex === -1) {
      return res.status(404).json({ success: false, error: 'Rôle introuvable.' });
    }

    if (normalizeRoleKey(db.roles[roleIndex].key) === 'super_admin') {
      return res.status(400).json({ success: false, error: 'Les droits du rôle Super Admin sont verrouillés.' });
    }
    if (isCallerOwnRole(db.roles[roleIndex], auth.user)) {
      return res.status(403).json({
        success: false,
        error: 'Vous ne pouvez pas modifier les permissions de votre propre rôle.',
      });
    }

    if (!canActorGrantPermissions(auth.user.role, validPermissions, db.roles)) {
      return res.status(403).json({
        success: false,
        error: 'Vous ne pouvez pas attribuer des permissions que vous ne possédez pas.',
      });
    }

    const prevRole = db.roles[roleIndex];
    const updatedRole: Role = { ...prevRole, permissions: validPermissions };
    db.roles[roleIndex] = updatedRole;
    const saved = await persistOrRespondError(res, () => {
      db.roles[roleIndex] = prevRole;
    });
    if (!saved) return;
    res.json({ success: true, data: updatedRole });
  });

  // --- WORKFLOW ACTIONS (Persisted) ---
  app.post('/api/actions/cancel-pack', enforcePermission('cancel_pack'), workflowActionLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const { contractId, motif } = req.body || {};
    if (typeof contractId !== 'string' || !contractId.trim() || contractId.trim().length > 80) {
      return res.status(400).json({ success: false, error: 'Identifiant du contrat invalide.' });
    }
    if (motif !== undefined && (typeof motif !== 'string' || motif.length > 500)) {
      return res.status(400).json({ success: false, error: 'Motif invalide (max 500 car.).' });
    }
    const cleanId = contractId.trim();
    const targetIdx = db.contracts.findIndex((c) => c.id === cleanId || c.numero_contrat === cleanId);
    if (targetIdx === -1) {
      return res.status(404).json({ success: false, error: 'Contrat introuvable.' });
    }

    const cleanMotif =
      typeof motif === 'string' && motif.trim() ? motif.trim() : 'Annulation autorisée par rôle habilité';
    const prev = db.contracts[targetIdx];
    const updatedContract: Contract = { ...prev, statut: 'résilié' };
    const prevAuditLogs = db.auditLogs;
    db.contracts[targetIdx] = updatedContract;

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Contracts',
      prev.id,
      { statut: prev.statut },
      { statut: 'résilié', motif: cleanMotif },
      req.ip || 'server'
    );

    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertContractWithAuditInDb({ contract: updatedContract, auditEntry }),
      () => {
        db.contracts[targetIdx] = prev;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;

    res.json({
      success: true,
      message: `Contrat de maintenance ${cleanId} annulé/résilié avec succès (Workflow Annuler le pack validé).`,
      motif: cleanMotif,
      contract: updatedContract,
    });
  });

  app.post('/api/actions/cancel-extras', enforcePermission('cancel_extras'), workflowActionLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const { invoiceId, extraId, motif } = req.body || {};
    if (typeof invoiceId !== 'string' || !invoiceId.trim() || invoiceId.trim().length > 80) {
      return res.status(400).json({ success: false, error: 'Identifiant de facture invalide.' });
    }
    if (extraId !== undefined && (typeof extraId !== 'string' || extraId.length > 80)) {
      return res.status(400).json({ success: false, error: 'Identifiant d’extra invalide.' });
    }
    if (motif !== undefined && (typeof motif !== 'string' || motif.length > 500)) {
      return res.status(400).json({ success: false, error: 'Motif invalide (max 500 car.).' });
    }

    const cleanInvId = invoiceId.trim();
    const targetIdx = db.invoices.findIndex((i) => i.id === cleanInvId || i.numero === cleanInvId);
    if (targetIdx === -1) {
      return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    }

    const prev = db.invoices[targetIdx];
    if (prev.statut === 'payée' || prev.statut === 'annulée') {
      return res.status(409).json({
        success: false,
        error: `Impossible d'annuler un extra sur une facture ${prev.statut}.`,
      });
    }

    const items = Array.isArray(prev.items) ? prev.items : [];
    const cleanExtraId = typeof extraId === 'string' ? extraId.trim() : '';
    if (!cleanExtraId || !items.some((item) => item.id === cleanExtraId)) {
      return res.status(404).json({ success: false, error: 'Extra introuvable sur cette facture.' });
    }

    const remainingItems = items.filter((item) => item.id !== cleanExtraId);
    const totals = calculateInvoiceTotals(remainingItems, prev.remise, prev.taux_tva);
    const newReste = round2(Math.max(0, totals.totalTtc - (Number(prev.montant_paye) || 0)));
    const cleanMotif =
      typeof motif === 'string' && motif.trim()
        ? motif.trim()
        : "Suppression d'extra autorisée par caissier ou administrateur";

    const updatedInvoice: Invoice = {
      ...prev,
      items: remainingItems,
      total_ht: totals.totalHt,
      montant_tva: totals.montantTva,
      total_ttc: totals.totalTtc,
      reste_a_payer: newReste,
    };

    const prevAuditLogs = db.auditLogs;
    db.invoices[targetIdx] = updatedInvoice;

    const auditEntry = appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Invoices_Extras',
      prev.id,
      { total_ttc: prev.total_ttc, item_count: items.length },
      {
        extra_id: cleanExtraId,
        total_ttc: totals.totalTtc,
        reste_a_payer: newReste,
        motif: cleanMotif,
      },
      req.ip || 'server'
    );

    const saved = await runDrizzleMutationOrRespondError(
      res,
      () => upsertInvoiceWithAuditInDb({ invoice: updatedInvoice, auditEntries: [auditEntry] }),
      () => {
        db.invoices[targetIdx] = prev;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;

    res.json({
      success: true,
      message: `Extra ${cleanExtraId} de la facture ${cleanInvId} annulé avec succès (Workflow Extras cancellation validé).`,
      motif: cleanMotif,
      invoice: updatedInvoice,
    });
  });

  // --- GOOGLE ACCESS WAITLIST (Admin & Super Admin ONLY) ---
  app.get('/api/access-requests', requireAdminLevel, (req, res) => {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const rows = (db.accessRequests || [])
      .filter((r) => !statusFilter || statusFilter === 'all' || r.status === statusFilter)
      .slice()
      .sort((a, b) => (b.last_attempt_at || '').localeCompare(a.last_attempt_at || ''));
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });

  app.get('/api/access-requests/export', requireAdminLevel, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const rows = (db.accessRequests || [])
      .filter((r) => !statusFilter || statusFilter === 'all' || r.status === statusFilter)
      .slice()
      .sort((a, b) => (b.last_attempt_at || '').localeCompare(a.last_attempt_at || ''));

    const csvCell = (val: unknown) => {
      const safe = sanitizeForSheet(val === undefined || val === null ? '' : String(val));
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const header = [
      'ID',
      'Email',
      'Nom',
      'Statut',
      'Rôle assigné',
      'Employee ID',
      'Tentatives',
      'Première demande',
      'Dernière tentative',
      'Validé par',
      'Date validation',
      'Notes',
    ].join(',');
    const lines = rows.map((r) =>
      [
        r.id,
        r.email,
        r.name,
        r.status,
        r.assigned_role || '',
        r.employee_id || '',
        r.attempt_count,
        r.requested_at,
        r.last_attempt_at,
        r.reviewed_by || '',
        r.reviewed_at || '',
        r.notes || '',
      ]
        .map(csvCell)
        .join(',')
    );

    const prevAuditLogs = db.auditLogs;
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'valider',
      'AccessRequests',
      'EXPORT_CSV',
      null,
      { exported_count: rows.length, filter: statusFilter || 'all' },
      req.ip || 'server'
    );
    const saved = await persistOrRespondError(res, () => {
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="waitlist_access_requests.csv"');
    return res.send('\uFEFF' + [header, ...lines].join('\r\n'));
  });

  app.post('/api/access-requests/:id/approve', requireAdminLevel, userWriteLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const reqIdx = (db.accessRequests || []).findIndex((r) => r.id === req.params.id);
    if (reqIdx === -1) {
      return res.status(404).json({ success: false, error: 'Demande introuvable.' });
    }
    const targetReq = db.accessRequests[reqIdx];
    const body = stripDangerousKeys(
      (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    );
    const roleKeyRaw = typeof body.role === 'string' && body.role.trim() ? body.role.trim() : 'employe';
    const roleObj = findRole(roleKeyRaw, db.roles);
    if (!roleObj) {
      return res.status(400).json({ success: false, error: 'Rôle sélectionné introuvable.' });
    }
    if (normalizeRoleKey(roleObj.key) === 'super_admin' && !isSuperAdminRole(auth.user.role, db.roles)) {
      return res.status(403).json({
        success: false,
        error: 'Seul un Super Admin peut valider un accès avec le rôle Super Admin.',
      });
    }
    if (!canActorGrantPermissions(auth.user.role, roleObj.permissions, db.roles)) {
      return res.status(403).json({
        success: false,
        error: 'Vous ne pouvez pas attribuer un rôle disposant de permissions supérieures aux vôtres.',
      });
    }
    const employeeId = typeof body.employee_id === 'string' ? body.employee_id.trim().slice(0, 80) : '';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : targetReq.notes || '';
    const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);

    const prevReq = { ...targetReq };
    const prevUsers = db.users.map((u) => ({ ...u }));
    const prevAuditLogs = db.auditLogs;

    // Create or activate the user account linked to firebase_uid
    const existingUserIdx = db.users.findIndex(
      (u) => u.firebase_uid === targetReq.firebase_uid || u.email.toLowerCase() === targetReq.email.toLowerCase()
    );
    let resultingUser: StoredUser;
    if (existingUserIdx >= 0) {
      const existing = db.users[existingUserIdx];
      if (isSuperAdminRole(existing.role, db.roles) && !isSuperAdminRole(auth.user.role, db.roles)) {
        return res.status(403).json({
          success: false,
          error: 'Seul un Super Admin peut modifier un compte Super Admin.',
        });
      }
      resultingUser = {
        ...existing,
        firebase_uid: targetReq.firebase_uid,
        role: roleObj.key,
        role_id: roleObj.id,
        employee_id: employeeId || existing.employee_id,
        active: true,
      };
      db.users[existingUserIdx] = resultingUser;
    } else {
      resultingUser = {
        id: generateNextId('USR'),
        firebase_uid: targetReq.firebase_uid,
        employee_id: employeeId,
        email: targetReq.email.toLowerCase(),
        name: targetReq.name,
        role: roleObj.key,
        role_id: roleObj.id,
        active: true,
        failed_attempts: 0,
        locked_until: null,
        must_change_password: false,
        created_at: nowIso.slice(0, 10),
      };
      db.users = [resultingUser, ...db.users];
    }

    const updatedReq: AccessRequest = {
      ...targetReq,
      status: 'approved',
      assigned_role: roleObj.key,
      employee_id: employeeId,
      notes,
      reviewed_by: auth.user.email,
      reviewed_at: nowIso,
    };
    db.accessRequests[reqIdx] = updatedReq;

    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'valider',
      'AccessRequests',
      updatedReq.id,
      { status: prevReq.status, email: prevReq.email },
      { status: 'approved', email: updatedReq.email, assigned_role: roleObj.key, employee_id: employeeId },
      req.ip || 'server'
    );

    const saved = await persistOrRespondError(res, () => {
      db.accessRequests[reqIdx] = prevReq;
      db.users = prevUsers;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;

    return res.json({
      success: true,
      data: updatedReq,
      user: sanitizeUser(resultingUser),
    });
  });

  app.post('/api/access-requests/:id/reject', requireAdminLevel, userWriteLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const reqIdx = (db.accessRequests || []).findIndex((r) => r.id === req.params.id);
    if (reqIdx === -1) {
      return res.status(404).json({ success: false, error: 'Demande introuvable.' });
    }
    const targetReq = db.accessRequests[reqIdx];
    const body = stripDangerousKeys(
      (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    );
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : targetReq.notes || '';
    const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);

    const prevReq = { ...targetReq };
    const prevAuditLogs = db.auditLogs;
    const updatedReq: AccessRequest = {
      ...targetReq,
      status: 'rejected',
      notes,
      reviewed_by: auth.user.email,
      reviewed_at: nowIso,
    };
    db.accessRequests[reqIdx] = updatedReq;

    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'AccessRequests',
      updatedReq.id,
      { status: prevReq.status, email: prevReq.email },
      { status: 'rejected', email: updatedReq.email, notes },
      req.ip || 'server'
    );

    const saved = await persistOrRespondError(res, () => {
      db.accessRequests[reqIdx] = prevReq;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;

    return res.json({ success: true, data: updatedReq });
  });

  // Edit waitlist record metadata only (never mutates db.users)
  app.put('/api/access-requests/:id', requireAdminLevel, userWriteLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const reqIdx = (db.accessRequests || []).findIndex((r) => r.id === req.params.id);
    if (reqIdx === -1) {
      return res.status(404).json({ success: false, error: 'Demande introuvable.' });
    }
    const body = stripDangerousKeys(
      (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    );
    const validCheck = validateAccessRequestFields(body);
    if (!validCheck.valid) {
      return res.status(400).json({ success: false, error: validCheck.error });
    }
    if (
      typeof body.assigned_role === 'string' &&
      normalizeRoleKey(body.assigned_role) === 'super_admin' &&
      !isSuperAdminRole(auth.user.role, db.roles)
    ) {
      return res.status(403).json({
        success: false,
        error: 'Seul un Super Admin peut assigner le rôle Super Admin.',
      });
    }

    const prevReq = { ...db.accessRequests[reqIdx] };
    const prevAuditLogs = db.auditLogs;
    const updatedReq: AccessRequest = {
      ...prevReq,
      ...(typeof body.name === 'string' && body.name.trim() ? { name: body.name.trim() } : {}),
      ...(typeof body.notes === 'string' ? { notes: body.notes.trim() } : {}),
      ...(typeof body.assigned_role === 'string' ? { assigned_role: body.assigned_role.trim() || undefined } : {}),
      ...(typeof body.employee_id === 'string' ? { employee_id: body.employee_id.trim() || undefined } : {}),
      ...(body.status === 'pending' || body.status === 'approved' || body.status === 'rejected'
        ? { status: body.status }
        : {}),
    };
    db.accessRequests[reqIdx] = updatedReq;

    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'AccessRequests',
      updatedReq.id,
      { name: prevReq.name, status: prevReq.status, notes: prevReq.notes, assigned_role: prevReq.assigned_role },
      { name: updatedReq.name, status: updatedReq.status, notes: updatedReq.notes, assigned_role: updatedReq.assigned_role },
      req.ip || 'server'
    );

    const saved = await persistOrRespondError(res, () => {
      db.accessRequests[reqIdx] = prevReq;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;

    return res.json({ success: true, data: updatedReq });
  });

  // Delete waitlist record only (never deletes an approved account in db.users)
  app.delete('/api/access-requests/:id', requireAdminLevel, userWriteLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const reqIdx = (db.accessRequests || []).findIndex((r) => r.id === req.params.id);
    if (reqIdx === -1) {
      return res.status(404).json({ success: false, error: 'Demande introuvable.' });
    }
    const prevRequests = db.accessRequests;
    const removed = prevRequests[reqIdx];
    const prevAuditLogs = db.auditLogs;

    db.accessRequests = prevRequests.filter((r) => r.id !== removed.id);
    appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'AccessRequests',
      removed.id,
      { email: removed.email, name: removed.name, status: removed.status },
      null,
      req.ip || 'server'
    );

    const saved = await persistOrRespondError(res, () => {
      db.accessRequests = prevRequests;
      db.auditLogs = prevAuditLogs;
    });
    if (!saved) return;

    return res.json({ success: true, message: 'Enregistrement supprimé de la liste d’attente.' });
  });

  // --- FILE UPLOADS & AUTOMATION JOBS ---
  app.post('/api/uploads', requireAuth, (req, res) => {
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64 : '';
    if (!mimeType || !dataBase64) {
      return res.status(400).json({ success: false, error: 'mimeType et dataBase64 sont obligatoires.' });
    }
    const result = saveUploadedFile({
      uploadsDir: resolveUploadsDir(),
      mimeType,
      dataBase64,
    });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    return res.status(201).json({
      success: true,
      url: `/api/uploads/${result.filename}`,
      filename: result.filename,
      mimeType: result.mimeType,
      size: result.size,
    });
  });

  app.get('/api/uploads/:filename', requireAuth, (req, res) => {
    const resolved = resolveSafeUploadFile(resolveUploadsDir(), req.params.filename);
    if (!resolved.ok) {
      return res.status(resolved.status).json({ success: false, error: resolved.error });
    }
    res.setHeader('Content-Type', resolved.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    return res.sendFile(resolved.filePath);
  });

  let automationInFlight = false;
  app.post('/api/automation/run', enforcePermission('manage_settings'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (automationInFlight) {
      return res.status(409).json({ success: false, error: 'Une tâche d’automatisation est déjà en cours.' });
    }
    automationInFlight = true;
    try {
      const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
      const today =
        typeof body.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.today.trim())
          ? body.today.trim()
          : new Date().toISOString().split('T')[0];

      const usedKeys = new Set<string>(Object.keys(db.idempotencyKeys || {}));
      const plan = planRecurringBillingBatch({
        contracts: db.contracts,
        existingInvoices: db.invoices,
        clients: db.clients,
        settings: db.settings,
        today,
        usedIdempotencyKeys: usedKeys,
        idFactory: (idx) => `INV-AUTO-${today.replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}-${idx}`,
      });

      if (plan.newInvoices.length > 0) {
        const prevInvoices = db.invoices;
        const prevContracts = db.contracts;
        const prevAuditLogs = db.auditLogs;
        const prevIdem = db.idempotencyKeys || {};

        db.invoices = [...plan.newInvoices, ...db.invoices];
        const updatedMap = new Map(plan.updatedContracts.map((c) => [c.id, c]));
        db.contracts = db.contracts.map((c) => updatedMap.get(c.id) || c);
        const nextIdem = { ...prevIdem };
        for (const k of plan.idempotencyKeys) {
          nextIdem[k.key] = { scope: k.scope, response: k.response, createdAt: new Date().toISOString() };
        }
        db.idempotencyKeys = nextIdem;

        const auditEntry = appendServerAudit(
          { id: auth.user.id, name: auth.user.name },
          'créer',
          'Invoices',
          'AUTOMATION_CRON',
          null,
          { today, invoicesCreated: plan.newInvoices.length },
          req.ip || 'server'
        );

        const saved = await runDrizzleMutationOrRespondError(
          res,
          () =>
            runRecurringBillingTransactionInDb({
              invoices: plan.newInvoices,
              contracts: plan.updatedContracts,
              auditEntries: [auditEntry],
              idempotencyEntries: plan.idempotencyKeys,
            }),
          () => {
            db.invoices = prevInvoices;
            db.contracts = prevContracts;
            db.auditLogs = prevAuditLogs;
            db.idempotencyKeys = prevIdem;
          }
        );
        if (!saved) return;
      }

      const overdue = computeOverdueReminders({
        invoices: db.invoices,
        clients: db.clients,
        reminders: Array.isArray(db.paymentReminders) ? db.paymentReminders : [],
        settings: db.settings,
        today,
      });

      return res.json({
        success: true,
        today,
        recurringInvoicesCreated: plan.newInvoices.length,
        overdueInvoicesCount: overdue.length,
        eligibleRemindersCount: overdue.filter((r) => r.eligible_for_reminder).length,
      });
    } finally {
      automationInFlight = false;
    }
  });

  // Return JSON 404 for unknown API routes instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({
      success: false,
      error: 'Route API introuvable.',
    });
  });

  // Final sanitized error handler (never leaks stack traces or internals)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    console.error(`[DEVNAPP Server] Unhandled error (${req.method}): ${sanitizeServerErrorName(err)}`);
    if (res.headersSent) return;
    return res.status(500).json({
      success: false,
      error: 'Erreur interne du serveur.',
    });
  });

  return app;
}

async function startServer() {
  try {
    validateProductionEnv();
  } catch (err) {
    console.error(`[DEVNAPP ERP Server] ${(err as Error).message}`);
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production' && !(process.env.SESSION_SECRET || '').trim()) {
    console.warn(
      '[DEVNAPP ERP Server] SESSION_SECRET not set; using an ephemeral CSPRNG secret for this instance (sessions reset on container restart).'
    );
  }
  if (process.env.NODE_ENV === 'production' && !(process.env.ALLOWED_ORIGINS || '').trim()) {
    console.warn(
      '[DEVNAPP ERP Server] ALLOWED_ORIGINS not set; localhost default origins are disabled in production.'
    );
  }
  const app = await createExpressApp();
  const PORT = Number(process.env.PORT) || 3000;

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    const staticOpts = { dotfiles: 'ignore' as const, index: false };
    app.use('/Syst-me-de-Gestion-Interne-ERP', express.static(distDir, staticOpts));
    app.use(express.static(distDir, staticOpts));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      plugins: [
        {
          name: 'disable-vite-client-ws',
          transform(code, id) {
            if (id.replace(/\\/g, '/').includes('/vite/dist/client/client.mjs')) {
              return code.replace(
                'transport.connect(createHMRHandler(handleMessage));',
                '/* Vite WebSocket disabled in middleware mode */'
              );
            }
          },
        },
      ],
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    const backendMode = usePostgres ? 'postgresql-cloudsql' : `file-json:${currentStorePath}`;
    console.log(`[DEVNAPP ERP Server] listening on http://0.0.0.0:${PORT} (storage: ${backendMode})`);
  });
  httpServer.requestTimeout = PAYLOAD_LIMIT_CONFIG.serverRequestTimeoutMs;
  httpServer.headersTimeout = PAYLOAD_LIMIT_CONFIG.serverHeadersTimeoutMs;
  httpServer.keepAliveTimeout = PAYLOAD_LIMIT_CONFIG.serverKeepAliveTimeoutMs;

  if (process.env.ENABLE_AUTOMATION_CRON === 'true') {
    const intervalMs = Math.max(60_000, Number(process.env.AUTOMATION_CRON_INTERVAL_MS) || 3_600_000);
    setInterval(() => {
      const today = new Date().toISOString().split('T')[0];
      const usedKeys = new Set<string>(Object.keys(db.idempotencyKeys || {}));
      const plan = planRecurringBillingBatch({
        contracts: db.contracts,
        existingInvoices: db.invoices,
        clients: db.clients,
        settings: db.settings,
        today,
        usedIdempotencyKeys: usedKeys,
        idFactory: (idx) => `INV-CRON-${today.replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}-${idx}`,
      });
      if (plan.newInvoices.length > 0) {
        db.invoices = [...plan.newInvoices, ...db.invoices];
        const updatedMap = new Map(plan.updatedContracts.map((c) => [c.id, c]));
        db.contracts = db.contracts.map((c) => updatedMap.get(c.id) || c);
        for (const k of plan.idempotencyKeys) {
          db.idempotencyKeys = {
            ...(db.idempotencyKeys || {}),
            [k.key]: { scope: k.scope, response: k.response, createdAt: new Date().toISOString() },
          };
        }
        const auditEntry = appendServerAudit(
          { id: 'SYSTEM', name: 'Automation Scheduler' },
          'créer',
          'Invoices',
          'AUTOMATION_CRON',
          null,
          { today, invoicesCreated: plan.newInvoices.length },
          '127.0.0.1'
        );
        if (usePostgres && !persistOverride) {
          void runRecurringBillingTransactionInDb({
            invoices: plan.newInvoices,
            contracts: plan.updatedContracts,
            auditEntries: [auditEntry],
            idempotencyEntries: plan.idempotencyKeys,
          }).catch((err) => {
            console.error(`[DEVNAPP Cron] Billing tick failed: ${sanitizeServerErrorName(err)}`);
          });
        } else {
          void persistDb().catch(() => undefined);
        }
      }
    }, intervalMs).unref();
  }
}

// Only start when executed directly
if (process.argv[1] && process.argv[1].endsWith('server.ts')) {
  startServer().catch((err) => {
    console.error(`[DEVNAPP Server] Failed to start server: ${sanitizeServerErrorName(err)}`);
    process.exit(1);
  });
}

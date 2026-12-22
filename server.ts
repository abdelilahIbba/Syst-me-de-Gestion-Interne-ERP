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
import { canDeleteClientSafely } from './src/utils/clientDelete.ts';
import { sanitizeForSheet } from './src/utils/calculations.ts';
import { AccessRequest, AuditLogEntry, Role, User, PermissionKey, Client } from './src/types/index.ts';
import {
  COLLECTION_WRITE_PERMISSIONS,
  ErpBusinessState,
  PersistedDatabase,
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
  linkExistingFirebaseUser,
  loadDatabaseFromPostgres,
  saveDatabaseToPostgres,
} from './server/postgresStore.ts';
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
  tokenId: string;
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

// --- Signed Session Tokens (HMAC-SHA256 + server-side revocation map) ---
function signTokenPayload(payloadB64: string): string {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
}

function issueSessionToken(userId: string): { token: string; tokenId: string; expiresAt: number } {
  const tokenId = crypto.randomUUID();
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payloadB64 = Buffer.from(JSON.stringify({ uid: userId, tid: tokenId, exp: expiresAt })).toString('base64url');
  const sig = signTokenPayload(payloadB64);
  activeSessions.set(tokenId, { userId, tokenId, expiresAt });
  return { token: `${payloadB64}.${sig}`, tokenId, expiresAt };
}

function verifySessionToken(token: string): SessionRecord | null {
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
    if (Date.now() > payload.exp) {
      activeSessions.delete(payload.tid);
      return null;
    }

    const session = activeSessions.get(payload.tid);
    if (!session || session.userId !== payload.uid || Date.now() > session.expiresAt) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function revokeUserSessions(userId: string) {
  for (const [tokenId, session] of activeSessions.entries()) {
    if (session.userId === userId) {
      activeSessions.delete(tokenId);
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
let activeSessions = new Map<string, SessionRecord>();

async function ensurePostgresLoaded(): Promise<void> {
  if (!usePostgres || pgInitialized) return;
  if (!pgInitPromise) {
    pgInitPromise = (async () => {
      try {
        db = await loadDatabaseFromPostgres(getEnvAdminPasswordHash());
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
  activeSessions = new Map<string, SessionRecord>();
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
  const session = verifySessionToken(token);
  if (session) {
    const user = db.users.find((u) => u.id === session.userId);
    if (!user || !user.active) {
      activeSessions.delete(session.tokenId);
      return res.status(401).json({
        success: false,
        error: 'Session révoquée ou compte suspendu.',
      });
    }
    (req as AuthenticatedRequest).auth = { user, tokenId: session.tokenId, token };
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
) {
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
  const jsonSync = express.json({ limit: PAYLOAD_LIMIT_CONFIG.syncJson });

  app.use('/api/erp/sync', erpSyncIpLimiter, requireAuth, erpSyncUserLimiter, jsonSync);
  app.use('/api/site-visits', requireAuth, jsonSiteVisit);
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

    const { token, expiresAt } = issueSessionToken(superAdmin.id);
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

    const { token, expiresAt } = issueSessionToken(user.id);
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

        const { token, expiresAt } = issueSessionToken(linkedUser.id);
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

  app.post('/api/auth/logout', requireAuth, (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    if (!auth.tokenId.startsWith('fb:')) {
      activeSessions.delete(auth.tokenId);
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
  // Clients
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
    (req, res) => {
      const auth = (req as AuthenticatedRequest).auth!;
      const fullAccess = [
        'manage_clients',
        'manage_projects',
        'manage_contracts',
        'manage_invoices',
        'manage_quotes',
        'manage_reminders',
      ].some((p) => hasPermission(auth.user.role, p as PermissionKey, db.roles));
      const rows = fullAccess
        ? db.clients
        : db.clients.map((c) => ({
            ...c,
            ice: '',
            if: '',
            rc: '',
            email: '',
            telephone: '',
            adresse: '',
            notes: '',
          }));
      const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
      if (!page.valid) return res.status(400).json({ success: false, error: page.error });
      return res.json(
        page.paginated
          ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
          : { success: true, data: page.data }
      );
    }
  );

  app.post('/api/clients', enforcePermission('manage_clients'), async (req, res) => {
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateClientFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const raisonSociale = typeof body.raison_sociale === 'string' ? body.raison_sociale.trim() : '';
    if (!raisonSociale) {
      return res.status(400).json({ success: false, error: 'La raison sociale est obligatoire.' });
    }
    const ice = typeof body.ice === 'string' ? body.ice.trim() : '';
    const duplicate = db.clients.find(
      (c) =>
        c.raison_sociale.toLowerCase() === raisonSociale.toLowerCase() ||
        (ice !== '' && c.ice.trim() === ice)
    );
    if (duplicate) {
      return res.status(400).json({
        success: false,
        error: `Un client avec la même raison sociale ou le même ICE existe déjà (${duplicate.code_client}).`,
      });
    }

    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.clients.some((c) => c.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un client avec cet identifiant existe déjà.' });
    }
    const id = requestedId || generateNextId('CLI', db.clients.map((c) => c.id));
    const nextCode =
      typeof body.code_client === 'string' && body.code_client.trim()
        ? body.code_client.trim()
        : `CLI-${String(db.clients.length + 1).padStart(3, '0')}`;

    const newClient: Client = {
      id,
      code_client: nextCode,
      raison_sociale: raisonSociale,
      type: (body.type as Client['type']) || 'société',
      ice,
      if: typeof body.if === 'string' ? body.if.trim() : '',
      rc: typeof body.rc === 'string' ? body.rc.trim() : '',
      contact_nom: typeof body.contact_nom === 'string' ? body.contact_nom.trim() : '',
      contact_fonction: typeof body.contact_fonction === 'string' ? body.contact_fonction.trim() : '',
      telephone: typeof body.telephone === 'string' ? body.telephone.trim() : '',
      email: typeof body.email === 'string' ? body.email.trim() : '',
      adresse: typeof body.adresse === 'string' ? body.adresse.trim() : '',
      ville: typeof body.ville === 'string' && body.ville.trim() ? body.ville.trim() : 'Casablanca',
      statut: (body.statut as Client['statut']) || 'actif',
      commercial_id: typeof body.commercial_id === 'string' ? body.commercial_id.trim() : '',
      date_creation: typeof body.date_creation === 'string' && body.date_creation.trim() ? body.date_creation.trim() : new Date().toISOString().split('T')[0],
      notes: typeof body.notes === 'string' ? body.notes.trim() : '',
    };

    db.clients.unshift(newClient);
    const saved = await persistOrRespondError(res, () => {
      db.clients = db.clients.filter((c) => c.id !== newClient.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: newClient });
  });

  app.put('/api/clients/:id', enforcePermission('manage_clients'), async (req, res) => {
    const clientId = req.params.id;
    const target = db.clients.find((c) => c.id === clientId);
    if (!target) {
      return res.status(404).json({ success: false, error: 'Client introuvable.' });
    }
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateClientFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const idx = db.clients.indexOf(target);
    const prevClient = { ...target };
    const updatedClient: Client = { ...target };
    if (typeof body.raison_sociale === 'string') {
      const nextName = body.raison_sociale.trim();
      if (!nextName) {
        return res.status(400).json({ success: false, error: 'La raison sociale ne peut pas être vide.' });
      }
      if (db.clients.some((c) => c.id !== clientId && c.raison_sociale.toLowerCase() === nextName.toLowerCase())) {
        return res.status(400).json({ success: false, error: 'Un autre client porte déjà cette raison sociale.' });
      }
      updatedClient.raison_sociale = nextName;
    }
    if (typeof body.ice === 'string') {
      const nextIce = body.ice.trim();
      if (nextIce && db.clients.some((c) => c.id !== clientId && c.ice.trim() === nextIce)) {
        return res.status(400).json({ success: false, error: 'Un autre client utilise déjà cet ICE.' });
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
        (updatedClient as any)[field] = body[field];
      }
    }
    db.clients[idx] = updatedClient;
    const saved = await persistOrRespondError(res, () => {
      db.clients[idx] = prevClient;
    });
    if (!saved) return;
    res.json({ success: true, data: updatedClient });
  });

  app.delete('/api/clients/:id', enforcePermission('manage_clients'), async (req, res) => {
    const clientId = req.params.id;
    const check = canDeleteClientSafely(clientId, db.projects, db.contracts, db.invoices);
    if (!check.allowed) {
      return res.status(400).json({
        success: false,
        error: `Suppression impossible : ce client est lié à ${check.counts.projects} projet(s), ${check.counts.contracts} contrat(s) et ${check.counts.invoices} facture(s).`,
        counts: check.counts,
      });
    }
    const idx = db.clients.findIndex((c) => c.id === clientId);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Client introuvable.' });
    }
    const prevClients = [...db.clients];
    db.clients.splice(idx, 1);
    const saved = await persistOrRespondError(res, () => {
      db.clients = prevClients;
    });
    if (!saved) return;
    res.json({ success: true, message: 'Client supprimé.' });
  });

  // Projects
  app.get('/api/projects', enforcePermission('manage_projects', 'manage_contracts', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.projects });
  });
  app.post('/api/projects', enforcePermission('manage_projects'), async (req, res) => {
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.client_id || !body.nom_systeme) {
      return res.status(400).json({ success: false, error: 'client_id et nom_systeme sont obligatoires.' });
    }
    const validCheck = validateProjectFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.projects.some((p) => p.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un projet avec cet identifiant existe déjà.' });
    }
    const project = { ...(body as any), id: requestedId || generateNextId('PRJ', db.projects.map((p) => p.id)) };
    db.projects.unshift(project);
    const saved = await persistOrRespondError(res, () => {
      db.projects = db.projects.filter((p) => p.id !== project.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: project });
  });
  app.put('/api/projects/:id', enforcePermission('manage_projects'), async (req, res) => {
    const idx = db.projects.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Projet introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateProjectFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.projects[idx];
    db.projects[idx] = { ...prev, ...(body as any), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.projects[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.projects[idx] });
  });

  // Contracts
  app.get('/api/contracts', enforcePermission('manage_contracts', 'cancel_pack', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.contracts });
  });
  app.post('/api/contracts', enforcePermission('manage_contracts'), async (req, res) => {
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const validCheck = validateContractFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.contracts.some((c) => c.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un contrat avec cet identifiant existe déjà.' });
    }
    const contract = { ...(body as any), id: requestedId || generateNextId('CTR', db.contracts.map((c) => c.id)) };
    db.contracts.unshift(contract);
    const saved = await persistOrRespondError(res, () => {
      db.contracts = db.contracts.filter((c) => c.id !== contract.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: contract });
  });
  app.put('/api/contracts/:id', enforcePermission('manage_contracts'), async (req, res) => {
    const idx = db.contracts.findIndex((c) => c.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Contrat introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateContractFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.contracts[idx];
    db.contracts[idx] = { ...prev, ...(body as any), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.contracts[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.contracts[idx] });
  });

  // Invoices
  app.get('/api/invoices', enforcePermission('manage_invoices', 'manage_reminders', 'cancel_extras', 'view_reports_exports'), (req, res) => {
    const page = applyOptionalPagination(db.invoices, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });
  app.post('/api/invoices', enforcePermission('manage_invoices'), async (req, res) => {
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
    const invoice = { ...(body as any), id: requestedId || generateNextId('INV', db.invoices.map((i) => i.id)) };
    db.invoices.unshift(invoice);
    const saved = await persistOrRespondError(res, () => {
      db.invoices = db.invoices.filter((i) => i.id !== invoice.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: invoice });
  });
  app.put('/api/invoices/:id', enforcePermission('manage_invoices'), async (req, res) => {
    const idx = db.invoices.findIndex((i) => i.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateInvoiceFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.invoices[idx];
    db.invoices[idx] = { ...prev, ...(body as any), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.invoices[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.invoices[idx] });
  });

  // Employees
  app.get(
    '/api/employees',
    enforcePermission('manage_employees', 'manage_payroll', 'manage_team_reports', 'manage_projects'),
    (req, res) => {
      const auth = (req as AuthenticatedRequest).auth!;
      const fullAccess =
        hasPermission(auth.user.role, 'manage_employees', db.roles) ||
        hasPermission(auth.user.role, 'manage_payroll', db.roles);
      if (fullAccess) {
        return res.json({ success: true, data: db.employees });
      }
      const scrubbed = db.employees.map((e) => ({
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
      res.json({ success: true, data: scrubbed });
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

  // Payrolls
  app.get('/api/payrolls', enforcePermission('manage_payroll', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.payrolls });
  });
  app.post('/api/payrolls', enforcePermission('manage_payroll'), async (req, res) => {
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
    const payroll = { ...(body as any), id: requestedId || generateNextId('PAY', db.payrolls.map((p) => p.id)) };
    db.payrolls.unshift(payroll);
    const saved = await persistOrRespondError(res, () => {
      db.payrolls = db.payrolls.filter((p) => p.id !== payroll.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: payroll });
  });
  app.put('/api/payrolls/:id', enforcePermission('manage_payroll'), async (req, res) => {
    const idx = db.payrolls.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Bulletin de paie introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validatePayrollFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.payrolls[idx];
    db.payrolls[idx] = { ...prev, ...(body as any), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.payrolls[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.payrolls[idx] });
  });

  // Quotes (Devis)
  app.get('/api/quotes', enforcePermission('manage_quotes', 'manage_invoices', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.quotes });
  });
  app.post('/api/quotes', enforcePermission('manage_quotes'), async (req, res) => {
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
    const quote = { ...(body as any), id: requestedId || generateNextId('QUO') };
    db.quotes.unshift(quote);
    const saved = await persistOrRespondError(res, () => {
      db.quotes = db.quotes.filter((q) => q.id !== quote.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: quote });
  });
  app.put('/api/quotes/:id', enforcePermission('manage_quotes'), async (req, res) => {
    const idx = db.quotes.findIndex((q) => q.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Devis introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateQuoteFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.quotes[idx];
    db.quotes[idx] = { ...prev, ...(body as any), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.quotes[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.quotes[idx] });
  });

  // Payments (Paiements)
  app.get('/api/payments', enforcePermission('manage_invoices', 'manage_reminders', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.payments });
  });
  app.post('/api/payments', enforcePermission('manage_invoices'), async (req, res) => {
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    if (!body.invoice_id || !body.client_id) {
      return res.status(400).json({ success: false, error: 'invoice_id et client_id sont obligatoires.' });
    }
    const validCheck = validatePaymentFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.payments.some((p) => p.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un paiement avec cet identifiant existe déjà.' });
    }
    const payment = { ...(body as any), id: requestedId || generateNextId('PAYM') };
    db.payments.unshift(payment);
    const saved = await persistOrRespondError(res, () => {
      db.payments = db.payments.filter((p) => p.id !== payment.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: payment });
  });
  app.put('/api/payments/:id', enforcePermission('manage_invoices'), async (req, res) => {
    const idx = db.payments.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Paiement introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validatePaymentFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.payments[idx];
    db.payments[idx] = { ...prev, ...(body as any), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.payments[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.payments[idx] });
  });

  // Expenses (Charges)
  app.get('/api/expenses', enforcePermission('manage_expenses', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.expenses });
  });
  app.post('/api/expenses', enforcePermission('manage_expenses'), async (req, res) => {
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
    const expense = { ...(body as any), id: requestedId || generateNextId('EXP') };
    db.expenses.unshift(expense);
    const saved = await persistOrRespondError(res, () => {
      db.expenses = db.expenses.filter((e) => e.id !== expense.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: expense });
  });
  app.put('/api/expenses/:id', enforcePermission('manage_expenses'), async (req, res) => {
    const idx = db.expenses.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Charge introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateExpenseFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.expenses[idx];
    db.expenses[idx] = { ...prev, ...(body as any), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.expenses[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.expenses[idx] });
  });

  // Daily Reports (Rapports journaliers)
  app.get('/api/daily-reports', requireAuth, (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const canSeeAll =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'view_reports_exports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    const rows = canSeeAll
      ? db.dailyReports
      : ownId
        ? db.dailyReports.filter((r) => r.employee_id === ownId)
        : [];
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
    const report = {
      ...(body as any),
      id: requestedId || generateNextId('REP'),
      employee_id: canManageTeam ? String(body.employee_id).trim() : ownId,
    };
    db.dailyReports.unshift(report);
    const saved = await persistOrRespondError(res, () => {
      db.dailyReports = db.dailyReports.filter((r) => r.id !== report.id);
    });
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
    db.dailyReports[idx] = {
      ...prev,
      ...(body as any),
      id: prev.id,
      employee_id: canManageTeam ? (body.employee_id || prev.employee_id) : prev.employee_id,
    };
    const saved = await persistOrRespondError(res, () => {
      db.dailyReports[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.dailyReports[idx] });
  });

  // Site Visits (Déplacements & visites terrain)
  app.get('/api/site-visits', requireAuth, (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const canSeeAll =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'manage_projects', db.roles) ||
      hasPermission(auth.user.role, 'view_reports_exports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    const rows = canSeeAll
      ? db.siteVisits
      : ownId
        ? db.siteVisits.filter((v) => v.employee_id === ownId)
        : [];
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
    const ownId = (auth.user.employee_id || '').trim();
    if (!canManageTeam && (!ownId || String(body.employee_id).trim() !== ownId)) {
      return res.status(403).json({ success: false, error: 'Vous ne pouvez enregistrer que vos propres déplacements.' });
    }
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && db.siteVisits.some((v) => v.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Une visite avec cet identifiant existe déjà.' });
    }
    const visit = {
      ...(body as any),
      id: requestedId || generateNextId('VIS'),
      employee_id: canManageTeam ? String(body.employee_id).trim() : ownId,
    };
    db.siteVisits.unshift(visit);
    const saved = await persistOrRespondError(res, () => {
      db.siteVisits = db.siteVisits.filter((v) => v.id !== visit.id);
    });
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
    const ownId = (auth.user.employee_id || '').trim();
    const prev = db.siteVisits[idx];
    if (!canManageTeam && (!ownId || prev.employee_id !== ownId)) {
      return res.status(403).json({ success: false, error: 'Accès refusé à cette visite terrain.' });
    }
    db.siteVisits[idx] = {
      ...prev,
      ...(body as any),
      id: prev.id,
      employee_id: canManageTeam ? (body.employee_id || prev.employee_id) : prev.employee_id,
    };
    const saved = await persistOrRespondError(res, () => {
      db.siteVisits[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.siteVisits[idx] });
  });

  // Attendance
  app.get('/api/attendance', requireAuth, (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const canSeeAll =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'view_reports_exports', db.roles);
    const ownId = (auth.user.employee_id || '').trim();
    const rows = canSeeAll
      ? db.attendanceRecords
      : ownId
        ? db.attendanceRecords.filter((a) => a.employee_id === ownId)
        : [];
    const page = applyOptionalPagination(rows, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });
  app.post('/api/attendance', enforcePermission('manage_team_reports'), async (req, res) => {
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
    };
    const existingIdx = db.attendanceRecords.findIndex(
      (r) => r.employee_id === body.employee_id && r.date === body.date
    );
    if (existingIdx >= 0) {
      const prev = db.attendanceRecords[existingIdx];
      db.attendanceRecords[existingIdx] = {
        ...prev,
        ...normalizedRecord,
        id: prev.id,
      };
      const saved = await persistOrRespondError(res, () => {
        db.attendanceRecords[existingIdx] = prev;
      });
      if (!saved) return;
      return res.json({ success: true, data: db.attendanceRecords[existingIdx] });
    }
    const record = { ...normalizedRecord, id: body.id || generateNextId('ATT') };
    db.attendanceRecords.unshift(record);
    const saved = await persistOrRespondError(res, () => {
      db.attendanceRecords = db.attendanceRecords.filter((r) => r.id !== record.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: record });
  });
  app.put('/api/attendance/:id', enforcePermission('manage_team_reports'), async (req, res) => {
    const idx = db.attendanceRecords.findIndex((r) => r.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Pointage introuvable.' });
    const body = stripDangerousKeys((req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>);
    const validCheck = validateAttendanceFields(body);
    if (!validCheck.valid) return res.status(400).json({ success: false, error: validCheck.error });
    const prev = db.attendanceRecords[idx];
    db.attendanceRecords[idx] = { ...prev, ...(body as any), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.attendanceRecords[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.attendanceRecords[idx] });
  });

  // Settings (full config restricted to manage_settings; non-sensitive display subset on /public)
  app.get('/api/settings/public', requireAuth, (_req, res) => {
    res.json({ success: true, data: filterPublicSettings(db.settings) });
  });
  app.get('/api/settings', enforcePermission('manage_settings'), (_req, res) => {
    res.json({ success: true, data: db.settings });
  });
  app.put('/api/settings', enforcePermission('manage_settings'), async (req, res) => {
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
    db.settings = { ...prevSettings, ...sanitizedSettings };
    const saved = await persistOrRespondError(res, () => {
      db.settings = prevSettings;
    });
    if (!saved) return;
    res.json({ success: true, data: db.settings });
  });

  // Audit logs (read-only to clients except constrained, rate-limited, retention-capped append endpoint)
  app.get('/api/audit-logs', enforcePermission('view_audit_log', 'manage_settings', 'manage_users'), (req, res) => {
    const page = applyOptionalPagination(db.auditLogs, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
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
      revokeUserSessions(userId);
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
      revokeUserSessions(userId);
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
    revokeUserSessions(userId);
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
    const { contractId, motif } = req.body || {};
    if (typeof contractId !== 'string' || !contractId.trim() || contractId.trim().length > 80) {
      return res.status(400).json({ success: false, error: 'Identifiant du contrat invalide.' });
    }
    if (motif !== undefined && (typeof motif !== 'string' || motif.length > 500)) {
      return res.status(400).json({ success: false, error: 'Motif invalide (max 500 car.).' });
    }
    const cleanId = contractId.trim();
    const targetIdx = db.contracts.findIndex((c) => c.id === cleanId || c.numero_contrat === cleanId);
    if (targetIdx >= 0) {
      const prev = db.contracts[targetIdx];
      db.contracts[targetIdx] = { ...prev, statut: 'résilié' };
      const saved = await persistOrRespondError(res, () => {
        db.contracts[targetIdx] = prev;
      });
      if (!saved) return;
    }

    res.json({
      success: true,
      message: `Contrat de maintenance ${cleanId} annulé/résilié avec succès (Workflow Annuler le pack validé).`,
      motif: typeof motif === 'string' && motif.trim() ? motif.trim() : 'Annulation autorisée par rôle habilité',
    });
  });

  app.post('/api/actions/cancel-extras', enforcePermission('cancel_extras'), workflowActionLimiter, async (req, res) => {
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
    if (targetIdx >= 0 && Array.isArray(db.invoices[targetIdx].items) && typeof extraId === 'string' && extraId.trim()) {
      const prev = db.invoices[targetIdx];
      db.invoices[targetIdx] = {
        ...prev,
        items: prev.items!.filter((item) => item.id !== extraId.trim()),
      };
      const saved = await persistOrRespondError(res, () => {
        db.invoices[targetIdx] = prev;
      });
      if (!saved) return;
    }

    res.json({
      success: true,
      message: `Extra ${typeof extraId === 'string' && extraId.trim() ? extraId.trim() : 'sélectionné'} de la facture ${cleanInvId} annulé avec succès (Workflow Extras cancellation validé).`,
      motif:
        typeof motif === 'string' && motif.trim()
          ? motif.trim()
          : "Suppression d'extra autorisée par caissier ou administrateur",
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
}

// Only start when executed directly
if (process.argv[1] && process.argv[1].endsWith('server.ts')) {
  startServer().catch((err) => {
    console.error(`[DEVNAPP Server] Failed to start server: ${sanitizeServerErrorName(err)}`);
    process.exit(1);
  });
}

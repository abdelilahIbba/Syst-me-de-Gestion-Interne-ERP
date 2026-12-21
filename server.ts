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
import { Role, User, PermissionKey, Client } from './src/types/index.ts';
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
  createRateLimiter,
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
  const { passwordHash: _passwordHash, ...safeUser } = user;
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
  if (!token) {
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
      const decoded = await adminAuth.verifyIdToken(token);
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
  const allowedOrigins = new Set(getAllowedOrigins());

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

  // Increased limit to support compressed base64 receipt images and full ERP sync snapshots
  app.use(express.json({ limit: '10mb' }));

  // Basic security headers for API responses (avoid X-Frame-Options because app runs in preview iframe)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const apiGeneralLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 300,
  });
  const loginIpLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: 'Trop de tentatives de connexion. Réessayez dans quelques minutes.',
  });
  const loginEmailLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyGenerator: (req) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      return `${req.ip || 'unknown'}:${email}`;
    },
    message: 'Trop de tentatives de connexion pour ce compte. Réessayez dans quelques minutes.',
  });
  const firebaseLoginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: 'Trop de tentatives de connexion Google. Réessayez dans quelques minutes.',
  });
  const setupLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: 'Trop de tentatives de configuration initiale. Réessayez plus tard.',
  });
  const sheetsSyncLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyGenerator: (req) => (req as AuthenticatedRequest).auth?.user.id || req.ip || 'unknown',
    message: 'Trop de synchronisations demandées. Veuillez patienter.',
  });

  app.use('/api', (req, res, next) => {
    if (req.path === '/health') return next();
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

  // Health check endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      time: new Date().toISOString(),
      storage: usePostgres ? 'postgresql-cloudsql' : 'file-json',
      updatedAt: db.updatedAt,
    });
  });

  // --- FIRST-RUN ADMIN BOOTSTRAP ---
  const isRuntimeSetupAllowed = (): boolean => {
    if (process.env.NODE_ENV !== 'production') return true;
    return process.env.ALLOW_RUNTIME_ADMIN_SETUP === 'true' || Boolean((process.env.SETUP_TOKEN || '').trim());
  };

  app.get('/api/auth/bootstrap-status', (_req, res) => {
    res.json({
      success: true,
      needsSetup: isSetupNeeded() && isRuntimeSetupAllowed(),
      envConfigured: Boolean(getEnvAdminPassword()),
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
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `Le mot de passe administrateur doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`,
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
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      if (
        !decoded.email ||
        decoded.email_verified !== true ||
        !passesOptionalGoogleDomainRestriction(decoded.email)
      ) {
        return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
      }

      const user = usePostgres
        ? await linkExistingFirebaseUser(decoded.uid, decoded.email)
        : db.users.find((u) => u.email.toLowerCase() === decoded.email!.toLowerCase()) || null;

      if (!user || !user.active) {
        return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
      }

      const existingIdx = db.users.findIndex((u) => u.id === user.id);
      const prevUser = existingIdx >= 0 ? { ...db.users[existingIdx] } : null;
      const updatedUser: StoredUser = {
        ...user,
        last_login: new Date().toISOString().replace('T', ' ').slice(0, 16),
      };
      if (existingIdx >= 0) db.users[existingIdx] = updatedUser;
      else db.users.push(updatedUser);

      const saved = await persistOrRespondError(res, () => {
        if (existingIdx >= 0 && prevUser) db.users[existingIdx] = prevUser;
        else db.users = db.users.filter((u) => u.id !== updatedUser.id);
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
  app.get('/api/erp/bootstrap', requireAuth, (req, res) => {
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
          const incomingSettings = value as Record<string, unknown>;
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
          }
          staged.dailyReports = mergeCollectionRowsById(db.dailyReports, value);
        } else {
          return res.status(403).json({
            success: false,
            error: 'Aucun profil employé associé pour modifier des rapports journaliers.',
          });
        }
      } else if (key === 'siteVisits' && Array.isArray(value)) {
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
      if (fullAccess) {
        return res.json({ success: true, data: db.clients });
      }
      const minimal = db.clients.map((c) => ({
        ...c,
        ice: '',
        if: '',
        rc: '',
        email: '',
        telephone: '',
        adresse: '',
        notes: '',
      }));
      res.json({ success: true, data: minimal });
    }
  );

  app.post('/api/clients', enforcePermission('manage_clients'), async (req, res) => {
    const body = req.body || {};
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

    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : generateNextId('CLI', db.clients.map((c) => c.id));
    const nextCode =
      typeof body.code_client === 'string' && body.code_client.trim()
        ? body.code_client.trim()
        : `CLI-${String(db.clients.length + 1).padStart(3, '0')}`;

    const newClient: Client = {
      id,
      code_client: nextCode,
      raison_sociale: raisonSociale,
      type: body.type || 'entreprise',
      ice,
      if: typeof body.if === 'string' ? body.if.trim() : '',
      rc: typeof body.rc === 'string' ? body.rc.trim() : '',
      contact_nom: typeof body.contact_nom === 'string' ? body.contact_nom.trim() : '',
      contact_fonction: typeof body.contact_fonction === 'string' ? body.contact_fonction.trim() : '',
      telephone: typeof body.telephone === 'string' ? body.telephone.trim() : '',
      email: typeof body.email === 'string' ? body.email.trim() : '',
      adresse: typeof body.adresse === 'string' ? body.adresse.trim() : '',
      ville: typeof body.ville === 'string' && body.ville.trim() ? body.ville.trim() : 'Casablanca',
      statut: body.statut || 'actif',
      commercial_id: typeof body.commercial_id === 'string' ? body.commercial_id.trim() : '',
      date_creation: typeof body.date_creation === 'string' ? body.date_creation.trim() : new Date().toISOString().split('T')[0],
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
    const body = req.body || {};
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
    const body = req.body || {};
    if (!body.client_id || !body.nom_systeme) {
      return res.status(400).json({ success: false, error: 'client_id et nom_systeme sont obligatoires.' });
    }
    const project = { ...body, id: body.id || generateNextId('PRJ', db.projects.map((p) => p.id)) };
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
    const prev = db.projects[idx];
    db.projects[idx] = { ...prev, ...(req.body || {}), id: prev.id };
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
    const body = req.body || {};
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const contract = { ...body, id: body.id || generateNextId('CTR', db.contracts.map((c) => c.id)) };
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
    const prev = db.contracts[idx];
    db.contracts[idx] = { ...prev, ...(req.body || {}), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.contracts[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.contracts[idx] });
  });

  // Invoices
  app.get('/api/invoices', enforcePermission('manage_invoices', 'manage_reminders', 'cancel_extras', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.invoices });
  });
  app.post('/api/invoices', enforcePermission('manage_invoices'), async (req, res) => {
    const body = req.body || {};
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const invoice = { ...body, id: body.id || generateNextId('INV', db.invoices.map((i) => i.id)) };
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
    const prev = db.invoices[idx];
    db.invoices[idx] = { ...prev, ...(req.body || {}), id: prev.id };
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
  app.post('/api/employees', enforcePermission('manage_employees'), async (req, res) => {
    const body = req.body || {};
    if (!body.nom || !body.prenom) {
      return res.status(400).json({ success: false, error: 'Nom et prénom sont obligatoires.' });
    }
    const employee = { ...body, id: body.id || generateNextId('EMP', db.employees.map((e) => e.id)) };
    db.employees.push(employee);
    const saved = await persistOrRespondError(res, () => {
      db.employees = db.employees.filter((e) => e.id !== employee.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: employee });
  });
  app.put('/api/employees/:id', enforcePermission('manage_employees'), async (req, res) => {
    const idx = db.employees.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Employé introuvable.' });
    const prev = db.employees[idx];
    db.employees[idx] = { ...prev, ...(req.body || {}), id: prev.id };
    const saved = await persistOrRespondError(res, () => {
      db.employees[idx] = prev;
    });
    if (!saved) return;
    res.json({ success: true, data: db.employees[idx] });
  });

  // Payrolls
  app.get('/api/payrolls', enforcePermission('manage_payroll', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.payrolls });
  });
  app.post('/api/payrolls', enforcePermission('manage_payroll'), async (req, res) => {
    const body = req.body || {};
    if (!body.employee_id || !body.mois) {
      return res.status(400).json({ success: false, error: 'employee_id et mois sont obligatoires.' });
    }
    const payroll = { ...body, id: body.id || generateNextId('PAY', db.payrolls.map((p) => p.id)) };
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
    const prev = db.payrolls[idx];
    db.payrolls[idx] = { ...prev, ...(req.body || {}), id: prev.id };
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
    const body = req.body || {};
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const quote = { ...body, id: body.id || generateNextId('QUO') };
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
    const prev = db.quotes[idx];
    db.quotes[idx] = { ...prev, ...(req.body || {}), id: prev.id };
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
    const body = req.body || {};
    if (!body.invoice_id || !body.client_id) {
      return res.status(400).json({ success: false, error: 'invoice_id et client_id sont obligatoires.' });
    }
    const payment = { ...body, id: body.id || generateNextId('PAYM') };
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
    const prev = db.payments[idx];
    db.payments[idx] = { ...prev, ...(req.body || {}), id: prev.id };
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
    const body = req.body || {};
    if (!body.libelle) {
      return res.status(400).json({ success: false, error: 'Le libellé est obligatoire.' });
    }
    const expense = { ...body, id: body.id || generateNextId('EXP') };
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
    const prev = db.expenses[idx];
    db.expenses[idx] = { ...prev, ...(req.body || {}), id: prev.id };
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
    if (canSeeAll) {
      return res.json({ success: true, data: db.dailyReports });
    }
    const ownId = (auth.user.employee_id || '').trim();
    res.json({ success: true, data: ownId ? db.dailyReports.filter((r) => r.employee_id === ownId) : [] });
  });
  app.post('/api/daily-reports', enforcePermission('fill_daily_report'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = req.body || {};
    if (!body.employee_id || !body.date) {
      return res.status(400).json({ success: false, error: 'employee_id et date sont obligatoires.' });
    }
    const canManageTeam = hasPermission(auth.user.role, 'manage_team_reports', db.roles);
    if (!canManageTeam && body.employee_id !== auth.user.employee_id) {
      return res.status(403).json({ success: false, error: 'Vous ne pouvez saisir que votre propre rapport journalier.' });
    }
    const report = { ...body, id: body.id || generateNextId('REP') };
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
    if (!canManageTeam && db.dailyReports[idx].employee_id !== auth.user.employee_id) {
      return res.status(403).json({ success: false, error: 'Accès refusé à ce rapport journalier.' });
    }
    const prev = db.dailyReports[idx];
    db.dailyReports[idx] = {
      ...prev,
      ...(req.body || {}),
      id: prev.id,
      employee_id: canManageTeam ? (req.body?.employee_id || prev.employee_id) : prev.employee_id,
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
    if (canSeeAll) {
      return res.json({ success: true, data: db.siteVisits });
    }
    const ownId = (auth.user.employee_id || '').trim();
    res.json({ success: true, data: ownId ? db.siteVisits.filter((v) => v.employee_id === ownId) : [] });
  });
  app.post('/api/site-visits', enforcePermission('manage_site_visits'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = req.body || {};
    if (!body.employee_id || !body.client_id || !body.date) {
      return res.status(400).json({ success: false, error: 'employee_id, client_id et date sont obligatoires.' });
    }
    const canManageTeam =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'manage_projects', db.roles);
    if (!canManageTeam && body.employee_id !== auth.user.employee_id) {
      return res.status(403).json({ success: false, error: 'Vous ne pouvez enregistrer que vos propres déplacements.' });
    }
    const visit = { ...body, id: body.id || generateNextId('VIS') };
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
    const canManageTeam =
      hasPermission(auth.user.role, 'manage_team_reports', db.roles) ||
      hasPermission(auth.user.role, 'manage_projects', db.roles);
    if (!canManageTeam && db.siteVisits[idx].employee_id !== auth.user.employee_id) {
      return res.status(403).json({ success: false, error: 'Accès refusé à cette visite terrain.' });
    }
    const prev = db.siteVisits[idx];
    db.siteVisits[idx] = {
      ...prev,
      ...(req.body || {}),
      id: prev.id,
      employee_id: canManageTeam ? (req.body?.employee_id || prev.employee_id) : prev.employee_id,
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
    if (canSeeAll) {
      return res.json({ success: true, data: db.attendanceRecords });
    }
    const ownId = (auth.user.employee_id || '').trim();
    res.json({ success: true, data: ownId ? db.attendanceRecords.filter((a) => a.employee_id === ownId) : [] });
  });
  app.post('/api/attendance', enforcePermission('manage_team_reports'), async (req, res) => {
    const body = req.body || {};
    const statusValue = body.status || body.statut;
    if (!body.employee_id || !body.date || !statusValue) {
      return res.status(400).json({ success: false, error: 'employee_id, date et status sont obligatoires.' });
    }
    const normalizedRecord = {
      ...body,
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
    const prev = db.attendanceRecords[idx];
    db.attendanceRecords[idx] = { ...prev, ...(req.body || {}), id: prev.id };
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
    if (typeof req.body.sheets_webhook_url === 'string' && req.body.sheets_webhook_url.trim() !== '') {
      const check = await validateSheetsWebhookUrlStrict(req.body.sheets_webhook_url.trim());
      if (!check.valid) {
        return res.status(400).json({ success: false, error: `URL webhook refusée : ${check.reason}` });
      }
    }
    const prevSettings = db.settings;
    db.settings = { ...prevSettings, ...req.body };
    const saved = await persistOrRespondError(res, () => {
      db.settings = prevSettings;
    });
    if (!saved) return;
    res.json({ success: true, data: db.settings });
  });

  // Audit logs (read-only to clients except constrained append endpoint)
  app.get('/api/audit-logs', enforcePermission('view_audit_log', 'manage_settings', 'manage_users'), (_req, res) => {
    res.json({ success: true, data: db.auditLogs });
  });
  app.post('/api/audit-logs', requireAuth, async (req, res) => {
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
    db.auditLogs.unshift(entry);
    const saved = await persistOrRespondError(res, () => {
      db.auditLogs = db.auditLogs.filter((l) => l.id !== entry.id);
    });
    if (!saved) return;
    res.status(201).json({ success: true, data: entry });
  });

  // --- REAL EXTERNAL INTEGRATIONS PROXY ---
  app.post('/api/integrations/sheets-sync', enforcePermission('manage_settings'), sheetsSyncLimiter, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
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
        signal: AbortSignal.timeout(10000),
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
    }
  });

  // --- USERS CRUD ---
  app.get('/api/users', enforcePermission('manage_users', 'manage_roles'), (_req, res) => {
    res.json({ success: true, data: db.users.map(sanitizeUser) });
  });

  app.post('/api/users', enforcePermission('manage_users'), async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const { name, email, role, employee_id, password, active } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({ success: false, error: 'Nom et adresse email valide sont obligatoires.' });
    }
    if (typeof role !== 'string' || !role.trim()) {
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
      if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          error: `Le mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`,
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

  app.put('/api/users/:id', enforcePermission('manage_users'), async (req, res) => {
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
      if (!EMAIL_REGEX.test(normalizedEmail)) {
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
      if (body.password.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          error: `Le mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`,
        });
      }
      updated.passwordHash = hashPassword(body.password);
      updated.failed_attempts = 0;
      updated.locked_until = null;
      if (userId !== auth.user.id) {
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

  app.post('/api/users/:id/reset-password', enforcePermission('manage_users'), async (req, res) => {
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
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `Le nouveau mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`,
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
    if (typeof name !== 'string' || !name.trim() || typeof key !== 'string' || !key.trim()) {
      return res.status(400).json({ success: false, error: 'Nom et identifiant de rôle (clé) sont obligatoires.' });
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
      updatedRole.name = name.trim();
    }
    if (typeof description === 'string') {
      updatedRole.description = description.trim();
    }
    if (typeof badgeColor === 'string' && badgeColor.trim()) {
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
  app.post('/api/actions/cancel-pack', enforcePermission('cancel_pack'), async (req, res) => {
    const { contractId, motif } = req.body || {};
    if (typeof contractId !== 'string' || !contractId.trim()) {
      return res.status(400).json({ success: false, error: 'Identifiant du contrat manquant.' });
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

  app.post('/api/actions/cancel-extras', enforcePermission('cancel_extras'), async (req, res) => {
    const { invoiceId, extraId, motif } = req.body || {};
    if (typeof invoiceId !== 'string' || !invoiceId.trim()) {
      return res.status(400).json({ success: false, error: 'Identifiant de facture manquant.' });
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
  const app = await createExpressApp();
  const PORT = Number(process.env.PORT) || 3000;

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use('/Syst-me-de-Gestion-Interne-ERP', express.static(distDir));
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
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

  app.listen(PORT, '0.0.0.0', () => {
    const backendMode = usePostgres ? 'postgresql-cloudsql' : `file-json:${currentStorePath}`;
    console.log(`[DEVNAPP ERP Server] listening on http://0.0.0.0:${PORT} (storage: ${backendMode})`);
  });
}

// Only start when executed directly
if (process.argv[1] && process.argv[1].endsWith('server.ts')) {
  startServer().catch((err) => {
    console.error(`[DEVNAPP Server] Failed to start server: ${sanitizeServerErrorName(err)}`);
    process.exit(1);
  });
}

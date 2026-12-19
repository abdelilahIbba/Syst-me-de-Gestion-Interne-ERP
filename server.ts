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
  linkOrCreateFirebaseUser,
  loadDatabaseFromPostgres,
  saveDatabaseToPostgres,
} from './server/postgresStore.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';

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

function persistDb() {
  if (usePostgres) {
    db.updatedAt = new Date().toISOString();
    const snapshot = JSON.parse(JSON.stringify(db)) as PersistedDatabase;
    pgWriteQueue = pgWriteQueue
      .then(() => saveDatabaseToPostgres(snapshot))
      .catch((err) => {
        console.error('[DEVNAPP Server] Failed to persist state to PostgreSQL:', err);
      });
    return;
  }
  saveDatabaseToDisk(currentStorePath, db);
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
  if (options?.storePath) {
    usePostgres = false;
    pgInitialized = false;
    pgInitPromise = null;
    currentStorePath = resolveStorePath(options.storePath);
  }
  db = createSeedDatabase(getEnvAdminPasswordHash());
  activeSessions = new Map<string, SessionRecord>();
  persistDb();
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
      if (decoded.email) {
        let user = db.users.find((u) => u.email.toLowerCase() === decoded.email!.toLowerCase());
        if (!user && usePostgres) {
          user = await linkOrCreateFirebaseUser(decoded.uid, decoded.email, decoded.name);
          db.users.push(user);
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

  // Lazily load PostgreSQL state on first API request (never runs startup probe on module import)
  app.use('/api', async (req, res, next) => {
    if (req.path === '/health' || !usePostgres || pgInitialized) {
      return next();
    }
    try {
      await ensurePostgresLoaded();
      next();
    } catch (error) {
      console.error('[DEVNAPP Server] Database initialization failed:', error);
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
  app.get('/api/auth/bootstrap-status', (_req, res) => {
    const superAdmin = getPrimarySuperAdmin();
    res.json({
      success: true,
      needsSetup: isSetupNeeded(),
      envConfigured: Boolean(getEnvAdminPassword()),
      adminEmail: superAdmin?.email || 'superadmin@devnapp.ma',
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    if (!isSetupNeeded()) {
      return res.status(403).json({
        success: false,
        error: 'La configuration initiale est déjà verrouillée.',
      });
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

    superAdmin.passwordHash = hashPassword(password);
    superAdmin.failed_attempts = 0;
    superAdmin.locked_until = null;
    superAdmin.must_change_password = false;
    superAdmin.last_login = new Date().toISOString().replace('T', ' ').slice(0, 16);
    db.adminBootstrapped = true;
    persistDb();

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
  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ success: false, error: 'Email et mot de passe obligatoires.' });
    }

    const user = db.users.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
    if (!user) {
      return res.status(401).json({ success: false, error: 'Identifiants invalides.' });
    }

    if (!user.active) {
      return res.status(403).json({
        success: false,
        error: 'Compte utilisateur suspendu. Contactez un administrateur.',
      });
    }

    if (user.failed_attempts >= 5 || Boolean(user.locked_until)) {
      return res.status(403).json({
        success: false,
        error: 'Compte verrouillé après 5 tentatives échouées (AUTH-2).',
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
      user.failed_attempts += 1;
      persistDb();
      return res.status(401).json({
        success: false,
        error: user.passwordHash
          ? 'Identifiants invalides.'
          : 'Mot de passe non initialisé pour ce compte. Demandez à un administrateur de définir un mot de passe.',
      });
    }

    user.failed_attempts = 0;
    user.locked_until = null;
    user.last_login = new Date().toISOString().replace('T', ' ').slice(0, 16);
    persistDb();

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

  app.post('/api/auth/firebase', async (req, res) => {
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    if (!idToken) {
      return res.status(400).json({ success: false, error: 'Jeton Firebase manquant.' });
    }
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      if (!decoded.email) {
        return res.status(401).json({ success: false, error: 'Compte Google sans adresse email vérifiée.' });
      }
      let user = usePostgres
        ? await linkOrCreateFirebaseUser(decoded.uid, decoded.email, decoded.name)
        : db.users.find((u) => u.email.toLowerCase() === decoded.email!.toLowerCase());

      if (!user) {
        user = {
          id: generateNextId('USR'),
          name: decoded.name || decoded.email.split('@')[0],
          email: decoded.email.toLowerCase(),
          role: 'employe',
          role_id: 'ROLE-008',
          employee_id: '',
          active: true,
          failed_attempts: 0,
          locked_until: null,
          must_change_password: false,
          created_at: new Date().toISOString().split('T')[0],
        };
        db.users.push(user);
        persistDb();
      } else {
        const existingIdx = db.users.findIndex((u) => u.id === user!.id);
        if (existingIdx >= 0) db.users[existingIdx] = user;
        else db.users.push(user);
      }

      if (!user.active) {
        return res.status(403).json({
          success: false,
          error: 'Compte utilisateur suspendu. Contactez un administrateur.',
        });
      }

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
      console.error('[DEVNAPP Auth] Firebase ID token verification failed:', error);
      return res.status(401).json({ success: false, error: 'Authentification Google invalide.' });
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
  app.get('/api/erp/bootstrap', requireAuth, (_req, res) => {
    res.json({
      success: true,
      data: extractBusinessSnapshot(db),
      updatedAt: db.updatedAt,
    });
  });

  app.put('/api/erp/sync', requireAuth, (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const payload = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ success: false, error: 'Charge utile de synchronisation invalide.' });
    }

    const keys = Object.keys(payload) as Array<keyof ErpBusinessState>;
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

    const updatedKeys: string[] = [];
    for (const key of validKeys) {
      const value = payload[key];
      if (key === 'settings' || key === 'counters') {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          (db as any)[key] = { ...(db as any)[key], ...value };
          updatedKeys.push(key);
        }
      } else if (Array.isArray(value)) {
        (db as any)[key] = value;
        updatedKeys.push(key);
      }
    }

    if (updatedKeys.length > 0) {
      persistDb();
    }

    return res.json({
      success: true,
      updatedKeys,
      updatedAt: db.updatedAt,
    });
  });

  // --- BUSINESS REST ENDPOINTS ---
  // Clients
  app.get('/api/clients', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.clients });
  });

  app.post('/api/clients', enforcePermission('manage_clients'), (req, res) => {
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
    persistDb();
    res.status(201).json({ success: true, data: newClient });
  });

  app.put('/api/clients/:id', enforcePermission('manage_clients'), (req, res) => {
    const clientId = req.params.id;
    const target = db.clients.find((c) => c.id === clientId);
    if (!target) {
      return res.status(404).json({ success: false, error: 'Client introuvable.' });
    }
    const body = req.body || {};
    if (typeof body.raison_sociale === 'string') {
      const nextName = body.raison_sociale.trim();
      if (!nextName) {
        return res.status(400).json({ success: false, error: 'La raison sociale ne peut pas être vide.' });
      }
      if (db.clients.some((c) => c.id !== clientId && c.raison_sociale.toLowerCase() === nextName.toLowerCase())) {
        return res.status(400).json({ success: false, error: 'Un autre client porte déjà cette raison sociale.' });
      }
      target.raison_sociale = nextName;
    }
    if (typeof body.ice === 'string') {
      const nextIce = body.ice.trim();
      if (nextIce && db.clients.some((c) => c.id !== clientId && c.ice.trim() === nextIce)) {
        return res.status(400).json({ success: false, error: 'Un autre client utilise déjà cet ICE.' });
      }
      target.ice = nextIce;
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
        (target as any)[field] = body[field];
      }
    }
    persistDb();
    res.json({ success: true, data: target });
  });

  app.delete('/api/clients/:id', enforcePermission('manage_clients'), (req, res) => {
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
    db.clients.splice(idx, 1);
    persistDb();
    res.json({ success: true, message: 'Client supprimé.' });
  });

  // Projects
  app.get('/api/projects', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.projects });
  });
  app.post('/api/projects', enforcePermission('manage_projects'), (req, res) => {
    const body = req.body || {};
    if (!body.client_id || !body.nom_systeme) {
      return res.status(400).json({ success: false, error: 'client_id et nom_systeme sont obligatoires.' });
    }
    const project = { ...body, id: body.id || generateNextId('PRJ', db.projects.map((p) => p.id)) };
    db.projects.unshift(project);
    persistDb();
    res.status(201).json({ success: true, data: project });
  });
  app.put('/api/projects/:id', enforcePermission('manage_projects'), (req, res) => {
    const idx = db.projects.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Projet introuvable.' });
    db.projects[idx] = { ...db.projects[idx], ...(req.body || {}), id: db.projects[idx].id };
    persistDb();
    res.json({ success: true, data: db.projects[idx] });
  });

  // Contracts
  app.get('/api/contracts', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.contracts });
  });
  app.post('/api/contracts', enforcePermission('manage_contracts'), (req, res) => {
    const body = req.body || {};
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const contract = { ...body, id: body.id || generateNextId('CTR', db.contracts.map((c) => c.id)) };
    db.contracts.unshift(contract);
    persistDb();
    res.status(201).json({ success: true, data: contract });
  });
  app.put('/api/contracts/:id', enforcePermission('manage_contracts'), (req, res) => {
    const idx = db.contracts.findIndex((c) => c.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Contrat introuvable.' });
    db.contracts[idx] = { ...db.contracts[idx], ...(req.body || {}), id: db.contracts[idx].id };
    persistDb();
    res.json({ success: true, data: db.contracts[idx] });
  });

  // Invoices
  app.get('/api/invoices', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.invoices });
  });
  app.post('/api/invoices', enforcePermission('manage_invoices'), (req, res) => {
    const body = req.body || {};
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const invoice = { ...body, id: body.id || generateNextId('INV', db.invoices.map((i) => i.id)) };
    db.invoices.unshift(invoice);
    persistDb();
    res.status(201).json({ success: true, data: invoice });
  });
  app.put('/api/invoices/:id', enforcePermission('manage_invoices'), (req, res) => {
    const idx = db.invoices.findIndex((i) => i.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    db.invoices[idx] = { ...db.invoices[idx], ...(req.body || {}), id: db.invoices[idx].id };
    persistDb();
    res.json({ success: true, data: db.invoices[idx] });
  });

  // Employees
  app.get('/api/employees', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.employees });
  });
  app.post('/api/employees', enforcePermission('manage_employees'), (req, res) => {
    const body = req.body || {};
    if (!body.nom || !body.prenom) {
      return res.status(400).json({ success: false, error: 'Nom et prénom sont obligatoires.' });
    }
    const employee = { ...body, id: body.id || generateNextId('EMP', db.employees.map((e) => e.id)) };
    db.employees.push(employee);
    persistDb();
    res.status(201).json({ success: true, data: employee });
  });
  app.put('/api/employees/:id', enforcePermission('manage_employees'), (req, res) => {
    const idx = db.employees.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Employé introuvable.' });
    db.employees[idx] = { ...db.employees[idx], ...(req.body || {}), id: db.employees[idx].id };
    persistDb();
    res.json({ success: true, data: db.employees[idx] });
  });

  // Payrolls
  app.get('/api/payrolls', enforcePermission('manage_payroll', 'view_reports_exports'), (_req, res) => {
    res.json({ success: true, data: db.payrolls });
  });
  app.post('/api/payrolls', enforcePermission('manage_payroll'), (req, res) => {
    const body = req.body || {};
    if (!body.employee_id || !body.mois) {
      return res.status(400).json({ success: false, error: 'employee_id et mois sont obligatoires.' });
    }
    const payroll = { ...body, id: body.id || generateNextId('PAY', db.payrolls.map((p) => p.id)) };
    db.payrolls.unshift(payroll);
    persistDb();
    res.status(201).json({ success: true, data: payroll });
  });
  app.put('/api/payrolls/:id', enforcePermission('manage_payroll'), (req, res) => {
    const idx = db.payrolls.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Bulletin de paie introuvable.' });
    db.payrolls[idx] = { ...db.payrolls[idx], ...(req.body || {}), id: db.payrolls[idx].id };
    persistDb();
    res.json({ success: true, data: db.payrolls[idx] });
  });

  // Quotes (Devis)
  app.get('/api/quotes', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.quotes });
  });
  app.post('/api/quotes', enforcePermission('manage_quotes'), (req, res) => {
    const body = req.body || {};
    if (!body.client_id) {
      return res.status(400).json({ success: false, error: 'client_id est obligatoire.' });
    }
    const quote = { ...body, id: body.id || generateNextId('QUO') };
    db.quotes.unshift(quote);
    persistDb();
    res.status(201).json({ success: true, data: quote });
  });
  app.put('/api/quotes/:id', enforcePermission('manage_quotes'), (req, res) => {
    const idx = db.quotes.findIndex((q) => q.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Devis introuvable.' });
    db.quotes[idx] = { ...db.quotes[idx], ...(req.body || {}), id: db.quotes[idx].id };
    persistDb();
    res.json({ success: true, data: db.quotes[idx] });
  });

  // Payments (Paiements)
  app.get('/api/payments', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.payments });
  });
  app.post('/api/payments', enforcePermission('manage_invoices'), (req, res) => {
    const body = req.body || {};
    if (!body.invoice_id || !body.client_id) {
      return res.status(400).json({ success: false, error: 'invoice_id et client_id sont obligatoires.' });
    }
    const payment = { ...body, id: body.id || generateNextId('PAYM') };
    db.payments.unshift(payment);
    persistDb();
    res.status(201).json({ success: true, data: payment });
  });
  app.put('/api/payments/:id', enforcePermission('manage_invoices'), (req, res) => {
    const idx = db.payments.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Paiement introuvable.' });
    db.payments[idx] = { ...db.payments[idx], ...(req.body || {}), id: db.payments[idx].id };
    persistDb();
    res.json({ success: true, data: db.payments[idx] });
  });

  // Expenses (Charges)
  app.get('/api/expenses', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.expenses });
  });
  app.post('/api/expenses', enforcePermission('manage_expenses'), (req, res) => {
    const body = req.body || {};
    if (!body.libelle) {
      return res.status(400).json({ success: false, error: 'Le libellé est obligatoire.' });
    }
    const expense = { ...body, id: body.id || generateNextId('EXP') };
    db.expenses.unshift(expense);
    persistDb();
    res.status(201).json({ success: true, data: expense });
  });
  app.put('/api/expenses/:id', enforcePermission('manage_expenses'), (req, res) => {
    const idx = db.expenses.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Charge introuvable.' });
    db.expenses[idx] = { ...db.expenses[idx], ...(req.body || {}), id: db.expenses[idx].id };
    persistDb();
    res.json({ success: true, data: db.expenses[idx] });
  });

  // Daily Reports (Rapports journaliers)
  app.get('/api/daily-reports', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.dailyReports });
  });
  app.post('/api/daily-reports', enforcePermission('fill_daily_report'), (req, res) => {
    const body = req.body || {};
    if (!body.employee_id || !body.date) {
      return res.status(400).json({ success: false, error: 'employee_id et date sont obligatoires.' });
    }
    const report = { ...body, id: body.id || generateNextId('REP') };
    db.dailyReports.unshift(report);
    persistDb();
    res.status(201).json({ success: true, data: report });
  });
  app.put('/api/daily-reports/:id', enforcePermission('fill_daily_report', 'manage_team_reports'), (req, res) => {
    const idx = db.dailyReports.findIndex((r) => r.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Rapport introuvable.' });
    db.dailyReports[idx] = { ...db.dailyReports[idx], ...(req.body || {}), id: db.dailyReports[idx].id };
    persistDb();
    res.json({ success: true, data: db.dailyReports[idx] });
  });

  // Site Visits (Déplacements & visites terrain)
  app.get('/api/site-visits', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.siteVisits });
  });
  app.post('/api/site-visits', enforcePermission('manage_site_visits'), (req, res) => {
    const body = req.body || {};
    if (!body.employee_id || !body.client_id || !body.date) {
      return res.status(400).json({ success: false, error: 'employee_id, client_id et date sont obligatoires.' });
    }
    const visit = { ...body, id: body.id || generateNextId('VIS') };
    db.siteVisits.unshift(visit);
    persistDb();
    res.status(201).json({ success: true, data: visit });
  });
  app.put('/api/site-visits/:id', enforcePermission('manage_site_visits'), (req, res) => {
    const idx = db.siteVisits.findIndex((v) => v.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Visite introuvable.' });
    db.siteVisits[idx] = { ...db.siteVisits[idx], ...(req.body || {}), id: db.siteVisits[idx].id };
    persistDb();
    res.json({ success: true, data: db.siteVisits[idx] });
  });

  // Attendance
  app.get('/api/attendance', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.attendanceRecords });
  });
  app.post('/api/attendance', enforcePermission('manage_team_reports'), (req, res) => {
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
      db.attendanceRecords[existingIdx] = {
        ...db.attendanceRecords[existingIdx],
        ...normalizedRecord,
        id: db.attendanceRecords[existingIdx].id,
      };
      persistDb();
      return res.json({ success: true, data: db.attendanceRecords[existingIdx] });
    }
    const record = { ...normalizedRecord, id: body.id || generateNextId('ATT') };
    db.attendanceRecords.unshift(record);
    persistDb();
    res.status(201).json({ success: true, data: record });
  });
  app.put('/api/attendance/:id', enforcePermission('manage_team_reports'), (req, res) => {
    const idx = db.attendanceRecords.findIndex((r) => r.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Pointage introuvable.' });
    db.attendanceRecords[idx] = { ...db.attendanceRecords[idx], ...(req.body || {}), id: db.attendanceRecords[idx].id };
    persistDb();
    res.json({ success: true, data: db.attendanceRecords[idx] });
  });

  // Settings
  app.get('/api/settings', requireAuth, (_req, res) => {
    res.json({ success: true, data: db.settings });
  });
  app.put('/api/settings', enforcePermission('manage_settings'), (req, res) => {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ success: false, error: 'Paramètres invalides.' });
    }
    db.settings = { ...db.settings, ...req.body };
    persistDb();
    res.json({ success: true, data: db.settings });
  });

  // Audit logs
  app.get('/api/audit-logs', enforcePermission('view_audit_log', 'manage_settings', 'manage_users'), (_req, res) => {
    res.json({ success: true, data: db.auditLogs });
  });
  app.post('/api/audit-logs', requireAuth, (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const body = req.body || {};
    const entry = {
      id: body.id || generateNextId('LOG', db.auditLogs.map((l) => l.id)),
      horodatage: body.horodatage || new Date().toISOString().replace('T', ' ').slice(0, 19),
      user_id: auth.user.id,
      user_name: auth.user.name,
      action: body.action || 'modifier',
      table: String(body.table || 'System'),
      enregistrement_id: String(body.enregistrement_id || ''),
      ancien: body.ancien || null,
      nouveau: body.nouveau || null,
      ip: req.ip || 'server',
    };
    db.auditLogs.unshift(entry);
    persistDb();
    res.status(201).json({ success: true, data: entry });
  });

  // --- REAL EXTERNAL INTEGRATIONS PROXY ---
  app.post('/api/integrations/sheets-sync', requireAuth, async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const rawWebhookUrl =
      typeof req.body?.webhookUrl === 'string'
        ? req.body.webhookUrl.trim()
        : (db.settings.sheets_webhook_url || '').trim();

    // Always flush the current server database to disk first
    persistDb();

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

    const validation = validateExternalWebhookUrl(rawWebhookUrl);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        mode: 'error',
        error: `URL webhook refusée : ${validation.reason}`,
      });
    }

    try {
      const response = await fetch(validation.parsed!.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
    } catch (err) {
      return res.status(502).json({
        success: false,
        mode: 'error',
        syncedAt,
        counts,
        error: `Échec de connexion au webhook Google Sheets : ${(err as Error).message}`,
      });
    }
  });

  // --- USERS CRUD ---
  app.get('/api/users', enforcePermission('manage_users', 'manage_roles'), (_req, res) => {
    res.json({ success: true, data: db.users.map(sanitizeUser) });
  });

  app.post('/api/users', enforcePermission('manage_users'), (req, res) => {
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
    persistDb();
    res.status(201).json({ success: true, data: sanitizeUser(newUser) });
  });

  app.put('/api/users/:id', enforcePermission('manage_users'), (req, res) => {
    const userId = req.params.id;
    const auth = (req as AuthenticatedRequest).auth!;
    const userIndex = db.users.findIndex((u) => u.id === userId);
    if (userIndex === -1) {
      return res.status(404).json({ success: false, error: 'Utilisateur introuvable.' });
    }

    const target = db.users[userIndex];
    const body = req.body || {};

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
      target.email = normalizedEmail;
    }

    if (typeof body.role === 'string' && body.role.trim()) {
      const roleObj = findRole(body.role, db.roles);
      if (!roleObj) {
        return res.status(400).json({ success: false, error: 'Le rôle sélectionné est introuvable.' });
      }
      if (roleObj.key !== target.role) {
        const demoteCheck = canDemoteSuperAdmin(userId, roleObj.key, db.users.map(sanitizeUser), db.roles);
        if (!demoteCheck.allowed) {
          return res.status(400).json({ success: false, error: demoteCheck.reason });
        }
        target.role = roleObj.key;
        target.role_id = roleObj.id;
      }
    }

    if (typeof body.name === 'string' && body.name.trim()) {
      target.name = body.name.trim();
    }
    if (typeof body.employee_id === 'string') {
      target.employee_id = body.employee_id.trim();
    }
    if (typeof body.active === 'boolean') {
      target.active = body.active;
      if (!body.active) {
        revokeUserSessions(userId);
      }
    }
    if (typeof body.failed_attempts === 'number' && body.failed_attempts >= 0) {
      target.failed_attempts = Math.floor(body.failed_attempts);
    }
    if (body.locked_until === null || typeof body.locked_until === 'string') {
      target.locked_until = body.locked_until;
    }
    if (typeof body.must_change_password === 'boolean') {
      target.must_change_password = body.must_change_password;
    }
    if (typeof body.password === 'string' && body.password.length > 0) {
      if (body.password.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          error: `Le mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`,
        });
      }
      target.passwordHash = hashPassword(body.password);
      target.failed_attempts = 0;
      target.locked_until = null;
      if (userId !== auth.user.id) {
        revokeUserSessions(userId);
      }
    }

    persistDb();
    res.json({ success: true, data: sanitizeUser(target) });
  });

  app.post('/api/users/:id/reset-password', enforcePermission('manage_users'), (req, res) => {
    const userId = req.params.id;
    const auth = (req as AuthenticatedRequest).auth!;
    const target = db.users.find((u) => u.id === userId);
    if (!target) {
      return res.status(404).json({ success: false, error: 'Utilisateur introuvable.' });
    }

    const { password } = req.body || {};
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `Le nouveau mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`,
      });
    }

    target.passwordHash = hashPassword(password);
    target.must_change_password = true;
    target.failed_attempts = 0;
    target.locked_until = null;
    if (userId !== auth.user.id) {
      revokeUserSessions(userId);
    }

    persistDb();
    res.json({ success: true, data: sanitizeUser(target) });
  });

  app.delete('/api/users/:id', enforcePermission('manage_users'), (req, res) => {
    const userId = req.params.id;
    const auth = (req as AuthenticatedRequest).auth!;

    const check = canDeleteUser(userId, auth.user.id, db.users.map(sanitizeUser), db.roles);
    if (!check.allowed) {
      return res.status(400).json({ success: false, error: check.reason });
    }

    db.users = db.users.filter((u) => u.id !== userId);
    revokeUserSessions(userId);
    persistDb();
    res.json({ success: true, message: 'Utilisateur supprimé avec succès.' });
  });

  // --- ROLES CRUD ---
  app.get('/api/roles', requireAuth, (_req, res) => {
    res.json({ success: true, data: getDbRoles() });
  });

  app.post('/api/roles', enforcePermission('manage_roles'), (req, res) => {
    const { name, key, description, permissions, badgeColor } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || typeof key !== 'string' || !key.trim()) {
      return res.status(400).json({ success: false, error: 'Nom et identifiant de rôle (clé) sont obligatoires.' });
    }

    const normKey = normalizeRoleKey(key);
    if (!normKey || db.roles.some((r) => normalizeRoleKey(r.key) === normKey)) {
      return res.status(400).json({ success: false, error: 'Un rôle avec cet identifiant existe déjà.' });
    }

    const validPermissions =
      permissions === undefined ? (['view_dashboard'] as PermissionKey[]) : sanitizePermissions(permissions);
    if (!validPermissions) {
      return res.status(400).json({ success: false, error: 'Liste de permissions invalide.' });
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
    persistDb();
    res.status(201).json({ success: true, data: newRole });
  });

  app.put('/api/roles/:id', enforcePermission('manage_roles'), (req, res) => {
    const roleId = req.params.id;
    const roleIndex = db.roles.findIndex((r) => r.id === roleId);
    if (roleIndex === -1) {
      return res.status(404).json({ success: false, error: 'Rôle introuvable.' });
    }

    const target = db.roles[roleIndex];
    const { name, description, permissions, badgeColor } = req.body || {};

    if (permissions !== undefined) {
      if (normalizeRoleKey(target.key) === 'super_admin') {
        return res.status(400).json({ success: false, error: 'Les droits du rôle Super Admin sont verrouillés.' });
      }
      const validPermissions = sanitizePermissions(permissions);
      if (!validPermissions) {
        return res.status(400).json({ success: false, error: 'Liste de permissions invalide.' });
      }
      target.permissions = validPermissions;
    }

    if (typeof name === 'string' && name.trim()) {
      target.name = name.trim();
    }
    if (typeof description === 'string') {
      target.description = description.trim();
    }
    if (typeof badgeColor === 'string' && badgeColor.trim()) {
      target.badgeColor = badgeColor.trim();
    }

    persistDb();
    res.json({ success: true, data: target });
  });

  app.delete('/api/roles/:id', enforcePermission('manage_roles'), (req, res) => {
    const roleId = req.params.id;
    const check = canDeleteRole(roleId, db.users.map(sanitizeUser), db.roles);
    if (!check.allowed) {
      return res.status(400).json({ success: false, error: check.reason });
    }

    db.roles = db.roles.filter((r) => r.id !== roleId);
    persistDb();
    res.json({ success: true, message: 'Rôle supprimé avec succès.' });
  });

  app.put('/api/roles/:id/permissions', enforcePermission('manage_roles'), (req, res) => {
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

    db.roles[roleIndex].permissions = validPermissions;
    persistDb();
    res.json({ success: true, data: db.roles[roleIndex] });
  });

  // --- WORKFLOW ACTIONS (Persisted) ---
  app.post('/api/actions/cancel-pack', enforcePermission('cancel_pack'), (req, res) => {
    const { contractId, motif } = req.body || {};
    if (typeof contractId !== 'string' || !contractId.trim()) {
      return res.status(400).json({ success: false, error: 'Identifiant du contrat manquant.' });
    }
    const cleanId = contractId.trim();
    const target = db.contracts.find((c) => c.id === cleanId || c.numero_contrat === cleanId);
    if (target) {
      target.statut = 'résilié';
      persistDb();
    }

    res.json({
      success: true,
      message: `Contrat de maintenance ${cleanId} annulé/résilié avec succès (Workflow Annuler le pack validé).`,
      motif: typeof motif === 'string' && motif.trim() ? motif.trim() : 'Annulation autorisée par rôle habilité',
    });
  });

  app.post('/api/actions/cancel-extras', enforcePermission('cancel_extras'), (req, res) => {
    const { invoiceId, extraId, motif } = req.body || {};
    if (typeof invoiceId !== 'string' || !invoiceId.trim()) {
      return res.status(400).json({ success: false, error: 'Identifiant de facture manquant.' });
    }
    const cleanInvId = invoiceId.trim();
    const target = db.invoices.find((i) => i.id === cleanInvId || i.numero === cleanInvId);
    if (target && Array.isArray(target.items) && typeof extraId === 'string' && extraId.trim()) {
      target.items = target.items.filter((item) => item.id !== extraId.trim());
      persistDb();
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
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

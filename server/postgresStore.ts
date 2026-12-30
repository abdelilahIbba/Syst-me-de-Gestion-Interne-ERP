/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { eq, notInArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import {
  PersistedDatabase,
  PersistedSession,
  StoredUser,
  createSeedDatabase,
} from './store.ts';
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
} from '../src/types/index.ts';

function sanitizeDbError(context: string, error: unknown): Error {
  const errName = error instanceof Error ? error.name : 'DatabaseError';
  const rawCode = error instanceof Error ? (error as { code?: unknown }).code : undefined;
  const errCode = typeof rawCode === 'string' && rawCode ? ` (${rawCode})` : '';
  console.error(`[DEVNAPP PG] ${context}: ${errName}${errCode}`);
  return new Error('Database operation failed. Please try again later.');
}

function toRoleRow(r: Role) {
  return {
    id: r.id,
    key: r.key,
    name: r.name,
    description: r.description || '',
    isSystem: Boolean(r.isSystem),
    permissions: r.permissions as string[],
    badgeColor: r.badgeColor || null,
    createdAt: r.created_at || null,
    updatedAt: new Date(),
  };
}

function fromRoleRow(row: typeof schema.roles.$inferSelect): Role {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    isSystem: row.isSystem,
    permissions: (Array.isArray(row.permissions) ? row.permissions : []) as PermissionKey[],
    badgeColor: row.badgeColor || undefined,
    created_at: row.createdAt || undefined,
  };
}

function toUserRow(u: StoredUser & { firebase_uid?: string | null }) {
  return {
    id: u.id,
    firebaseUid: u.firebase_uid || null,
    employeeId: u.employee_id || '',
    email: u.email.toLowerCase(),
    name: u.name,
    passwordHash: u.passwordHash || null,
    role: u.role,
    roleId: u.role_id || null,
    active: Boolean(u.active),
    failedAttempts: Number(u.failed_attempts) || 0,
    lockedUntil: u.locked_until || null,
    mustChangePassword: Boolean(u.must_change_password),
    lastLogin: u.last_login || null,
    createdAt: u.created_at || null,
    updatedAt: new Date(),
  };
}

function fromUserRow(row: typeof schema.users.$inferSelect): StoredUser & { firebase_uid?: string } {
  return {
    id: row.id,
    firebase_uid: row.firebaseUid || undefined,
    employee_id: row.employeeId,
    email: row.email,
    name: row.name,
    passwordHash: row.passwordHash || undefined,
    role: row.role,
    role_id: row.roleId || undefined,
    active: row.active,
    failed_attempts: row.failedAttempts,
    locked_until: row.lockedUntil || null,
    must_change_password: row.mustChangePassword,
    last_login: row.lastLogin || undefined,
    created_at: row.createdAt || undefined,
  };
}

export async function loadDatabaseFromPostgres(adminPasswordHash?: string): Promise<PersistedDatabase> {
  try {
    const existingRoles = await db.select().from(schema.roles);
    if (existingRoles.length === 0) {
      const seed = createSeedDatabase(adminPasswordHash);
      await saveDatabaseToPostgres(seed);
      return seed;
    }

    const [
      roleRows,
      userRows,
      settingsRows,
      counterRows,
      metaRows,
      empRows,
      empHistRows,
      payrollRows,
      clientRows,
      projectRows,
      contractRows,
      invoiceRows,
      quoteRows,
      paymentRows,
      expCatRows,
      expRows,
      reportRows,
      attRows,
      visitRows,
      auditRows,
      accessReqRows,
      reminderRows,
      idemRows,
      sessionRows,
      planningRows,
    ] = await Promise.all([
      db.select().from(schema.roles),
      db.select().from(schema.users),
      db.select().from(schema.settings),
      db.select().from(schema.counters),
      db.select().from(schema.appStateMeta),
      db.select().from(schema.employees),
      db.select().from(schema.employeeHistory),
      db.select().from(schema.payrolls),
      db.select().from(schema.clients),
      db.select().from(schema.projects),
      db.select().from(schema.contracts),
      db.select().from(schema.invoices),
      db.select().from(schema.quotes),
      db.select().from(schema.payments),
      db.select().from(schema.expenseCategories),
      db.select().from(schema.expenses),
      db.select().from(schema.dailyReports),
      db.select().from(schema.attendanceRecords),
      db.select().from(schema.siteVisits),
      db.select().from(schema.auditLogs),
      db.select().from(schema.accessRequests),
      db.select().from(schema.paymentReminders),
      db.select().from(schema.idempotencyKeys),
      db.select().from(schema.sessions),
      db.select().from(schema.planningItems),
    ]);

    const seed = createSeedDatabase(adminPasswordHash);
    const bootstrappedMeta = metaRows.find((m) => m.key === 'admin_bootstrapped')?.value === 'true';
    const loadedUsers = userRows.length > 0 ? userRows.map(fromUserRow) : seed.users;

    if (adminPasswordHash) {
      const superAdmin = loadedUsers.find((u) => u.role === 'super_admin' && u.active);
      if (superAdmin && !superAdmin.passwordHash) {
        superAdmin.passwordHash = adminPasswordHash;
        await db
          .update(schema.users)
          .set({ passwordHash: adminPasswordHash, updatedAt: new Date() })
          .where(eq(schema.users.id, superAdmin.id));
      }
    }

    const counterRow = counterRows[0];
    return {
      version: 2,
      updatedAt: new Date().toISOString(),
      roles: roleRows.map(fromRoleRow),
      users: loadedUsers,
      adminBootstrapped: Boolean(bootstrappedMeta || adminPasswordHash),
      settings: settingsRows[0]?.data
        ? ({ ...seed.settings, ...(settingsRows[0].data as Partial<AppSettings>) } as AppSettings)
        : seed.settings,
      counters: counterRow
        ? {
            invoice: counterRow.invoice,
            quote: counterRow.quote,
            creditNote: counterRow.creditNote,
            contract: counterRow.contract,
          }
        : seed.counters,
      employees: empRows.map((r) => r.payload as unknown as Employee),
      employeeHistory: empHistRows.map((r) => r.payload as unknown as EmployeeHistory),
      payrolls: payrollRows.map((r) => r.payload as unknown as Payroll),
      clients: clientRows.map((r) => r.payload as unknown as Client),
      projects: projectRows.map((r) => r.payload as unknown as Project),
      contracts: contractRows.map((r) => r.payload as unknown as Contract),
      invoices: invoiceRows.map((r) => r.payload as unknown as Invoice),
      quotes: quoteRows.map((r) => r.payload as unknown as Quote),
      payments: paymentRows.map((r) => r.payload as unknown as Payment),
      expenseCategories: expCatRows.map((r) => r.payload as unknown as ExpenseCategory),
      expenses: expRows.map((r) => r.payload as unknown as Expense),
      dailyReports: reportRows.map((r) => r.payload as unknown as DailyReport),
      attendanceRecords: attRows.map((r) => r.payload as unknown as AttendanceRecord),
      siteVisits: await (async () => {
        const cleanedVisits: SiteVisit[] = [];
        for (const row of visitRows) {
          const visit = row.payload as unknown as SiteVisit;
          if (
            typeof visit.signature_client_url === 'string' &&
            visit.signature_client_url.trim().toLowerCase().startsWith('data:image/svg+xml')
          ) {
            const { signature_client_url: _removed, ...rest } = visit;
            const cleaned = rest as SiteVisit;
            cleanedVisits.push(cleaned);
            await db
              .update(schema.siteVisits)
              .set({ payload: cleaned as unknown as Record<string, unknown> })
              .where(eq(schema.siteVisits.id, row.id));
          } else {
            cleanedVisits.push(visit);
          }
        }
        return cleanedVisits;
      })(),
      auditLogs: auditRows
        .map((r) => r.payload as unknown as AuditLogEntry)
        .sort((a, b) => (b.horodatage || '').localeCompare(a.horodatage || '')),
      accessRequests: accessReqRows
        .map((r) => r.payload as unknown as AccessRequest)
        .sort((a, b) => (b.last_attempt_at || '').localeCompare(a.last_attempt_at || '')),
      paymentReminders: reminderRows
        .map((r) => r.payload as unknown as PaymentReminder)
        .sort((a, b) => (b.date_envoi || '').localeCompare(a.date_envoi || '')),
      planningItems: planningRows
        .map((r) => r.payload as unknown as PlanningItem)
        .sort((a, b) => `${a.date} ${a.heure_debut}`.localeCompare(`${b.date} ${b.heure_debut}`)),
      idempotencyKeys: idemRows.reduce<Record<string, { scope: string; response: Record<string, unknown>; createdAt: string }>>(
        (acc, r) => {
          acc[r.key] = {
            scope: r.scope,
            response: (r.responseJson || {}) as Record<string, unknown>,
            createdAt: r.createdAt ? r.createdAt.toISOString() : new Date().toISOString(),
          };
          return acc;
        },
        {}
      ),
      sessions: sessionRows
        .filter((s) => s.expiresAt.getTime() > Date.now())
        .map((s) => ({
          tokenHash: s.tokenHash,
          userId: s.userId,
          role: s.role,
          expiresAt: s.expiresAt.getTime(),
          createdAt: s.createdAt ? s.createdAt.toISOString() : new Date().toISOString(),
        })),
    };
  } catch (error) {
    throw sanitizeDbError('loadDatabaseFromPostgres', error);
  }
}

export async function saveDatabaseToPostgres(state: PersistedDatabase): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      // Meta
      await tx
        .insert(schema.appStateMeta)
        .values({ key: 'admin_bootstrapped', value: String(Boolean(state.adminBootstrapped)), updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.appStateMeta.key,
          set: { value: String(Boolean(state.adminBootstrapped)), updatedAt: new Date() },
        });

      // Settings & Counters
      await tx
        .insert(schema.settings)
        .values({ id: 1, data: state.settings as unknown as Record<string, unknown>, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.settings.id,
          set: { data: state.settings as unknown as Record<string, unknown>, updatedAt: new Date() },
        });

      await tx
        .insert(schema.counters)
        .values({
          id: 1,
          invoice: state.counters.invoice,
          quote: state.counters.quote,
          creditNote: state.counters.creditNote,
          contract: state.counters.contract,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.counters.id,
          set: {
            invoice: state.counters.invoice,
            quote: state.counters.quote,
            creditNote: state.counters.creditNote,
            contract: state.counters.contract,
            updatedAt: new Date(),
          },
        });

      // Roles
      const roleIds = state.roles.map((r) => r.id);
      if (roleIds.length > 0) {
        await tx.delete(schema.roles).where(notInArray(schema.roles.id, roleIds));
        for (const r of state.roles) {
          const row = toRoleRow(r);
          await tx
            .insert(schema.roles)
            .values(row)
            .onConflictDoUpdate({ target: schema.roles.id, set: row });
        }
      }

      // Users
      const userIds = state.users.map((u) => u.id);
      if (userIds.length > 0) {
        await tx.delete(schema.users).where(notInArray(schema.users.id, userIds));
        for (const u of state.users) {
          const row = toUserRow(u);
          await tx
            .insert(schema.users)
            .values(row)
            .onConflictDoUpdate({ target: schema.users.id, set: row });
        }
      }

      // Employees
      const syncTable = async <T extends { id: string }>(
        table: any,
        items: T[],
        mapper: (item: T) => Record<string, unknown>
      ) => {
        const ids = items.map((i) => i.id);
        if (ids.length === 0) {
          await tx.delete(table);
          return;
        }
        await tx.delete(table).where(notInArray(table.id, ids));
        for (const item of items) {
          const row = mapper(item);
          await tx.insert(table).values(row).onConflictDoUpdate({ target: table.id, set: row });
        }
      };

      await syncTable(schema.employees, state.employees, (e) => ({
        id: e.id,
        matricule: e.matricule,
        nom: e.nom,
        prenom: e.prenom,
        email: e.email || '',
        poste: e.poste || '',
        departement: e.departement || '',
        statut: e.statut || 'actif',
        salaireBrutBase: Number(e.salaire_brut_base) || 0,
        salaireNetBase: Number(e.salaire_net_base) || 0,
        payload: e as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.employeeHistory, state.employeeHistory, (h) => ({
        id: h.id,
        employeeId: h.employee_id,
        date: h.date_effet || '',
        payload: h as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.payrolls, state.payrolls, (p) => ({
        id: p.id,
        employeeId: p.employee_id,
        mois: p.mois,
        statut: p.statut || 'brouillon',
        netAPayer: Number(p.net_a_payer) || 0,
        payload: p as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.clients, state.clients, (c) => ({
        id: c.id,
        codeClient: c.code_client,
        raisonSociale: c.raison_sociale,
        ice: c.ice || '',
        ville: c.ville || '',
        statut: c.statut || 'actif',
        payload: c as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.projects, state.projects, (p) => ({
        id: p.id,
        clientId: p.client_id,
        nomSysteme: p.nom_systeme,
        statut: p.statut || 'en cours',
        prixVenteHt: Number(p.prix_vente_ht) || 0,
        payload: p as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.contracts, state.contracts, (c) => ({
        id: c.id,
        numeroContrat: c.numero_contrat,
        clientId: c.client_id,
        projectId: c.project_id || '',
        statut: c.statut || 'actif',
        montantHt: Number(c.montant_ht) || 0,
        payload: c as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.invoices, state.invoices, (i) => ({
        id: i.id,
        numero: i.numero,
        clientId: i.client_id,
        type: i.type || 'vente',
        dateEmission: i.date_emission || '',
        totalTtc: Number(i.total_ttc) || 0,
        resteAPayer: Number(i.reste_a_payer) || 0,
        statut: i.statut || 'brouillon',
        payload: i as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.quotes, state.quotes, (q) => ({
        id: q.id,
        numero: q.numero,
        clientId: q.client_id,
        dateEmission: q.date_emission || '',
        totalTtc: Number(q.total_ttc) || 0,
        statut: q.statut || 'brouillon',
        payload: q as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.payments, state.payments, (p) => ({
        id: p.id,
        invoiceId: p.invoice_id,
        clientId: p.client_id,
        datePaiement: p.date_paiement || '',
        montant: Number(p.montant) || 0,
        statut: p.statut || 'encaisse',
        payload: p as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.expenseCategories, state.expenseCategories, (cat) => ({
        id: cat.id,
        nom: cat.nom,
        type: cat.type || 'variable',
        payload: cat as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.expenses, state.expenses, (e) => ({
        id: e.id,
        date: e.date || '',
        categorieId: e.categorie_id || '',
        libelle: e.libelle || '',
        montantTtc: Number(e.montant_ttc) || 0,
        statut: e.statut || 'en attente',
        payload: e as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.dailyReports, state.dailyReports, (r) => ({
        id: r.id,
        employeeId: r.employee_id,
        date: r.date,
        statut: r.statut || 'brouillon',
        heuresTotal: Number(r.heures_total) || 0,
        payload: r as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.attendanceRecords, state.attendanceRecords, (a) => ({
        id: a.id,
        employeeId: a.employee_id,
        date: a.date,
        status: a.status,
        payload: a as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.siteVisits, state.siteVisits, (v) => ({
        id: v.id,
        employeeId: v.employee_id,
        clientId: v.client_id,
        date: v.date,
        payload: v as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.auditLogs, state.auditLogs, (l) => ({
        id: l.id,
        horodatage: l.horodatage,
        userId: l.user_id || '',
        action: l.action,
        tableName: l.table,
        enregistrementId: l.enregistrement_id || '',
        payload: l as unknown as Record<string, unknown>,
      }));

      await syncTable(schema.accessRequests, state.accessRequests || [], (r) => ({
        id: r.id,
        firebaseUid: r.firebase_uid,
        email: r.email.toLowerCase(),
        name: r.name,
        status: r.status || 'pending',
        assignedRole: r.assigned_role || null,
        employeeId: r.employee_id || null,
        notes: r.notes || '',
        attemptCount: Number(r.attempt_count) || 1,
        requestedAt: r.requested_at,
        lastAttemptAt: r.last_attempt_at,
        reviewedBy: r.reviewed_by || null,
        reviewedAt: r.reviewed_at || null,
        payload: r as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.paymentReminders, state.paymentReminders || [], (r) => ({
        id: r.id,
        invoiceId: r.invoice_id,
        clientId: r.client_id,
        dateEnvoi: r.date_envoi,
        type: r.type,
        statut: r.statut || 'envoyé',
        payload: r as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      await syncTable(schema.planningItems, state.planningItems || [], (p) => ({
        id: p.id,
        titre: p.titre,
        date: p.date,
        employeeId: p.employee_id,
        clientId: p.client_id || '',
        projectId: p.project_id || '',
        statut: p.statut || 'planifié',
        priorite: p.priorite || 'normale',
        payload: p as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      }));

      const idemEntries = Object.entries(state.idempotencyKeys || {});
      for (const [key, entry] of idemEntries) {
        await tx
          .insert(schema.idempotencyKeys)
          .values({
            key,
            scope: entry.scope,
            responseJson: entry.response || {},
            createdAt: entry.createdAt ? new Date(entry.createdAt) : new Date(),
          })
          .onConflictDoNothing({ target: schema.idempotencyKeys.key });
      }
    });
  } catch (error) {
    throw sanitizeDbError('saveDatabaseToPostgres', error);
  }
}

export async function linkExistingFirebaseUser(
  uid: string,
  email: string
): Promise<(StoredUser & { firebase_uid?: string }) | null> {
  const normalizedEmail = email.trim().toLowerCase();
  try {
    const byUid = await db.select().from(schema.users).where(eq(schema.users.firebaseUid, uid));
    if (byUid[0]) {
      if (!byUid[0].active) return null;
      const updated = await db
        .update(schema.users)
        .set({ lastLogin: new Date().toISOString().replace('T', ' ').slice(0, 16), updatedAt: new Date() })
        .where(eq(schema.users.id, byUid[0].id))
        .returning();
      return fromUserRow(updated[0]);
    }

    const byEmail = await db.select().from(schema.users).where(eq(schema.users.email, normalizedEmail));
    if (byEmail[0]) {
      if (!byEmail[0].active) return null;
      const updated = await db
        .update(schema.users)
        .set({
          firebaseUid: uid,
          lastLogin: new Date().toISOString().replace('T', ' ').slice(0, 16),
          updatedAt: new Date(),
        })
        .where(eq(schema.users.id, byEmail[0].id))
        .returning();
      return fromUserRow(updated[0]);
    }

    return null;
  } catch (error) {
    throw sanitizeDbError('linkExistingFirebaseUser', error);
  }
}

export async function saveSessionInDb(session: PersistedSession): Promise<void> {
  try {
    await db
      .insert(schema.sessions)
      .values({
        tokenHash: session.tokenHash,
        userId: session.userId,
        role: session.role,
        expiresAt: new Date(session.expiresAt),
        createdAt: session.createdAt ? new Date(session.createdAt) : new Date(),
      })
      .onConflictDoUpdate({
        target: schema.sessions.tokenHash,
        set: {
          userId: session.userId,
          role: session.role,
          expiresAt: new Date(session.expiresAt),
        },
      });
  } catch (error) {
    throw sanitizeDbError('saveSessionInDb', error);
  }
}

export async function getSessionByTokenHashFromDb(tokenHash: string): Promise<PersistedSession | null> {
  try {
    const rows = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      tokenHash: row.tokenHash,
      userId: row.userId,
      role: row.role,
      expiresAt: row.expiresAt.getTime(),
      createdAt: row.createdAt ? row.createdAt.toISOString() : new Date().toISOString(),
    };
  } catch (error) {
    throw sanitizeDbError('getSessionByTokenHashFromDb', error);
  }
}

export async function deleteSessionByTokenHashFromDb(tokenHash: string): Promise<void> {
  try {
    await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, tokenHash));
  } catch (error) {
    throw sanitizeDbError('deleteSessionByTokenHashFromDb', error);
  }
}

export async function deleteSessionsByUserIdFromDb(userId: string): Promise<void> {
  try {
    await db.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
  } catch (error) {
    throw sanitizeDbError('deleteSessionsByUserIdFromDb', error);
  }
}

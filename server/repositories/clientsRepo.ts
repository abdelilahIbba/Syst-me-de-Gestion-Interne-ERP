/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { and, desc, eq, ilike, ne, or } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import * as schema from '../../src/db/schema.ts';
import type { AuditLogEntry, Client } from '../../src/types/index.ts';

function toClientRow(client: Client) {
  return {
    id: client.id,
    codeClient: client.code_client,
    raisonSociale: client.raison_sociale,
    ice: client.ice || '',
    ville: client.ville || '',
    statut: client.statut || 'actif',
    payload: client as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  };
}

function fromClientRow(row: typeof schema.clients.$inferSelect): Client {
  return row.payload as unknown as Client;
}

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

export interface ClientListFilter {
  search?: string;
  statut?: string;
}

export async function listClientsFromDb(filter?: ClientListFilter): Promise<Client[]> {
  const conditions = [];
  const statut = filter?.statut?.trim();
  if (statut && statut !== 'all') {
    conditions.push(eq(schema.clients.statut, statut));
  }
  const search = filter?.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(
        ilike(schema.clients.raisonSociale, pattern),
        ilike(schema.clients.codeClient, pattern),
        ilike(schema.clients.ice, pattern),
        ilike(schema.clients.ville, pattern)
      )
    );
  }

  const query = db.select().from(schema.clients);
  const rows =
    conditions.length > 0
      ? await query.where(and(...conditions)).orderBy(desc(schema.clients.updatedAt))
      : await query.orderBy(desc(schema.clients.updatedAt));

  return rows.map(fromClientRow);
}

export async function getClientByIdFromDb(id: string): Promise<Client | null> {
  const rows = await db
    .select()
    .from(schema.clients)
    .where(eq(schema.clients.id, id))
    .limit(1);
  return rows[0] ? fromClientRow(rows[0]) : null;
}

export async function findDuplicateClientInDb(
  raisonSociale: string,
  meaningfulIce: string,
  excludeId?: string
): Promise<Client | null> {
  const nameCond = ilike(schema.clients.raisonSociale, raisonSociale.trim());
  const matchCond = meaningfulIce
    ? or(nameCond, eq(schema.clients.ice, meaningfulIce.trim()))
    : nameCond;
  const whereCond = excludeId ? and(ne(schema.clients.id, excludeId), matchCond) : matchCond;

  const rows = await db.select().from(schema.clients).where(whereCond).limit(1);
  return rows[0] ? fromClientRow(rows[0]) : null;
}

export async function createClientWithAuditInDb(
  client: Client,
  auditEntry: AuditLogEntry
): Promise<Client> {
  await db.transaction(async (tx) => {
    await tx.insert(schema.clients).values(toClientRow(client));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
  return client;
}

export async function createClientsBatchWithAuditInDb(
  clientsToInsert: Client[],
  auditEntry: AuditLogEntry
): Promise<Client[]> {
  if (clientsToInsert.length === 0) return [];
  await db.transaction(async (tx) => {
    await tx.insert(schema.clients).values(clientsToInsert.map(toClientRow));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
  return clientsToInsert;
}

export async function updateClientWithAuditInDb(
  client: Client,
  auditEntry: AuditLogEntry
): Promise<Client> {
  await db.transaction(async (tx) => {
    await tx
      .update(schema.clients)
      .set(toClientRow(client))
      .where(eq(schema.clients.id, client.id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
  return client;
}

export async function deleteClientWithAuditInDb(
  id: string,
  auditEntry: AuditLogEntry
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.clients).where(eq(schema.clients.id, id));
    await tx.insert(schema.auditLogs).values(toAuditRow(auditEntry));
  });
}

/**
 * Counts linked records directly in PostgreSQL before allowing client deletion.
 */
export async function countClientDependenciesInDb(clientId: string): Promise<{
  projects: number;
  contracts: number;
  invoices: number;
  quotes: number;
  payments: number;
  siteVisits: number;
}> {
  const [projRows, ctrRows, invRows, quoteRows, payRows, visitRows] = await Promise.all([
    db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.clientId, clientId)),
    db.select({ id: schema.contracts.id }).from(schema.contracts).where(eq(schema.contracts.clientId, clientId)),
    db.select({ id: schema.invoices.id }).from(schema.invoices).where(eq(schema.invoices.clientId, clientId)),
    db.select({ id: schema.quotes.id }).from(schema.quotes).where(eq(schema.quotes.clientId, clientId)),
    db.select({ id: schema.payments.id }).from(schema.payments).where(eq(schema.payments.clientId, clientId)),
    db.select({ id: schema.siteVisits.id }).from(schema.siteVisits).where(eq(schema.siteVisits.clientId, clientId)),
  ]);

  return {
    projects: projRows.length,
    contracts: ctrRows.length,
    invoices: invRows.length,
    quotes: quoteRows.length,
    payments: payRows.length,
    siteVisits: visitRows.length,
  };
}

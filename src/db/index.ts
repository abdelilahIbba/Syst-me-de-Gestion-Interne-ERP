/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isPostgresConfigured(): boolean {
  return Boolean(
    process.env['SQL_HOST'] &&
      process.env['SQL_USER'] &&
      process.env['SQL_PASSWORD'] &&
      process.env['SQL_DB_NAME']
  );
}

const TRANSIENT_IDLE_CODES = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', '57P01', '57P02', '57P03']);

function isTransientIdleDisconnect(err: Error & { code?: unknown }): boolean {
  if (typeof err.code === 'string' && TRANSIENT_IDLE_CODES.has(err.code)) {
    return true;
  }
  return err.message === 'Connection terminated unexpectedly';
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 15000,
      statement_timeout: 15000,
      query_timeout: 15000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });

    global._postgresPool.on('error', (err: Error & { code?: unknown }) => {
      const code = typeof err.code === 'string' ? ` (${err.code})` : '';
      if (isTransientIdleDisconnect(err)) {
        // pg.Pool discards dead idle clients and reconnects automatically on the next query.
        console.warn(`[DEVNAPP SQL Pool] Idle connection closed${code}; pool will reconnect on demand.`);
        return;
      }
      console.error(`[DEVNAPP SQL Pool] Unexpected idle client error: ${err.name}${code}`);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });

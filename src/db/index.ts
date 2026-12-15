import 'dotenv/config';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg, { Pool } from 'pg';
import { createMockDb } from './mockDb.ts';
import * as schema from './schema.ts';

// Ensure TIMESTAMP WITHOUT TIME ZONE (OID 1114) from PostgreSQL is parsed as UTC
// instead of local server timezone, matching Drizzle's UTC ISO serialization.
pg.types.setTypeParser(1114, (val: string) => {
  if (!val) return new Date(NaN);
  const normalized = val.includes('T') ? val : val.replace(' ', 'T');
  return new Date(normalized.endsWith('Z') || normalized.includes('+') ? normalized : `${normalized}Z`);
});

declare global {
  var _postgresPool: Pool | undefined;
}

const hasSqlConfig = Boolean(
  process.env['SQL_HOST']?.trim() &&
    process.env['SQL_USER']?.trim() &&
    process.env['SQL_DB_NAME']?.trim(),
);

export const createPool = () => {
  if (!hasSqlConfig) return null;
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      options: '-c timezone=UTC',
      max: 15,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

let dbInstance: NodePgDatabase<typeof schema>;

if (hasSqlConfig) {
  try {
    const pool = createPool()!;
    dbInstance = drizzle(pool, { schema });
  } catch (err) {
    console.warn('[AI Studio] Database initialization failed — using in-memory mock:', err);
    dbInstance = createMockDb() as unknown as NodePgDatabase<typeof schema>;
  }
} else {
  console.warn('[AI Studio] PostgreSQL env vars not configured — using in-memory mock database');
  dbInstance = createMockDb() as unknown as NodePgDatabase<typeof schema>;
}

export const db = dbInstance;


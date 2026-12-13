import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { requireConfig } from '../config';

export function connect(connectionString: string) {
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 15000, allowExitOnIdle: true });
  pool.on('error', () => console.error('Idle database connection lost'));
  return drizzle(pool);
}

export type Database = ReturnType<typeof connect>;

let client: Database | undefined;
export function database() {
  return client ??= connect(requireConfig().DATABASE_URL);
}

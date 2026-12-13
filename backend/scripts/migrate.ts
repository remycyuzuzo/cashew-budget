import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { readMigrationFiles } from 'drizzle-orm/migrator';

async function main() {
  const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Missing migration database URL');
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10000 });
  try {
    const config = { migrationsFolder: './drizzle' };
    if (!readMigrationFiles(config).length) throw new Error('No migrations found');
    await migrate(drizzle(pool), config);
    console.log('Migrations applied.');
  } finally {
    await pool.end();
  }
}
main().catch(error => {
  console.error('Migration failed', error.code ?? error.cause?.code ?? 'Check configuration or schema');
  process.exitCode = 1;
});

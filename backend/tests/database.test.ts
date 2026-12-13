import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import * as schema from '../src/db/schema';

const connectionString = process.env.TEST_DATABASE_URL;
test('Postgres migrations, ownership and exact ledger constraints',
  { skip: !connectionString && 'Provide TEST_DATABASE_URL for a disposable loopback database' },
  async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    assert.equal(url.search, '');
    const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
    await client.connect();
    try {
      const db = drizzle(client);
      const apply = () => migrate(db, { migrationsFolder: './drizzle' });
      const count = async () => (await client.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations')).rows[0].n;
      await apply();
      const original = await count();
      assert.ok(Number(original) > 0);
      await apply();
      assert.equal(await count(), original);
      await client.query('BEGIN');
      const a = randomUUID();
      const b = randomUUID();
      for (const id of [a, b]) {
        await db.insert(schema.user).values({ id, name: 'Fixture', email: id + '@example.invalid' });
        await db.insert(schema.wallets).values({ userId: id, id: '0', name: 'MoMo', currency: 'RWF' });
        await db.insert(schema.categories).values({ userId: id, id: 'expense', name: 'Test', income: false });
      }
      await db.insert(schema.wallets).values({ userId: b, id: 'foreign', name: 'Other', currency: 'RWF' });
      await db.insert(schema.wallets).values({ userId: a, id: 'usd', name: 'USD', currency: 'USD' });
      await db.insert(schema.categories).values({ userId: b, id: 'private', name: 'Private', income: false });
      const row = {
        userId: a, id: 'test', walletId: '0', categoryId: 'expense',
        title: 'Fictional', income: false, currency: 'RWF', amount: '-1000', fee: '0',
        occurredAt: new Date('2026-12-10T15:19:31Z'),
      };
      const [payment] = await db.insert(schema.transactions).values(row).returning();
      assert.equal(payment.amount, '-1000');
      assert.equal(payment.fee, '0');
      assert.equal(payment.occurredAt.toISOString(), row.occurredAt.toISOString());
      const [usd] = await db.insert(schema.transactions).values({
        ...row, id: 'exact', currency: 'USD', walletId: 'usd', amount: '-9007199254740993.01', fee: null,
      }).returning();
      assert.equal(usd.amount, '-9007199254740993.01');
      assert.equal(usd.fee, null);
      async function reject(patch: Partial<typeof row>, constraint: string) {
        await client.query('SAVEPOINT negative_case');
        try {
          await assert.rejects(async () => {
            await db.insert(schema.transactions).values({ ...row, id: 'invalid', ...patch });
          }, (error: unknown) => {
            const cause = error instanceof Error ? error.cause : undefined;
            return cause instanceof Error && 'constraint' in cause && cause.constraint === constraint;
          });
        } finally {
          await client.query('ROLLBACK TO SAVEPOINT negative_case');
        }
      }
      await reject({ walletId: 'foreign' }, 'own_wallet_currency');
      await reject({ categoryId: 'private' }, 'own_category_direction');
      await reject({ currency: 'USD' }, 'own_wallet_currency');
      await reject({ amount: '1000' }, 'direction_sign');
      await reject({ amount: '-0.001' }, 'amount_precision');
      await reject({ fee: '-1' }, 'fee_precision');
      await reject({ currency: 'USD', walletId: 'usd', amount: '-12.345' }, 'amount_precision');
      await client.query('ROLLBACK');
      assert.equal((await client.query('SELECT id FROM users WHERE id = ANY($1)', [[a, b]])).rowCount, 0);
    } finally {
      await client.end();
    }
  });

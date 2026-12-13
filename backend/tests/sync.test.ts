import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connect } from '../src/db/client';
import { user } from '../src/db/schema';
import { mutate } from '../src/ledger/ledger';
import { bootstrap, changesAfter } from '../src/ledger/sync';

const databaseUrl = process.env.TEST_DATABASE_URL;
test('bootstrap is atomic and concurrent changes converge page by page', {
  skip: !databaseUrl && 'Requires disposable PostgreSQL',
}, async () => {
  const target = new URL(databaseUrl!);
  assert.ok(['localhost', '127.0.0.1'].includes(target.hostname));
  assert.equal(target.pathname, '/cashew_test');
  assert.equal(target.search, '');
  const db = connect(databaseUrl!);
  const a = randomUUID(), b = randomUUID();
  const save = (title: string) => mutate(db, a, 'transaction', 'POST', undefined, {
    operation_id: randomUUID(), record: {
      wallet_id: '0', category_id: 'uncategorized', amount: '-1000', title,
      income: false, currency: 'RWF', occurred_at: '2026-12-10T15:19:31Z',
    },
  });
  try {
    await migrate(db, { migrationsFolder: './drizzle' });
    await db.insert(user).values([a, b].map(id => ({ id, name: 'Test', email: id + '@example.invalid' })));
    const [snapshot, same] = await Promise.all([bootstrap(db, a), bootstrap(db, a)]);
    assert.deepEqual(snapshot, same);
    assert.equal(snapshot.wallets.length, 1);
    assert.equal(snapshot.categories.length, 2);
    assert.equal(snapshot.cursor, '3');
    const [x, y] = await Promise.all([save('A'), save('B')]);
    const first = await changesAfter(db, a, snapshot.cursor, 1);
    assert.ok(first.has_more);
    assert.equal(first.cursor, '4');
    const z = await save('C');
    await mutate(db, a, 'transaction', 'DELETE', x.id, { operation_id: randomUUID(), expected_version: '1' });
    assert.deepEqual(await changesAfter(db, a, snapshot.cursor, 1), first);
    const next = await changesAfter(db, a, first.cursor, 2);
    assert.equal(next.has_more, true);
    assert.equal(next.cursor, '6');
    const final = await changesAfter(db, a, next.cursor, 2);
    assert.equal(final.has_more, false);
    assert.equal(final.cursor, '7');
    const all = [...first.changes, ...next.changes, ...final.changes];
    assert.deepEqual(new Set(all.slice(0, 3).map(c => c.id)), new Set([x.id, y.id, z.id]));
    assert.deepEqual(all[3], { entity: 'transaction', id: x.id, version: '2', op: 'delete' });
    const rebuilt = await bootstrap(db, a);
    assert.deepEqual(new Set(rebuilt.transactions.map(t => t.id)), new Set([y.id, z.id]));
    assert.equal(rebuilt.cursor, final.cursor);
    assert.deepEqual((await changesAfter(db, a, final.cursor)).changes, []);
    assert.deepEqual((await bootstrap(db, b)).transactions, []);
    assert.deepEqual((await changesAfter(db, b, '3')).changes, []);
    await assert.rejects(changesAfter(db, b, '7'), { status: 410 });
    await assert.rejects(changesAfter(db, a, '-1'), { status: 422 });
    await mutate(db, b, 'wallet', 'DELETE', '0', { operation_id: randomUUID(), expected_version: '1' });
    assert.deepEqual((await bootstrap(db, b)).wallets, []);
  } finally {
    await db.delete(user).where(inArray(user.id, [a, b]));
    await db.$client.end();
  }
});

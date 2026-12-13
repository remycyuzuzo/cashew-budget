import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connect } from '../src/db/client';
import { changes, user } from '../src/db/schema';
import { listRows, mutate } from '../src/ledger/ledger';

const url = process.env.TEST_DATABASE_URL;
test('manual writes serialize retries, isolate owners and reject stale or invalid changes',
  { skip: !url && 'Requires disposable Postgres' }, async () => {
    const target = new URL(url!);
    assert.ok(['localhost', '127.0.0.1'].includes(target.hostname));
    assert.equal(target.pathname, '/cashew_test');
    assert.equal(target.search, '');
    const db = connect(url!);
    const a = randomUUID(), b = randomUUID();
    const create = (record: object) => ({ operation_id: randomUUID(), record });
    const edit = (record: object) => ({ ...create(record), expected_version: '1' });
    const remove = (v = '1') => ({ operation_id: randomUUID(), expected_version: v });
    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values([a, b].map(id => ({ id, name: 'Test', email: id + '@example.invalid' })));
      const wallet = await mutate(db, a, 'wallet', 'POST', undefined, create({ name: 'MoMo', currency: 'RWF' }));
      const category = await mutate(db, a, 'category', 'POST', undefined, create({ name: 'Market', income: false }));
      const draft = {
        wallet_id: wallet.id, category_id: category.id, amount: '-1000', currency: 'RWF',
        paid: true, income: false, title: 'Sample Shop', occurred_at: '2026-12-10T17:19:31+02:00',
      };
      const command = create(draft);
      const post = () => mutate(db, a, 'transaction', 'POST', undefined, command);
      const [one, replay] = await Promise.all([post(), post()]);
      assert.deepEqual(one, replay);
      assert.equal((await listRows(db, a, 'transaction')).length, 1);
      assert.equal((await listRows(db, b, 'transaction')).length, 0);
      await assert.rejects(mutate(db, b, 'transaction', 'POST', undefined, command), { code: 'invalid_input' });
      await assert.rejects(mutate(db, b, 'transaction', 'PATCH', one.id, edit({ title: 'Wrong' })), { code: 'not_found' });
      await assert.rejects(mutate(db, a, 'transaction', 'POST', undefined,
        { ...command, record: { ...draft, amount: '-2000' } }), { code: 'operation_conflict' });
      await assert.rejects(mutate(db, a, 'wallet', 'DELETE', wallet.id, remove()), { code: 'in_use' });
      await assert.rejects(mutate(db, a, 'category', 'DELETE', category.id, remove()), { code: 'in_use' });
      for (const patch of [{ amount: '-1.23' }, { amount: '3' }, { currency: 'USD' }, { wallet_id: 'missing' }]) {
        await assert.rejects(mutate(db, a, 'transaction', 'PATCH', one.id, edit(patch)), { code: 'invalid_input' });
      }
      await assert.rejects(mutate(db, a, 'transaction', 'PATCH', one.id, edit({ source: 'sms' })), { name: 'ZodError' });
      const racing = await Promise.allSettled(['A', 'B'].map(note =>
        mutate(db, a, 'transaction', 'PATCH', one.id, edit({ note }))));
      assert.equal(racing.filter(x => x.status === 'fulfilled').length, 1);
      assert.equal(racing.find(x => x.status === 'rejected')?.reason.code, 'version_conflict');
      const [stored] = await listRows(db, a, 'transaction', one.id);
      assert.ok('amount' in stored);
      assert.equal(stored.version, '2');
      assert.equal(stored.amount, '-1000');
      assert.equal(stored.occurred_at, '2026-12-10T15:19:31.000Z');
      const removed = await mutate(db, a, 'transaction', 'DELETE', one.id, remove('2'));
      assert.deepEqual(removed, { op: 'delete', entity: 'transaction', id: one.id, version: '3' });
      assert.deepEqual(await post(), one);
      assert.equal((await listRows(db, a, 'transaction')).length, 0);
      await mutate(db, a, 'category', 'PATCH', category.id, edit({ name: 'Updated' }));
      await mutate(db, a, 'wallet', 'PATCH', wallet.id, edit({ name: 'New name' }));
      await mutate(db, a, 'category', 'DELETE', category.id, remove('2'));
      await mutate(db, a, 'wallet', 'DELETE', wallet.id, remove('2'));
      const rows = await db.select().from(changes).where(eq(changes.userId, a)).orderBy(changes.cursor);
      assert.deepEqual(rows.map(r => r.cursor), [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n]);
      assert.equal((await db.select().from(changes).where(eq(changes.userId, b))).length, 0);
    } finally {
      await db.delete(user).where(inArray(user.id, [a, b]));
      await db.$client.end();
    }
  });

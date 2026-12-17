import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { ownerRoute } from '../src/auth/owner-route';
import { createDeviceService } from '../src/auth/devices';
import { connect } from '../src/db/client';
import { changes, loginAttempts, smsImportLinks, smsReceipts, user } from '../src/db/schema';
import { listRows, mutate } from '../src/ledger/ledger';
import { bootstrap } from '../src/ledger/sync';
import { createInbox, createInboxCipher } from '../src/payments/inbox';
import { createJobs } from '../src/payments/jobs';
import { createProcessor } from '../src/payments/process';
import { createTemplateService } from '../src/payments/templates';
import { routeTemplates } from '../src/payments/templates-route';

const connectionString = process.env.TEST_DATABASE_URL;
const origin = 'https://budget.example.invalid';

test('published formats drive live posting and stay versioned',
  { skip: !connectionString && 'Requires a disposable cashew_test database' }, async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    const db = connect(connectionString!);
    const [owner, other] = [randomUUID(), randomUUID()];
    const templates = createTemplateService(db);
    const cipher = createInboxCipher({
      SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex'), SMS_FINGERPRINT_KEY: randomUUID() });
    const inbox = createInbox(db, cipher);
    const { run } = createJobs(db, createProcessor(db, cipher), async () => undefined);
    let deviceId = '', momoId = '', reference = 0;

    type Body = Record<string, unknown> & { id: string; active_version: number | null; versions: unknown[] };
    const call = async (method: string, path: string[], body?: unknown, as: string = owner, from = origin) => {
      const response = await ownerRoute(new Request(origin + '/api/v1/templates', {
        method, headers: { origin: from, 'content-type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body),
      }), { origin, identify: async () => as ? { id: as, email: '', timezone: 'Africa/Kigali' } : null },
      (id, input) => routeTemplates(templates, method, path, id, input));
      return { status: response.status, body: await response.json() as Body };
    };
    const text = (shop: string) => `Paid 1,500 RWF to ${shop} on 2026-12-10 16:00. Ref R${++reference}.`;
    const deliver = async (message: string, sender = 'SHOPPAY') => {
      const { receipt_id: id } = await inbox.accept(
        { owner, device_id: sender === 'SHOPPAY' ? deviceId : momoId, source: sender }, {
        delivery_id: randomUUID(), sender, received_at: '2026-12-10T16:01:00+02:00', message });
      const outcome = await run(id);
      const [receipt] = await db.select().from(smsReceipts)
        .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, id)));
      const [link] = await db.select().from(smsImportLinks)
        .where(and(eq(smsImportLinks.userId, owner), eq(smsImportLinks.receiptId, id)));
      const entry = link && (await listRows(db, owner, 'transaction', link.transactionId))[0];
      return { outcome, reason: receipt.errorCode, link, entry };
    };

    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values([owner, other].map(id => ({ id, name: 'Synthetic', email: `${id}@example.invalid` })));
      await bootstrap(db, owner);
      await bootstrap(db, other);
      const add = async (entity: 'wallet' | 'category', record: object) => (await mutate(db, owner, entity, 'POST',
        undefined, { operation_id: randomUUID(), record })).id;
      const food = await add('category', { name: 'Food', income: false });
      const second = await add('wallet', { name: 'Second', currency: 'RWF' });
      deviceId = (await createDeviceService(db, randomUUID())
        .issue(owner, { name: 'Phone', source: 'SHOPPAY', wallet_id: '0' })).device.id;

      const definition = {
        provider: 'ShopPay', sender: 'SHOPPAY', wallet_id: '0', fallback_category_id: food, direction: 'expense',
        locale: 'en-RW', timezone: 'Africa/Kigali', priority: 10, required_phrases: ['Paid'],
        excluded_phrases: ['failed'], currency_aliases: { RWF: 'RWF' },
        fields: [
          { field: 'principal', required: true, after: 'Paid ', before: ' to ', occurrence: 1 },
          { field: 'title', required: true, after: ' to ', before: ' on ', occurrence: 1 },
          { field: 'event_time', required: true, after: ' on ', before: '.', occurrence: 1 },
          { field: 'provider_reference', required: true, after: 'Ref ', before: '.', occurrence: 1 },
        ],
      };
      const examples = [
        { expected: 'payment', message: text('Sample'), amount: '-1500' },
        { expected: 'not_payment', message: text('Sample') + ' Payment failed' },
      ];
      const draft = { name: 'ShopPay payment', definition, examples };

      assert.equal((await call('GET', [], undefined, '')).status, 401);
      assert.equal((await call('POST', [], draft, owner, 'https://evil.example.invalid')).status, 403);
      assert.equal((await call('POST', [], draft, other)).status, 422, 'Another account does not own this category');
      const created = await call('POST', [], draft);
      assert.equal(created.status, 201);
      const { id } = created.body;
      assert.equal(created.body.active_version, null);
      assert.deepEqual(await call('GET', [], undefined, other), { status: 200, body: [] });
      for (const [method, path, body] of [
        ['PATCH', [id], { enabled: false }], ['POST', [id, 'versions'], { definition }],
      ] as const) {
        const status = (await call(method, [...path], body, other)).status;
        assert.ok([404, 422].includes(status), `${method} ${status}`);
      }

      // A draft posts nothing. Publishing it makes the live result equal the preview.
      assert.deepEqual((({ outcome, reason }) => [outcome, reason])(await deliver(text('Draft'))),
        ['needs_review', 'no_template']);
      const before = (await db.select().from(changes).where(eq(changes.userId, owner))).length;
      const sample = text('Café ☕');
      const { examples: _, ...version } = created.body.versions[0] as { examples: unknown };
      void _;
      const preview = await call('POST', ['preview'], {
        template: version, sender: 'SHOPPAY', received_at: '2026-12-10T16:01:00+02:00', message: sample, rules: [] });
      assert.equal(preview.status, 200);
      assert.equal((await db.select().from(changes).where(eq(changes.userId, owner))).length, before);
      const publish = (body: object, as = owner) => call('POST', [id, 'publish'], body, as);
      assert.equal((await publish({ version: 1, expected_active_version: null }, other)).status, 404);
      assert.equal((await publish({ version: 1, expected_active_version: null })).body.active_version, 1);
      const first = await deliver(sample);
      const proposed = preview.body.proposed_transaction as Record<string, unknown>;
      assert.ok(first.entry && 'amount' in first.entry);
      const { id: postedId, version: __, note, source, ...posted } = first.entry;
      void __;
      assert.deepEqual({ ...posted, occurred_at: posted.occurred_at.replace('.000Z', 'Z') }, proposed);
      assert.deepEqual([note, source, posted.category_id, posted.needs_review], ['', 'sms', food, false]);
      assert.deepEqual([first.link.templateId, first.link.templateVersion], [id, 1]);

      // Failing examples block version 2 and leave version 1 live.
      const v2 = { ...definition, fallback_category_id: 'uncategorized' };
      await call('POST', [id, 'versions'], { definition: v2, examples: [{ ...examples[0], amount: '-9' }] });
      const failed = await publish({ version: 2, expected_active_version: 1 });
      assert.deepEqual([failed.status, failed.body], [409, { error: 'examples_failed', failed: [0] }]);
      await call('POST', [id, 'versions'], { definition: v2, examples });
      assert.equal((await publish({ version: 3, expected_active_version: null })).status, 409);
      assert.equal((await publish({ version: 3, expected_active_version: 1 })).status, 200);
      const third = await deliver(text('After v3'));
      assert.deepEqual([third.link.templateVersion, (third.entry as { needs_review: boolean }).needs_review], [3, true]);
      const [old] = await listRows(db, owner, 'transaction', postedId);
      assert.deepEqual(old, first.entry, 'A new version leaves earlier transactions alone');

      // Rollback selects version 1 again.
      assert.equal((await publish({ version: 1, expected_active_version: 3 })).status, 200);
      assert.equal((await deliver(text('After rollback'))).link.templateVersion, 1);
      assert.equal((await call('GET', [])).status, 200);

      // Uncertain messages wait for review.
      assert.equal((await deliver('Paid 1,500 to Shop on 2026-12-10 16:00. Ref X.')).reason, 'missing_required_field');
      const rival = await call('POST', [], { ...draft, name: 'Rival' });
      await call('POST', [rival.body.id, 'publish'], { version: 1, expected_active_version: null });
      assert.equal((await deliver(text('Tie'))).reason, 'template_tie');
      await call('PATCH', [rival.body.id], { enabled: false });
      assert.equal((await deliver(text('No tie'))).outcome, 'posted');
      const moved = await call('POST', [id, 'versions'], { definition: { ...definition, wallet_id: second } });
      assert.equal(moved.status, 201);
      await publish({ version: 4, expected_active_version: 1 });
      assert.equal((await deliver(text('Wrong wallet'))).reason, 'wallet_mismatch');

      // Without a reference, identical text needs the owner's decision.
      const loose = { ...definition, fields: definition.fields.slice(0, 3) };
      await call('POST', [id, 'versions'], { definition: loose });
      await publish({ version: 5, expected_active_version: 4 });
      const repeated = text('Twice');
      assert.equal((await deliver(repeated)).outcome, 'posted');
      assert.equal((await deliver(repeated)).reason, 'possible_duplicate');

      // An income format for MoMo leaves built-in payments working. A message it
      // excludes, or two formats match, still never reaches the built-in one.
      momoId = (await createDeviceService(db, randomUUID())
        .issue(owner, { name: 'MoMo', source: 'MoMo', wallet_id: '0' })).device.id;
      const salary = await add('category', { name: 'Salary', income: true });
      const income = { ...definition, sender: 'MoMo', direction: 'income', fallback_category_id: salary,
        required_phrases: ['You have received'], excluded_phrases: [],
        fields: [
          { field: 'principal', required: true, after: 'received ', before: ' from ', occurrence: 1 },
          { field: 'title', required: true, after: ' from ', before: ' on ', occurrence: 1 },
          { field: 'event_time', required: true, after: ' on ', before: '.', occurrence: 1 },
        ] };
      const publishNew = async (name: string, body: object) => {
        const made = (await call('POST', [], { name, definition: body, examples: [] })).body.id;
        assert.equal((await call('POST', [made, 'publish'], { version: 1, expected_active_version: null })).status, 200);
        return made;
      };
      const payment = () => `TxId:F${++reference}*S*Your payment of 1,000 RWF to Sample Shop was completed at ` +
        '2026-12-10 17:19:31. Fee 0 RWF.*EN#';
      const incomeId = await publishNew('MoMo income', income);
      const paid = await deliver(payment(), 'MoMo');
      assert.ok(paid.entry && 'amount' in paid.entry);
      assert.deepEqual([paid.outcome, paid.entry.amount, paid.link.templateId], ['posted', '-1000', null]);
      const received = await deliver('You have received 700 RWF from Friend on 2026-12-10 16:00.', 'MoMo');
      assert.deepEqual([received.outcome, received.link.templateId], ['posted', incomeId]);
      assert.equal((await deliver('Your airtime offer is ready.', 'MoMo')).reason, 'no_template');
      const own = { ...income, direction: 'expense', fallback_category_id: food, required_phrases: ['Your payment of'],
        excluded_phrases: ['Sample Shop'] };
      const ownId = await publishNew('MoMo payment', own);
      assert.equal((await deliver(payment(), 'MoMo')).reason, 'non_payment');
      await call('PATCH', [ownId], { enabled: false });
      for (const name of ['One', 'Two']) await publishNew(name, { ...own, excluded_phrases: [] });
      assert.equal((await deliver(payment(), 'MoMo')).reason, 'template_tie');
    } finally {
      await db.delete(user).where(inArray(user.id, [owner, other]));
      await db.delete(loginAttempts).where(inArray(loginAttempts.key, [deviceId, momoId].map(id => 'sms:' + id)));
      await db.$client.end();
    }
  });

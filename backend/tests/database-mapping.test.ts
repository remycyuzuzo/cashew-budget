import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const connectionString = process.env.TEST_DATABASE_URL;

function isConstraint(name: string) {
  return (error: unknown) => error instanceof Error
    && 'constraint' in error && error.constraint === name;
}

test('all legacy tables map to owned hosted records without breaking SMS links',
  { skip: !connectionString && 'Provide TEST_DATABASE_URL for a disposable loopback database' },
  async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    assert.equal(url.search, '');

    const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
    await client.connect();
    const owner = randomUUID();
    const other = randomUUID();
    try {
      const db = drizzle(client);
      await migrate(db, { migrationsFolder: './drizzle' });

      const targets = [
        'wallets', 'categories', 'category_parents', 'objectives', 'transactions',
        'transfer_pairs', 'recurrence_schedules', 'transaction_attachments', 'budgets',
        'budget_wallets', 'budget_categories', 'budget_transaction_exclusions',
        'category_budget_limits', 'associated_titles', 'account_settings', 'scanner_drafts',
        'deletion_history', 'import_batches', 'import_batch_records',
      ];
      const tables = await client.query<{ name: string | null }>(
        `SELECT to_regclass('public.' || name)::text AS name FROM unnest($1::text[]) name`,
        [targets],
      );
      assert.deepEqual(tables.rows.map(row => row.name), targets);

      for (const id of [owner, other]) {
        await client.query(
          'INSERT INTO users (id, name, email) VALUES ($1, $2, $3)',
          [id, 'Synthetic owner', `${id}@example.invalid`],
        );
        await client.query(
          `INSERT INTO wallets (user_id, id, name, currency, decimals)
           VALUES ($1, '0', 'MoMo', 'RWF', 0)`,
          [id],
        );
        await client.query(
          `INSERT INTO categories (user_id, id, name, income)
           VALUES ($1, 'expense', 'Expense', false), ($1, 'income', 'Income', true)`,
          [id],
        );
      }
      await client.query(
        `INSERT INTO wallets (user_id, id, name, currency, decimals)
         VALUES ($1, 'savings', 'Savings', 'RWF', 0)`,
        [owner],
      );
      await client.query(
        `INSERT INTO categories (user_id, id, name, income)
         VALUES ($1, 'food', 'Food', false)`,
        [owner],
      );
      await client.query(
        `INSERT INTO category_parents (user_id, category_id, parent_category_id, income)
         VALUES ($1, 'food', 'expense', false)`,
        [owner],
      );

      const deviceId = randomUUID();
      const receiptId = randomUUID();
      await client.query(
        `INSERT INTO sms_devices
          (user_id, id, name, token_hash, allowed_source, wallet_id, expires_at)
         VALUES ($1, $2, 'Synthetic phone', $3, 'MoMo', '0', now() + interval '30 days')`,
        [owner, deviceId, `token-hash-${deviceId}`],
      );
      await client.query(
        `INSERT INTO sms_receipts (
          user_id, id, device_id, delivery_id, payload_fingerprint, sender_fingerprint,
          body_ciphertext, body_iv, body_auth_tag, key_version, body_expires_at, received_at,
          state
        ) VALUES ($1, $2, $3, $4, 'payload-hmac', 'sender-hmac', 'ciphertext', 'iv',
          'tag', 1, now() + interval '1 day', now(), 'processing')`,
        [owner, receiptId, deviceId, randomUUID()],
      );
      await client.query(
        `INSERT INTO transactions (
          user_id, id, wallet_id, category_id, title, amount, currency, income,
          occurred_at, source, needs_review
        ) VALUES ($1, 'sms-existing', '0', 'expense', 'Existing SMS', '-1000', 'RWF',
          false, '2026-12-10T15:19:31Z', 'sms', false)`,
        [owner],
      );
      await client.query(
        `INSERT INTO sms_import_links (user_id, receipt_id, transaction_id)
         VALUES ($1, $2, 'sms-existing')`,
        [owner, receiptId],
      );
      await client.query(
        `INSERT INTO sms_deduplication (
          user_id, id, receipt_id, wallet_id, provider, event_fingerprint,
          provider_reference_hash, reliable_provider_reference, disposition
        ) VALUES ($1, $2, $3, '0', 'synthetic-provider', 'event-hmac',
          'reference-hmac', true, 'posted')`,
        [owner, randomUUID(), receiptId],
      );

      await client.query(
        `INSERT INTO objectives (
          user_id, id, type, name, target_amount, currency, wallet_id, income
        ) VALUES ($1, 'goal-one', 'goal', 'Synthetic goal', '10000', 'RWF', 'savings', false)`,
        [owner],
      );
      await client.query(
        `INSERT INTO recurrence_schedules (
          user_id, id, title, wallet_id, category_id, amount, currency, income,
          period_unit, period_length, starts_at, next_at
        ) VALUES ($1, 'monthly-one', 'Subscription', '0', 'expense', '-500', 'RWF',
          false, 'month', 1, '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z')`,
        [owner],
      );
      const transferId = randomUUID();
      await client.query(
        `INSERT INTO transfer_pairs (user_id, id, currency, from_wallet_id, to_wallet_id)
         VALUES ($1, $2, 'RWF', '0', 'savings')`,
        [owner, transferId],
      );
      await client.query(
        `INSERT INTO transactions (
          user_id, id, wallet_id, category_id, title, amount, currency, income,
          occurred_at, transfer_id, transfer_side
        ) VALUES
          ($1, 'transfer-out', '0', 'expense', 'Transfer', '-2000', 'RWF', false,
            '2026-12-11T10:00:00Z', $2, 'debit'),
          ($1, 'transfer-in', 'savings', 'income', 'Transfer', '2000', 'RWF', true,
            '2026-12-11T10:00:00Z', $2, 'credit'),
          ($1, 'scheduled-one', '0', 'expense', 'Subscription', '-500', 'RWF', false,
            '2027-01-01T00:00:00Z', NULL, NULL)`,
        [owner, transferId],
      );
      await client.query(
        `UPDATE transactions SET recurrence_id = 'monthly-one', original_due_at = occurred_at, objective_id = 'goal-one'
         WHERE user_id = $1 AND id = 'scheduled-one'`,
        [owner],
      );
      const net = await client.query<{ amount: string }>(
        `SELECT sum(amount)::text AS amount FROM transactions
         WHERE user_id = $1 AND transfer_id = $2`,
        [owner, transferId],
      );
      assert.equal(net.rows[0].amount, '0');

      await client.query(
        `INSERT INTO budgets (
          user_id, id, name, amount, currency, wallet_id, income, start_at, end_at
        ) VALUES ($1, 'monthly-budget', 'Monthly', '5000', 'RWF', '0', false,
          '2026-12-01T00:00:00Z', '2026-12-31T23:59:59Z')`,
        [owner],
      );
      await client.query(
        `INSERT INTO budget_wallets (user_id, budget_id, wallet_id, currency)
         VALUES ($1, 'monthly-budget', '0', 'RWF'),
                ($1, 'monthly-budget', 'savings', 'RWF')`,
        [owner],
      );
      await client.query(
        `INSERT INTO budget_categories (user_id, budget_id, category_id, income)
         VALUES ($1, 'monthly-budget', 'food', false)`,
        [owner],
      );
      await client.query(
        `INSERT INTO category_budget_limits (
          user_id, id, budget_id, category_id, wallet_id, amount, currency, income
        ) VALUES ($1, 'food-limit', 'monthly-budget', 'food', '0', '3000', 'RWF', false)`,
        [owner],
      );
      await client.query(
        `INSERT INTO budget_transaction_exclusions (user_id, budget_id, transaction_id)
         VALUES ($1, 'monthly-budget', 'sms-existing')`,
        [owner],
      );
      await client.query(
        `INSERT INTO associated_titles (
          user_id, id, category_id, income, title, exact_match
        ) VALUES ($1, 'title-one', 'food', false, 'Sample Shop', true)`,
        [owner],
      );
      await client.query(
        `INSERT INTO account_settings (user_id, key, value)
         VALUES ($1, 'theme', '"dark"'::jsonb)`,
        [owner],
      );
      await client.query(
        `INSERT INTO scanner_drafts (
          user_id, id, name, definition, wallet_id, category_id, income
        ) VALUES ($1, 'legacy-scanner', 'Legacy draft', '{"contains":"synthetic"}',
          '0', 'expense', false)`,
        [owner],
      );
      await client.query(
        `INSERT INTO transaction_attachments (
          user_id, id, transaction_id, file_name, media_type, byte_length, sha256
        ) VALUES ($1, $2, 'sms-existing', 'receipt.txt', 'text/plain', 32, $3)`,
        [owner, randomUUID(), 'a'.repeat(64)],
      );
      await client.query(
        `INSERT INTO deletion_history (
          user_id, id, entity, record_id, record_version, source
        ) VALUES ($1, $2, 'transaction', 'old-row', 1, 'migration')`,
        [owner, randomUUID()],
      );

      const batchId = randomUUID();
      await client.query(
        `INSERT INTO import_batches (user_id, id, source_schema, source_fingerprint, counts)
         VALUES ($1, $2, 46, 'schema46-fixture-hmac', '{"rows":10}')`,
        [owner, batchId],
      );
      const legacy = [
        'wallets', 'categories', 'objectives', 'transactions', 'budgets',
        'category_budget_limits', 'associated_titles', 'app_settings',
        'scanner_templates', 'delete_logs',
      ];
      for (const [index, entity] of legacy.entries()) {
        await client.query(
          `INSERT INTO import_batch_records (
            user_id, batch_id, entity, source_id, target_id, status
          ) VALUES ($1, $2, $3, $4, $5, 'imported')`,
          [owner, batchId, entity, `source-${index}`, `target-${index}`],
        );
      }
      await client.query(
        `UPDATE import_batches SET status = 'committed', committed_at = now()
         WHERE user_id = $1 AND id = $2`,
        [owner, batchId],
      );
      assert.equal((await client.query(
        'SELECT count(*)::int AS n FROM import_batch_records WHERE user_id = $1 AND batch_id = $2',
        [owner, batchId],
      )).rows[0].n, 10);

      await assert.rejects(
        client.query(
          `INSERT INTO account_settings (user_id, key, value)
           VALUES ($1, 'auth_token', '"secret"'::jsonb)`,
          [owner],
        ),
        isConstraint('portable_setting_key'),
      );
      await assert.rejects(
        client.query(
          `INSERT INTO scanner_drafts (
            user_id, id, name, definition, wallet_id, category_id, income, enabled
          ) VALUES ($1, 'enabled-scanner', 'Unsafe', '{}', '0', 'expense', false, true)`,
          [owner],
        ),
        isConstraint('scanner_draft_disabled'),
      );
      await assert.rejects(
        client.query(
          `INSERT INTO category_budget_limits (
            user_id, id, budget_id, category_id, wallet_id, amount, currency, income
          ) VALUES ($1, 'cross-owner', 'monthly-budget', 'expense', '0', '1', 'RWF', true)`,
          [owner],
        ),
        isConstraint('category_limit_budget'),
      );
      await assert.rejects(
        client.query(
          `INSERT INTO import_batches (user_id, id, source_schema, source_fingerprint)
           VALUES ($1, $2, 46, 'schema46-fixture-hmac')`,
          [owner, randomUUID()],
        ),
        isConstraint('import_source_once'),
      );

      // A populated database can safely run the migrator again. The pre-existing
      // receipt, transaction link and durable dedup row remain connected.
      await migrate(db, { migrationsFolder: './drizzle' });
      const retained = await client.query<{ links: string; markers: string }>(
        `SELECT
          (SELECT count(*) FROM sms_import_links WHERE user_id = $1 AND receipt_id = $2) AS links,
          (SELECT count(*) FROM sms_deduplication WHERE user_id = $1 AND receipt_id = $2) AS markers`,
        [owner, receiptId],
      );
      assert.deepEqual(retained.rows[0], { links: '1', markers: '1' });
    } finally {
      await client.query('DELETE FROM users WHERE id = ANY($1)', [[owner, other]]).catch(() => undefined);
      await client.end();
    }
  });

test('upgrading a populated SMS database to the hosted mappings keeps its links',
  { skip: !connectionString && 'Provide TEST_DATABASE_URL for a disposable loopback database' },
  async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    const name = `cashew_test_upgrade_${randomUUID().replaceAll('-', '')}`;
    const folder = await mkdtemp(join(tmpdir(), 'cashew-migrations-'));
    const admin = new Client({ connectionString });
    await admin.connect();
    url.pathname = '/' + name;
    const client = new Client({ connectionString: url.href });
    try {
      // Stop at the last migration before the hosted mappings were added.
      await cp('./drizzle', folder, { recursive: true });
      const journalPath = join(folder, 'meta/_journal.json');
      const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { entries: { tag: string }[] };
      journal.entries = journal.entries.slice(0, 4);
      assert.equal(journal.entries.at(-1)!.tag, '0003_daily_lucky_pierre');
      await writeFile(journalPath, JSON.stringify(journal));

      await admin.query(`CREATE DATABASE ${name}`);
      await client.connect();
      const db = drizzle(client);
      await migrate(db, { migrationsFolder: folder });
      assert.equal((await client.query(`SELECT to_regclass('public.budgets') AS name`)).rows[0].name, null);

      const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      await client.query(`INSERT INTO users (id, name, email) VALUES ('owner', 'Synthetic', 'a@example.invalid')`);
      await client.query(`INSERT INTO wallets (user_id, id, name, currency) VALUES ('owner', '0', 'MoMo', 'RWF')`);
      await client.query(`INSERT INTO categories (user_id, id, name, income) VALUES ('owner', 'food', 'Food', false)`);
      await client.query(`INSERT INTO sms_devices
        (user_id, id, name, token_hash, allowed_source, wallet_id, expires_at)
        VALUES ('owner', $1, 'Phone', 'hash', 'MoMo', '0', now() + interval '1 day')`, [ids[0]]);
      await client.query(`INSERT INTO sms_receipts (user_id, id, device_id, delivery_id,
        payload_fingerprint, sender_fingerprint, body_ciphertext, body_iv, body_auth_tag, key_version, received_at)
        VALUES ('owner', $1, $2, $3, 'payload', 'sender', 'c', 'i', 't', 1, now())`, [ids[1], ids[0], ids[2]]);
      await client.query(`INSERT INTO transactions
        (user_id, id, wallet_id, category_id, title, amount, currency, income, occurred_at, source)
        VALUES ('owner', 'tx', '0', 'food', 'Shop', '-1000', 'RWF', false, now(), 'sms')`);
      await client.query(`INSERT INTO sms_import_links (user_id, receipt_id, transaction_id)
        VALUES ('owner', $1, 'tx')`, [ids[1]]);
      await client.query(`INSERT INTO sms_deduplication
        (user_id, id, receipt_id, wallet_id, provider, event_fingerprint)
        VALUES ('owner', $1, $2, '0', 'momo', 'event')`, [ids[3], ids[1]]);

      await migrate(db, { migrationsFolder: './drizzle' });
      const { rows } = await client.query(`SELECT t.amount::text, t.transfer_id, w.decimals, c.position,
          l.receipt_id, d.id AS marker
        FROM transactions t
        JOIN wallets w ON (w.user_id, w.id) = (t.user_id, t.wallet_id)
        JOIN categories c ON (c.user_id, c.id) = (t.user_id, t.category_id)
        JOIN sms_import_links l ON (l.user_id, l.transaction_id) = (t.user_id, t.id)
        JOIN sms_deduplication d ON (d.user_id, d.receipt_id) = (l.user_id, l.receipt_id)`);
      assert.deepEqual(rows, [{
        amount: '-1000', transfer_id: null, decimals: 2, position: 0, receipt_id: ids[1], marker: ids[3],
      }]);
    } finally {
      await client.end().catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      await admin.end();
      await rm(folder, { recursive: true, force: true });
    }
  });

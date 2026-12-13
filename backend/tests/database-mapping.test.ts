import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
        `UPDATE transactions SET recurrence_id = 'monthly-one', objective_id = 'goal-one'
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

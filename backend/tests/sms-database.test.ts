import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, type QueryResult } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const connectionString = process.env.TEST_DATABASE_URL;

function isConstraint(name: string) {
  return (error: unknown) => error instanceof Error
    && 'constraint' in error && error.constraint === name;
}

async function connect() {
  const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  await client.connect();
  return client;
}

test('SMS storage races safely and retains replay markers',
  { skip: !connectionString && 'Provide TEST_DATABASE_URL for a disposable loopback database' },
  async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    assert.equal(url.search, '');

    const admin = await connect();
    const racerA = await connect();
    const racerB = await connect();
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const deviceA = randomUUID();
    const deviceB = randomUUID();
    const cleanupIds = [ownerA, ownerB];

    const insertReceipt = (client: Client, values: {
      owner: string; id: string; device: string; delivery: string; fingerprint: string;
    }): Promise<QueryResult<{ id: string }>> => client.query({
      text: `INSERT INTO sms_receipts (
          user_id, id, device_id, delivery_id, payload_fingerprint, sender_fingerprint,
          body_ciphertext, body_iv, body_auth_tag, key_version, body_expires_at, received_at
        ) VALUES ($1, $2, $3, $4, $5, 'sender-hmac',
          'synthetic-ciphertext', 'synthetic-iv', 'synthetic-tag', 1, now() + interval '1 day', now())
        ON CONFLICT (user_id, device_id, delivery_id) DO NOTHING
        RETURNING id`,
      values: [values.owner, values.id, values.device, values.delivery, values.fingerprint],
    });

    try {
      await migrate(drizzle(admin), { migrationsFolder: './drizzle' });
      for (const owner of cleanupIds) {
        await admin.query(
          'INSERT INTO users (id, name, email) VALUES ($1, $2, $3)',
          [owner, 'Synthetic owner', `${owner}@example.invalid`],
        );
        await admin.query(
          `INSERT INTO wallets (user_id, id, name, currency) VALUES ($1, '0', 'MoMo', 'RWF')`,
          [owner],
        );
        await admin.query(
          `INSERT INTO categories (user_id, id, name, income) VALUES ($1, 'expense', 'Test', false)`,
          [owner],
        );
      }
      await admin.query(
        `INSERT INTO wallets (user_id, id, name, currency)
         VALUES ($1, 'secondary', 'Secondary', 'RWF')`,
        [ownerA],
      );
      await admin.query(
        `INSERT INTO sms_devices
          (user_id, id, name, token_hash, allowed_source, wallet_id, expires_at)
         VALUES ($1, $2, 'Synthetic phone', $3, 'MoMo', '0', now() + interval '30 days')`,
        [ownerA, deviceA, `token-hash-${deviceA}`],
      );
      await admin.query(
        `INSERT INTO sms_devices
          (user_id, id, name, token_hash, allowed_source, wallet_id, expires_at)
         VALUES ($1, $2, 'Other phone', $3, 'MoMo', '0', now() + interval '30 days')`,
        [ownerB, deviceB, `token-hash-${deviceB}`],
      );

      const delivery = randomUUID();
      const receiptCandidates = [randomUUID(), randomUUID()];
      const deliveryRace = await Promise.all([
        insertReceipt(racerA, {
          owner: ownerA, id: receiptCandidates[0], device: deviceA, delivery, fingerprint: 'payload-hmac-1',
        }),
        insertReceipt(racerB, {
          owner: ownerA, id: receiptCandidates[1], device: deviceA, delivery, fingerprint: 'payload-hmac-1',
        }),
      ]);
      assert.equal(deliveryRace.reduce((count, result) => count + result.rowCount!, 0), 1);
      const storedDelivery = await admin.query<{ id: string; payload_fingerprint: string }>(
        `SELECT id, payload_fingerprint FROM sms_receipts
         WHERE user_id = $1 AND device_id = $2 AND delivery_id = $3`,
        [ownerA, deviceA, delivery],
      );
      assert.equal(storedDelivery.rowCount, 1);
      assert.equal(storedDelivery.rows[0].payload_fingerprint, 'payload-hmac-1');

      const conflictingReplay = await insertReceipt(admin, {
        owner: ownerA, id: randomUUID(), device: deviceA, delivery, fingerprint: 'changed-payload-hmac',
      });
      assert.equal(conflictingReplay.rowCount, 0);

      await admin.query(
        `INSERT INTO pending_jobs (user_id, receipt_id) VALUES ($1, $2)`,
        [ownerA, storedDelivery.rows[0].id],
      );
      await assert.rejects(
        insertReceipt(admin, {
          owner: ownerA, id: randomUUID(), device: deviceB,
          delivery: randomUUID(), fingerprint: 'wrong-owner-device',
        }),
        isConstraint('sms_receipt_own_device'),
      );

      const dedupReceipts = [randomUUID(), randomUUID()];
      await insertReceipt(admin, {
        owner: ownerA, id: dedupReceipts[0], device: deviceA,
        delivery: randomUUID(), fingerprint: 'payment-body-hmac-a',
      });
      await insertReceipt(admin, {
        owner: ownerA, id: dedupReceipts[1], device: deviceA,
        delivery: randomUUID(), fingerprint: 'payment-body-hmac-b',
      });
      const insertMarker = (client: Client, id: string, receiptId: string, wallet = '0') => client.query({
        text: `INSERT INTO sms_deduplication (
            user_id, id, receipt_id, wallet_id, provider, event_fingerprint,
            provider_reference_hash, reliable_provider_reference
          ) VALUES ($1, $2, $3, $4, 'synthetic-provider', $5, 'reference-hmac-1', true)
          ON CONFLICT DO NOTHING RETURNING receipt_id`,
        values: [ownerA, id, receiptId, wallet, `event-hmac-${id}`],
      });
      const referenceRace = await Promise.all([
        insertMarker(racerA, randomUUID(), dedupReceipts[0]),
        insertMarker(racerB, randomUUID(), dedupReceipts[1]),
      ]);
      assert.equal(referenceRace.reduce((count, result) => count + result.rowCount!, 0), 1);

      const scopedReceipt = randomUUID();
      await insertReceipt(admin, {
        owner: ownerA, id: scopedReceipt, device: deviceA,
        delivery: randomUUID(), fingerprint: 'payment-body-hmac-secondary',
      });
      assert.equal((await insertMarker(admin, randomUUID(), scopedReceipt, 'secondary')).rowCount, 1);

      const [winningMarker] = (await admin.query<{ id: string; receipt_id: string }>(
        `SELECT id, receipt_id FROM sms_deduplication
         WHERE user_id = $1 AND wallet_id = '0' AND provider_reference_hash = 'reference-hmac-1'`,
        [ownerA],
      )).rows;
      assert.ok(winningMarker);

      await assert.rejects(
        admin.query(`UPDATE sms_receipts SET state = 'posted' WHERE user_id = $1 AND id = $2`,
          [ownerA, winningMarker.receipt_id]),
        isConstraint('sms_receipt_state_transition'),
      );
      await admin.query(
        `UPDATE sms_receipts SET state = 'processing' WHERE user_id = $1 AND id = $2`,
        [ownerA, winningMarker.receipt_id],
      );
      await admin.query(
        `UPDATE sms_receipts SET state = 'posted' WHERE user_id = $1 AND id = $2`,
        [ownerA, winningMarker.receipt_id],
      );

      const transactionId = `sms-${randomUUID()}`;
      await admin.query(
        `INSERT INTO transactions (
          user_id, id, wallet_id, category_id, title, amount, currency, income, occurred_at,
          source, needs_review
        ) VALUES ($1, $2, '0', 'expense', 'Synthetic payment', '-1000', 'RWF', false,
          '2026-12-10T15:19:31Z', 'sms', false)`,
        [ownerA, transactionId],
      );
      await admin.query(
        `INSERT INTO sms_import_links (user_id, receipt_id, transaction_id, matched_reason)
         VALUES ($1, $2, $3, '{"source":"test"}')`,
        [ownerA, winningMarker.receipt_id, transactionId],
      );
      await admin.query(
        `UPDATE transactions SET deleted_at = now() WHERE user_id = $1 AND id = $2`,
        [ownerA, transactionId],
      );
      await admin.query(
        `UPDATE sms_receipts SET body_ciphertext = NULL, body_iv = NULL, body_auth_tag = NULL,
          key_version = NULL, body_expires_at = NULL, body_purged_at = now()
         WHERE user_id = $1 AND id = $2`,
        [ownerA, winningMarker.receipt_id],
      );
      const retained = await admin.query<{
        marker_count: string; link_count: string; body_ciphertext: string | null; deleted_at: Date | null;
      }>(
        `SELECT
          (SELECT count(*) FROM sms_deduplication WHERE user_id = $1 AND id = $2) AS marker_count,
          (SELECT count(*) FROM sms_import_links WHERE user_id = $1 AND receipt_id = $3) AS link_count,
          r.body_ciphertext,
          t.deleted_at
        FROM sms_receipts r
        JOIN transactions t ON t.user_id = r.user_id AND t.id = $4
        WHERE r.user_id = $1 AND r.id = $3`,
        [ownerA, winningMarker.id, winningMarker.receipt_id, transactionId],
      );
      assert.deepEqual(retained.rows[0], {
        marker_count: '1', link_count: '1', body_ciphertext: null,
        deleted_at: retained.rows[0].deleted_at,
      });
      assert.ok(retained.rows[0].deleted_at);

      const templateId = randomUUID();
      await admin.query(
        `INSERT INTO sms_templates
          (user_id, id, name, provider, wallet_id, fallback_category_id, income)
         VALUES ($1, $2, 'Synthetic format', 'synthetic-provider', '0', 'expense', false)`,
        [ownerA, templateId],
      );
      await admin.query(
        `INSERT INTO sms_template_versions (user_id, template_id, version, definition)
         VALUES ($1, $2, 1, '{"locale":"en"}')`,
        [ownerA, templateId],
      );
      await assert.rejects(
        admin.query(
          `UPDATE sms_template_versions SET definition = '{"locale":"fr"}'
           WHERE user_id = $1 AND template_id = $2 AND version = 1`,
          [ownerA, templateId],
        ),
        isConstraint('sms_template_version_immutable'),
      );
    } finally {
      await admin.query('DELETE FROM users WHERE id = ANY($1)', [cleanupIds]).catch(() => undefined);
      await Promise.all([admin.end(), racerA.end(), racerB.end()]);
    }
  });

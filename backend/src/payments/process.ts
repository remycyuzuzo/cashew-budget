import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import {
  categories, pendingJobs, smsDeduplication, smsDevices, smsImportLinks, smsReceipts, wallets,
} from '../db/schema';
import { appendChange, categoryDto, listImports, lockOwner, saveTransaction } from '../ledger/ledger';
import type { InboxCipher } from './inbox';
import { parsePayment, type ParseResult } from './parse';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Outcome = 'posted' | 'needs_review' | 'duplicate';
export type Claim = { owner: string; receiptId: string; leaseId: string; attempts: number };
const provider = 'momo';

// Parser reasons are internal. The stored code is a contract review_reason.
function reviewCode(reason: Extract<ParseResult, { status: 'review' }>['reason']) {
  if (reason === 'sender' || reason === 'template') return 'no_template';
  if (reason === 'excluded') return 'non_payment';
  if (reason === 'ambiguous') return 'ambiguous_field';
  return 'missing_required_field';
}

async function fallbackCategory(tx: Tx, owner: string, income: boolean) {
  const preferred = income ? 'uncategorized-income' : 'uncategorized';
  const [found] = await tx.select({ id: categories.id }).from(categories).where(and(
    eq(categories.userId, owner), eq(categories.income, income), isNull(categories.deletedAt),
    eq(categories.name, 'Uncategorized'),
  )).orderBy(sql`${categories.id} <> ${preferred}`, categories.id).limit(1);
  if (found) return found.id;
  // Renamed or deleted by the owner. Add a new one instead of reviving that row.
  const [row] = await tx.insert(categories).values({
    userId: owner, id: randomUUID(), name: 'Uncategorized', income,
  }).returning();
  await appendChange(tx, owner, 'category', categoryDto(row));
  return row.id;
}

export function createProcessor(db: Database, cipher: InboxCipher) {
  async function claim(receiptId: string): Promise<Claim | null> {
    const leaseId = randomUUID();
    return db.transaction(async tx => {
      const [job] = await tx.update(pendingJobs).set({
        state: 'leased', leaseId, leaseExpiresAt: sql`now() + interval '1 minute'`,
        attempts: sql`${pendingJobs.attempts} + 1`,
      }).where(and(eq(pendingJobs.receiptId, receiptId), sql`(
        (${pendingJobs.state} IN ('pending', 'published') AND ${pendingJobs.nextAttemptAt} <= now())
        OR (${pendingJobs.state} = 'leased' AND ${pendingJobs.leaseExpiresAt} <= now()))`,
      )).returning({ owner: pendingJobs.userId, attempts: pendingJobs.attempts });
      if (!job) return null;
      await tx.update(smsReceipts).set({ state: 'processing' })
        .where(and(eq(smsReceipts.userId, job.owner), eq(smsReceipts.id, receiptId)));
      return { ...job, receiptId, leaseId };
    });
  }

  // One transaction covers the ledger row, change record, links and job state.
  async function post({ owner, receiptId, leaseId }: Claim): Promise<Outcome | null> {
    return db.transaction(async tx => {
      await lockOwner(tx, owner);
      const thisJob = and(eq(pendingJobs.userId, owner), eq(pendingJobs.receiptId, receiptId),
        eq(pendingJobs.leaseId, leaseId));
      const [held] = await tx.select({ id: pendingJobs.receiptId }).from(pendingJobs)
        .where(thisJob).for('update');
      if (!held) return null;
      const [source] = await tx.select({
        receipt: smsReceipts, sender: smsDevices.allowedSource, walletId: smsDevices.walletId,
        currency: wallets.currency, walletDeleted: wallets.deletedAt,
      }).from(smsReceipts)
        .innerJoin(smsDevices, and(eq(smsDevices.userId, smsReceipts.userId), eq(smsDevices.id, smsReceipts.deviceId)))
        .innerJoin(wallets, and(eq(wallets.userId, smsDevices.userId), eq(wallets.id, smsDevices.walletId)))
        .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, receiptId)));

      async function finish(state: Outcome, errorCode: string | null = null) {
        await tx.update(smsReceipts).set({
          state, errorCode,
          // An unresolved message stays readable for review until it expires.
          ...(state === 'needs_review' ? {} : {
            bodyCiphertext: null, bodyIv: null, bodyAuthTag: null, keyVersion: null,
            bodyExpiresAt: null, bodyPurgedAt: new Date(),
          }),
        }).where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, receiptId)));
        await tx.update(pendingJobs).set({
          state: 'completed', leaseId: null, leaseExpiresAt: null, lastError: null,
        }).where(thisJob);
        return state;
      }

      const message = cipher.open(owner, receiptId, source.receipt);
      if (message === null) return finish('needs_review', 'body_expired');
      const result = parsePayment({ sender: source.sender, message });
      if (result.status === 'review') return finish('needs_review', reviewCode(result.reason));
      const { payment } = result;
      if (source.walletDeleted) return finish('needs_review', 'wallet_mismatch');
      if (source.currency !== payment.currency) return finish('needs_review', 'currency_mismatch');

      const [marker] = await tx.insert(smsDeduplication).values({
        userId: owner, id: randomUUID(), receiptId, walletId: source.walletId, provider,
        eventFingerprint: cipher.fingerprint('event', provider, message),
        providerReferenceHash: cipher.fingerprint('reference', provider, payment.reference),
        reliableProviderReference: true, disposition: 'posted',
      }).onConflictDoNothing().returning({ id: smsDeduplication.id });
      if (!marker) return finish('duplicate');

      const income = payment.direction === 'income';
      const categoryId = await fallbackCategory(tx, owner, income);
      const row = await saveTransaction(tx, owner, randomUUID(), {
        wallet_id: source.walletId, category_id: categoryId, title: payment.title,
        amount: payment.amount, currency: payment.currency, income, occurred_at: payment.occurredAt,
      }, undefined, { fee: payment.fee, needsReview: true });
      await appendChange(tx, owner, 'transaction', row);
      await tx.insert(smsImportLinks).values({
        userId: owner, receiptId, transactionId: row.id,
        matchedReason: {
          template: result.template, warnings: [...result.warnings, 'uncategorized'],
          strategy: 'fallback', category_id: categoryId, needs_review: true, condition_results: [],
        },
      });
      const [provenance] = await listImports(tx, owner, row.id);
      await appendChange(tx, owner, 'sms_import', provenance);
      return finish('posted');
    });
  }

  return { claim, post };
}
export type Processor = ReturnType<typeof createProcessor>;

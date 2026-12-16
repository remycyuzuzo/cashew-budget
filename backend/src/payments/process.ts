import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import {
  categories, pendingJobs, smsDeduplication, smsDevices, smsImportLinks, smsReceipts,
} from '../db/schema';
import { appendChange, categoryDto, listImports, lockOwner, saveTransaction } from '../ledger/ledger';
import type { InboxCipher } from './inbox';
import { builtInId, evaluateLive } from './templates';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Outcome = 'posted' | 'needs_review' | 'duplicate';
export type Claim = { owner: string; receiptId: string; leaseId: string; attempts: number };

// Covers a category the owner renamed or deleted. Adds a new one instead of
// reviving that row.
async function createUncategorized(tx: Tx, owner: string, income: boolean) {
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
      }).from(smsReceipts)
        .innerJoin(smsDevices, and(eq(smsDevices.userId, smsReceipts.userId), eq(smsDevices.id, smsReceipts.deviceId)))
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
      const { result, facts, label } = await evaluateLive(tx, owner, {
        sender: source.sender, message, received_at: source.receipt.receivedAt.toISOString(),
      }, source.walletId);
      if (!facts) return finish('needs_review', result.review_reason);
      if (facts.wallet_id !== source.walletId) return finish('needs_review', 'wallet_mismatch');

      const { provider, reference } = facts;
      const event = cipher.fingerprint('event', provider, message);
      if (reference === null) {
        // Identical text without a provider reference may still be a second,
        // real payment, so only the owner can decide.
        const [repeat] = await tx.select({ id: smsDeduplication.id }).from(smsDeduplication).where(and(
          eq(smsDeduplication.userId, owner), eq(smsDeduplication.walletId, source.walletId),
          eq(smsDeduplication.eventFingerprint, event)));
        if (repeat) return finish('needs_review', 'possible_duplicate');
      }
      const [marker] = await tx.insert(smsDeduplication).values({
        userId: owner, id: randomUUID(), receiptId, walletId: source.walletId, provider, eventFingerprint: event,
        providerReferenceHash: reference === null ? null : cipher.fingerprint('reference', provider, reference),
        reliableProviderReference: reference !== null, disposition: 'posted',
      }).onConflictDoNothing().returning({ id: smsDeduplication.id });
      if (!marker) return finish('duplicate');

      const { fee, needs_review: needsReview, ...proposed } = result.proposed_transaction;
      const [known] = await tx.select({ id: categories.id }).from(categories).where(and(
        eq(categories.userId, owner), eq(categories.id, proposed.category_id), isNull(categories.deletedAt)));
      const categoryId = known?.id ?? await createUncategorized(tx, owner, proposed.income);
      const row = await saveTransaction(tx, owner, randomUUID(), { ...proposed, category_id: categoryId },
        undefined, { fee, needsReview });
      await appendChange(tx, owner, 'transaction', row);
      await tx.insert(smsImportLinks).values({
        userId: owner, receiptId, transactionId: row.id,
        // The built-in format has no stored version to link to.
        ...(result.template_id === builtInId ? {} :
          { templateId: result.template_id, templateVersion: result.template_version }),
        contactId: result.matched_reason.contact_id, ruleId: result.matched_reason.rule_id,
        ruleVersion: result.matched_reason.rule_version === undefined
          ? null : BigInt(result.matched_reason.rule_version),
        matchedReason: {
          ...result.matched_reason, category_id: categoryId, template: label, warnings: result.warnings,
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

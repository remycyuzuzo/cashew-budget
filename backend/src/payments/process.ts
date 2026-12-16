import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import {
  categories, pendingJobs, smsDeduplication, smsDevices, smsImportLinks, smsReceipts,
} from '../db/schema';
import {
  appendChange, categoryDto, LedgerError, listImports, lockOwner, saveTransaction,
} from '../ledger/ledger';
import type { InboxCipher } from './inbox';
import type { Facts, MatchedReason, ProposedTransaction } from './template';
import { builtInId, evaluateLive } from './templates';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Settled = 'posted' | 'duplicate' | 'rejected';
type Outcome = Settled | 'needs_review';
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

export async function loadSource(tx: Tx, owner: string, receiptId: string) {
  const [source] = await tx.select({
    receipt: smsReceipts, sender: smsDevices.allowedSource, walletId: smsDevices.walletId,
  }).from(smsReceipts)
    .innerJoin(smsDevices, and(eq(smsDevices.userId, smsReceipts.userId), eq(smsDevices.id, smsReceipts.deviceId)))
    .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, receiptId)));
  return source;
}
export type Source = NonNullable<Awaited<ReturnType<typeof loadSource>>>;

export const evaluateSource = (tx: Tx, { receipt, sender, walletId }: Source, message: string) =>
  evaluateLive(tx, receipt.userId, { sender, message, received_at: receipt.receivedAt.toISOString() }, walletId);

export async function settle<T extends Settled | 'needs_review'>(
  tx: Tx, { receipt }: Source, state: T, errorCode: string | null = null,
) {
  await tx.update(smsReceipts).set({
    state, errorCode,
    // An unresolved message stays readable for review until it expires.
    ...(state === 'needs_review' || receipt.bodyPurgedAt ? {} : {
      bodyCiphertext: null, bodyIv: null, bodyAuthTag: null, keyVersion: null,
      bodyExpiresAt: null, bodyPurgedAt: new Date(),
    }),
  }).where(and(eq(smsReceipts.userId, receipt.userId), eq(smsReceipts.id, receipt.id)));
  await tx.update(pendingJobs).set({
    state: 'completed', leaseId: null, leaseExpiresAt: null, lastError: null,
  }).where(and(eq(pendingJobs.userId, receipt.userId), eq(pendingJobs.receiptId, receipt.id)));
  return state;
}

// Uses the sender, not the parsed provider, so that a message stays recognizable
// after its format changes.
const eventFingerprint = (cipher: InboxCipher, source: Source, message: string) =>
  cipher.fingerprint('event', source.sender, message);

// The marker outlives the message and the transaction, so a later copy cannot
// undo a deletion, correction or rejection. False means the reference is known.
export async function remember(
  tx: Tx, cipher: InboxCipher, source: Source, message: string | null, facts: Facts | null, disposition: Settled,
) {
  const reference = facts?.reference ?? null;
  const provider = facts?.provider ?? source.sender;
  const [marker] = await tx.insert(smsDeduplication).values({
    userId: source.receipt.userId, id: randomUUID(), receiptId: source.receipt.id, walletId: source.walletId, provider,
    eventFingerprint: message === null ? source.receipt.payloadFingerprint : eventFingerprint(cipher, source, message),
    providerReferenceHash: reference === null ? null : cipher.fingerprint('reference', provider, reference),
    reliableProviderReference: reference !== null, disposition,
  }).onConflictDoNothing().returning({ id: smsDeduplication.id });
  return Boolean(marker);
}

export async function record(tx: Tx, { receipt }: Source, { proposed: payment, principal, reason, warnings, template, manual }: {
  // The amount stated in the message, before any fee. Null when the owner entered the total.
  principal: string | null;
  proposed: ProposedTransaction; reason: MatchedReason; warnings: string[];
  template?: { id: string | null; version: number | null; label: string | null }; manual: boolean;
}) {
  const owner = receipt.userId;
  const { fee, needs_review: needsReview, ...proposed } = payment;
  const [known] = await tx.select({ id: categories.id }).from(categories).where(and(
    eq(categories.userId, owner), eq(categories.id, proposed.category_id), isNull(categories.deletedAt)));
  if (!known && !needsReview) throw new LedgerError(422, 'invalid_input');
  const categoryId = known?.id ?? await createUncategorized(tx, owner, proposed.income);
  const row = await saveTransaction(tx, owner, randomUUID(), { ...proposed, category_id: categoryId },
    undefined, { fee, needsReview });
  await appendChange(tx, owner, 'transaction', row);
  await tx.insert(smsImportLinks).values({
    userId: owner, receiptId: receipt.id, transactionId: row.id, manualOverride: manual,
    // The built-in format has no stored version to link to.
    ...(!template || template.id === builtInId ? {} : { templateId: template.id, templateVersion: template.version }),
    contactId: reason.contact_id, ruleId: reason.rule_id,
    ruleVersion: reason.rule_version === undefined ? null : BigInt(reason.rule_version),
    matchedReason: { ...reason, category_id: categoryId, template: template?.label ?? null, warnings, principal },
  });
  const [provenance] = await listImports(tx, owner, row.id);
  await appendChange(tx, owner, 'sms_import', provenance);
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
      const [held] = await tx.select({ id: pendingJobs.receiptId }).from(pendingJobs).where(and(
        eq(pendingJobs.userId, owner), eq(pendingJobs.receiptId, receiptId), eq(pendingJobs.leaseId, leaseId),
      )).for('update');
      if (!held) return null;
      const source = (await loadSource(tx, owner, receiptId))!;
      const finish = (state: Outcome, code: string | null = null) => settle(tx, source, state, code);

      const message = cipher.open(owner, receiptId, source.receipt);
      if (message === null) return finish('needs_review', 'body_expired');
      const evaluation = await evaluateSource(tx, source, message);
      const { result, facts } = evaluation;
      const [repeat] = await tx.select({ disposition: smsDeduplication.disposition }).from(smsDeduplication).where(and(
        eq(smsDeduplication.userId, owner), eq(smsDeduplication.walletId, source.walletId),
        eq(smsDeduplication.eventFingerprint, eventFingerprint(cipher, source, message)))).limit(1);
      if (!facts) {
        if (repeat?.disposition === 'rejected') return finish('rejected');
        return finish('needs_review', repeat ? 'possible_duplicate' : result.review_reason);
      }
      if (facts.wallet_id !== source.walletId) return finish('needs_review', 'wallet_mismatch');
      // Identical text without a provider reference may still be a second,
      // real payment, so only the owner can decide.
      if (repeat) return facts.reference === null ? finish('needs_review', 'possible_duplicate') : finish('duplicate');
      if (!await remember(tx, cipher, source, message, facts, 'posted')) return finish('duplicate');
      await record(tx, source, {
        proposed: result.proposed_transaction, principal: facts.amount.replace('-', ''), reason: result.matched_reason, warnings: result.warnings,
        template: { id: result.template_id, version: result.template_version, label: evaluation.label }, manual: false,
      });
      return finish('posted');
    });
  }

  return { claim, post };
}
export type Processor = ReturnType<typeof createProcessor>;

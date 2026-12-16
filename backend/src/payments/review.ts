import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ok } from '../auth/owner-route';
import type { Database } from '../db/client';
import { smsImportLinks, smsReceipts, transactions } from '../db/schema';
import { LedgerError, lockOwner, recordId } from '../ledger/ledger';
import type { InboxCipher } from './inbox';
import type { Jobs } from './jobs';
import { evaluateSource, loadSource, record, remember, settle, type Source } from './process';
import { recordedAmount, type MatchedReason } from './template';
import { evaluateVersion } from './templates';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const unsigned = z.string().regex(/^(0|[1-9]\d{0,17})(\.\d{1,2})?$/);
// The ledger checks amounts, wallets and categories again before saving.
const payment = z.strictObject({
  wallet_id: recordId, category_id: recordId, title: z.string().trim().min(1).max(250),
  amount: z.string().max(24), currency: z.enum(['RWF', 'USD', 'KES']), income: z.boolean(),
  occurred_at: z.iso.datetime({ offset: true }).refine(v => Number.isFinite(Date.parse(v))),
  fee: unsigned.nullable(),
});
const reviewAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approve') }),
  z.strictObject({ action: z.literal('correct'),
    corrections: payment.partial().refine(v => Object.keys(v).length > 0) }),
  z.strictObject({ action: z.literal('reject'), reason: z.enum(['not_payment', 'dismissed']) }),
  z.strictObject({ action: z.literal('mark_duplicate'), duplicate_of_receipt_id: z.uuid() }),
  z.strictObject({ action: z.literal('retry_preview'), template_id: recordId, template_version: z.number().int().min(1) }),
]);

const settledBy = { approve: 'posted', correct: 'posted', reject: 'rejected', mark_duplicate: 'duplicate' } as const;

// Owner decisions about stored messages that have no transaction yet. A posted
// entry that only needs a category is edited as a normal transaction.
export function createReview(db: Database, cipher: InboxCipher, jobs: Pick<Jobs, 'unresolved'>) {
  async function outcome(tx: Tx, owner: string, receiptId: string) {
    const [receipt] = await tx.select({ state: smsReceipts.state }).from(smsReceipts)
      .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, receiptId)));
    const [posted] = await tx.select({ id: transactions.id }).from(smsImportLinks)
      .innerJoin(transactions, and(eq(transactions.userId, smsImportLinks.userId),
        eq(transactions.id, smsImportLinks.transactionId), isNull(transactions.deletedAt)))
      .where(and(eq(smsImportLinks.userId, owner), eq(smsImportLinks.receiptId, receiptId)));
    return { receipt_id: receiptId, state: receipt.state, transaction_id: posted?.id ?? null };
  }

  // A message that can no longer be decrypted must still be possible to settle.
  function open({ receipt }: Source) {
    try { return cipher.open(receipt.userId, receipt.id, receipt); } catch { return null; }
  }
  async function read(tx: Tx, source: Source) {
    const message = open(source);
    return { message, evaluation: message === null ? null : await evaluateSource(tx, source, message) };
  }

  async function post(tx: Tx, source: Source, corrections: Partial<z.infer<typeof payment>> | null) {
    const { message, evaluation } = await read(tx, source);
    const matched = evaluation?.facts ? evaluation : null;
    if (!matched && !corrections) throw new LedgerError(409, 'needs_correction');
    const { paid: _, needs_review = false, ...found } = matched?.result.proposed_transaction ?? {
      paid: true, wallet_id: source.walletId, occurred_at: source.receipt.receivedAt.toISOString(), fee: null };
    void _;
    // Correcting only the fee updates the total. A corrected amount is the total.
    const stated = corrections?.amount === undefined && corrections?.income === undefined ? matched?.facts ?? null : null;
    const value = payment.parse({ ...found, ...corrections,
      ...(stated && corrections?.fee !== undefined
        ? { amount: recordedAmount(stated.amount, corrections.fee, stated.income) } : {}) });
    if (value.currency === 'RWF' && value.fee?.includes('.')) throw new LedgerError(422, 'invalid_input');
    const chosen = corrections?.category_id !== undefined || !matched;
    const reason: MatchedReason = chosen
      ? { strategy: 'manual', category_id: value.category_id, needs_review: false, condition_results: [] }
      : matched.result.matched_reason;
    if (!await remember(tx, cipher, source, message, matched?.facts ?? null, 'posted')) {
      return settle(tx, source, 'duplicate');
    }
    await record(tx, source, {
      proposed: { ...value, paid: true, needs_review: !chosen && needs_review }, reason,
      principal: stated?.amount.replace('-', '') ?? null,
      warnings: matched?.result.warnings ?? [], manual: corrections !== null,
      template: matched ? { id: matched.result.template_id, version: matched.result.template_version, label: matched.label }
        : undefined,
    });
    return settle(tx, source, 'posted');
  }

  return {
    list: (owner: string) => jobs.unresolved(owner),

    // The only response that contains message text, and only until it is settled.
    async detail(owner: string, receiptId: string) {
      const [item] = await jobs.unresolved(owner, z.uuid().parse(receiptId));
      if (!item) throw new LedgerError(404, 'not_found');
      return db.transaction(async tx => {
        const source = await loadSource(tx, owner, receiptId);
        const { message, evaluation } = await read(tx, source);
        return {
          ...item, sender: source.sender, wallet_id: source.walletId, message,
          message_expires_at: source.receipt.bodyExpiresAt?.toISOString() ?? null, preview: evaluation?.result ?? null,
        };
      }, { accessMode: 'read only' });
    },

    async review(owner: string, receiptId: string, input: unknown) {
      z.uuid().parse(receiptId);
      const command = reviewAction.parse(input);
      return db.transaction(async tx => {
        await lockOwner(tx, owner);
        const source = await loadSource(tx, owner, receiptId);
        if (!source) throw new LedgerError(404, 'not_found');
        const { state } = source.receipt;

        if (command.action === 'retry_preview') {
          const message = open(source);
          if (message === null) throw new LedgerError(409, 'body_expired');
          return (await evaluateVersion(tx, owner, {
            sender: source.sender, message, received_at: source.receipt.receivedAt.toISOString(),
          }, source.walletId, command.template_id, command.template_version)).result;
        }
        // Repeating a decision returns its result and never repeats its effect.
        // An approved copy of a known reference settles as a duplicate.
        if (state === settledBy[command.action] || (settledBy[command.action] === 'posted' && state === 'duplicate')) {
          return outcome(tx, owner, receiptId);
        }
        if (state !== 'needs_review' && state !== 'failed') throw new LedgerError(409, 'version_conflict');

        if (command.action === 'approve') await post(tx, source, null);
        else if (command.action === 'correct') await post(tx, source, command.corrections);
        else {
          if (command.action === 'mark_duplicate') {
            const original = command.duplicate_of_receipt_id === receiptId ? undefined
              : await loadSource(tx, owner, command.duplicate_of_receipt_id);
            if (original?.receipt.state !== 'posted') throw new LedgerError(422, 'invalid_input');
          }
          const { message, evaluation } = await read(tx, source);
          const settled = settledBy[command.action];
          await remember(tx, cipher, source, message, evaluation?.facts ?? null, settled);
          await settle(tx, source, settled, command.action === 'reject' ? command.reason : null);
        }
        return outcome(tx, owner, receiptId);
      });
    },
  };
}
export type Review = ReturnType<typeof createReview>;

export async function routeReceipts(service: Review, method: string, path: string[], owner: string, body: unknown) {
  const [id, action, ...rest] = path;
  if (rest.length) return null;
  if (method === 'GET' && !id) return ok(await service.list(owner));
  if (method === 'GET' && !action) return ok(await service.detail(owner, id));
  if (method === 'POST' && action === 'review') return ok(await service.review(owner, id, body));
  return null;
}

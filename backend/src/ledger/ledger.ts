import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { categories, smsDevices, smsImportLinks, smsReceipts, transactions } from '../db/schema';
import {
  appendChange, currency, instant, invalid, isZero, money, recordId, wholeFrancs,
  type Reader, type Row, type Tx, type Values,
} from './core';
import { checkSubcategory, listRecords, recordDto, referenced, type Entity } from './entities';

export { appendChange, LedgerError, lockOwner, recordId } from './core';
export { mutate } from './commands';
export { resources, type Entity, type Resource } from './entities';

const link = recordId.nullable().default(null);
const transactionDraft = z.strictObject({
  wallet_id: recordId, category_id: recordId, currency, income: z.boolean(),
  title: z.string().trim().max(250), note: z.string().max(500).default(''),
  amount: money, occurred_at: instant, paid: z.boolean().default(true),
  subcategory_id: link, objective_id: link, objective_loan_id: link, budget_id: link,
  // Money lent or borrowed. As in Cashew, it counts while paid and is unpaid once settled.
  kind: z.enum(['credit', 'debt']).nullable().default(null),
  skipped: z.boolean().default(false),
});

export const categoryDto = (row: typeof categories.$inferSelect): Row =>
  ({ ...recordDto(categories, row), parent_category_id: null });
// Links most transactions lack are left out when unset. Changes stored before
// these existed lack them too, so readers already treat missing as unset.
export function transactionDto(row: typeof transactions.$inferSelect) {
  const links = {
    subcategory_id: row.subcategoryId, objective_id: row.objectiveId, objective_loan_id: row.objectiveLoanId,
    budget_id: row.budgetId, kind: row.kind, skipped: row.skipped || null,
    transfer_id: row.transferId, transfer_side: row.transferSide,
    recurrence_id: row.recurrenceId, original_due_at: row.originalDueAt?.toISOString(),
  };
  return {
    id: row.id, version: String(row.version), wallet_id: row.walletId, category_id: row.categoryId,
    title: row.title, note: row.note, amount: row.amount, currency: row.currency,
    income: row.income, paid: row.paid, occurred_at: row.occurredAt.toISOString(),
    source: row.source, needs_review: row.needsReview, fee: row.fee,
    ...Object.fromEntries(Object.entries(links).filter(([, value]) => value != null)) as
      { [K in keyof typeof links]?: NonNullable<(typeof links)[K]> },
  };
}
export type TransactionRecord = ReturnType<typeof transactionDto>;

// How an automated transaction was created. It shares the transaction's ID and
// never changes, so later edits and recategorization leave it intact. Clients
// drop it together with the transaction; no separate deletion is sent.
export async function listImports(db: Reader, owner: string, transactionId?: string) {
  const rows = await db.select({
    link: smsImportLinks, receivedAt: smsReceipts.receivedAt, sender: smsDevices.allowedSource,
  }).from(smsImportLinks)
    .innerJoin(transactions, and(eq(transactions.userId, smsImportLinks.userId),
      eq(transactions.id, smsImportLinks.transactionId), isNull(transactions.deletedAt)))
    .innerJoin(smsReceipts, and(eq(smsReceipts.userId, smsImportLinks.userId), eq(smsReceipts.id, smsImportLinks.receiptId)))
    .innerJoin(smsDevices, and(eq(smsDevices.userId, smsReceipts.userId), eq(smsDevices.id, smsReceipts.deviceId)))
    .where(and(eq(smsImportLinks.userId, owner),
      transactionId === undefined ? undefined : eq(smsImportLinks.transactionId, transactionId)))
    .orderBy(smsImportLinks.transactionId);
  return rows.map(({ link, receivedAt, sender }) => {
    const reason = link.matchedReason as { template?: string; strategy?: string };
    return {
      id: link.transactionId, version: '1', receipt_id: link.receiptId, sender,
      received_at: receivedAt.toISOString(), template: reason.template ?? null,
      strategy: reason.strategy ?? 'fallback', contact_id: link.contactId,
      rule_id: link.ruleId, rule_version: link.ruleVersion === null ? null : Number(link.ruleVersion),
    };
  });
}

const active = (owner: string, id?: string) => and(
  eq(transactions.userId, owner), isNull(transactions.deletedAt), id === undefined ? undefined : eq(transactions.id, id),
);

export async function listRows(db: Reader, owner: string, entity: 'transaction', id?: string): Promise<TransactionRecord[]>;
export async function listRows(db: Reader, owner: string, entity: Entity, id?: string): Promise<Row[]>;
export async function listRows(db: Reader, owner: string, entity: Entity, id?: string): Promise<Row[]> {
  if (entity !== 'transaction') return listRecords(db, owner, entity, id);
  return (await db.select().from(transactions).where(active(owner, id)).orderBy(transactions.id)).map(transactionDto);
}

// Call with the owner's row locked. Only trusted server callers can supply
// provenance or links. Editing an existing transaction never replaces them.
export async function saveTransaction(
  tx: Tx, owner: string, id: string, input: unknown, prior?: TransactionRecord,
  source?: { fee: string | null; needsReview: boolean },
  links?: { transferId: string; transferSide: 'debit' | 'credit' } | { recurrenceId: string; originalDueAt: Date },
) {
  const values = z.record(z.string(), z.unknown()).parse(input);
  const previous: Values = prior
    ? Object.fromEntries(Object.keys(transactionDraft.shape).map(key => [key, prior[key as keyof TransactionRecord]]))
    : {};
  // A subcategory belongs to one category, so it cannot follow to another.
  if (prior && 'category_id' in values && values.category_id !== prior.category_id) previous.subcategory_id = null;
  const draft = transactionDraft.parse({ ...previous, ...values });
  if (isZero(draft.amount) || draft.income === draft.amount.startsWith('-') ||
      !wholeFrancs(draft.currency, draft.amount) || (draft.paid && draft.skipped)) throw invalid();
  // Scheduled entries share the direction and currency of their schedule.
  if (prior?.recurrence_id && (draft.income !== prior.income || draft.currency !== prior.currency)) throw invalid();
  const [wallet] = await referenced(tx, owner, 'wallet', [draft.wallet_id]);
  const [category] = await referenced(tx, owner, 'category', [draft.category_id]);
  if (wallet.currency !== draft.currency || category.income !== draft.income) throw invalid();
  await checkSubcategory(tx, owner, draft.subcategory_id, draft.category_id);
  for (const [value, loan] of [[draft.objective_id, false], [draft.objective_loan_id, true]] as const) {
    if (value === null) continue;
    const [objective] = await referenced(tx, owner, 'objective', [value]);
    if ((objective.type === 'loan') !== loan) throw invalid();
  }
  if (draft.budget_id !== null) await referenced(tx, owner, 'budget', [draft.budget_id]);
  const fields = {
    walletId: draft.wallet_id, categoryId: draft.category_id, title: draft.title, note: draft.note,
    amount: draft.amount, currency: draft.currency, income: draft.income, paid: draft.paid,
    occurredAt: new Date(draft.occurred_at), subcategoryId: draft.subcategory_id, objectiveId: draft.objective_id,
    objectiveLoanId: draft.objective_loan_id, budgetId: draft.budget_id, kind: draft.kind, skipped: draft.skipped,
  };
  const [row] = prior
    ? await tx.update(transactions).set({
        ...fields, version: BigInt(prior.version) + 1n,
        needsReview: draft.category_id === prior.category_id && prior.needs_review,
      }).where(active(owner, id)).returning()
    : await tx.insert(transactions).values({
        ...fields, ...links, id, userId: owner,
        ...(source ? { source: 'sms', fee: source.fee, needsReview: source.needsReview } : {}),
      }).returning();
  return transactionDto(row);
}

export async function deleteTransaction(tx: Tx, owner: string, prior: TransactionRecord) {
  const version = BigInt(prior.version) + 1n;
  await tx.update(transactions).set({ deletedAt: new Date(), version }).where(active(owner, prior.id));
  await appendChange(tx, owner, 'transaction', { ...prior, version: String(version) }, true);
}

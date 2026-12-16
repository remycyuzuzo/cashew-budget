import { createHash, randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client';
import {
  categories, changes, operations, smsDevices, smsImportLinks, smsReceipts, transactions, user, wallets,
} from '../db/schema';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Reader = Database | Tx;
export const resources = { wallets: 'wallet', categories: 'category', transactions: 'transaction' } as const;
export type Resource = keyof typeof resources;
export type Entity = (typeof resources)[Resource];
export type LedgerRecord = ReturnType<typeof walletDto | typeof categoryDto | typeof transactionDto>;
type SyncRecord = LedgerRecord | Awaited<ReturnType<typeof listImports>>[number];
export class LedgerError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
export const recordId = z.string().min(1).max(128);
const currency = z.enum(['RWF', 'USD', 'KES']);
const name = z.string().trim().min(1).max(250);
const walletDraft = z.strictObject({ name, currency });
const categoryDraft = z.strictObject({ name, income: z.boolean() });
const transactionDraft = z.strictObject({
  wallet_id: recordId, category_id: recordId, currency, income: z.boolean(),
  title: z.string().trim().max(250), note: z.string().max(500).default(''),
  amount: z.string().regex(/^-?(0|[1-9]\d{0,17})(\.\d{1,2})?$/),
  occurred_at: z.iso.datetime({ offset: true }).refine(v => Number.isFinite(Date.parse(v))),
  paid: z.boolean().default(true),
});
const operation = { operation_id: z.uuid() };
const versioned = { ...operation, expected_version: z.string().regex(/^[1-9]\d{0,18}$/) };
const record = z.record(z.string(), z.unknown());
const create = z.strictObject({ ...operation, record });
const update = z.strictObject({ ...versioned, record });
const remove = z.strictObject(versioned);

export function walletDto(row: typeof wallets.$inferSelect) {
  return { id: row.id, version: String(row.version), name: row.name, currency: row.currency };
}
export function categoryDto(row: typeof categories.$inferSelect) {
  return { id: row.id, version: String(row.version), name: row.name, income: row.income };
}
export function transactionDto(row: typeof transactions.$inferSelect) {
  return {
    id: row.id, version: String(row.version), wallet_id: row.walletId, category_id: row.categoryId,
    title: row.title, note: row.note, amount: row.amount, currency: row.currency,
    income: row.income, paid: row.paid, occurred_at: row.occurredAt.toISOString(),
    source: row.source, needs_review: row.needsReview, fee: row.fee,
  };
}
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
type Table = typeof wallets | typeof categories | typeof transactions;
const active = (table: Table, owner: string, id?: string) => and(
  eq(table.userId, owner), isNull(table.deletedAt), id === undefined ? undefined : eq(table.id, id),
);

export async function listRows(db: Reader, owner: string, entity: Entity, id?: string) {
  switch (entity) {
    case 'wallet': return (await db.select().from(wallets).where(active(wallets, owner, id)).orderBy(wallets.id)).map(walletDto);
    case 'category': return (await db.select().from(categories).where(active(categories, owner, id)).orderBy(categories.id)).map(categoryDto);
    case 'transaction': return (await db.select().from(transactions).where(active(transactions, owner, id)).orderBy(transactions.id)).map(transactionDto);
  }
}

export async function lockOwner(tx: Tx, owner: string) {
  const [row] = await tx.select({ cursor: user.cursor }).from(user).where(eq(user.id, owner)).for('update');
  if (!row) throw new LedgerError(401, 'unauthorized');
  return row.cursor;
}

export async function appendChange(
  tx: Tx, owner: string, entity: Entity | 'sms_import', row: SyncRecord, deleted = false,
) {
  const [revision] = await tx.update(user).set({ cursor: sql`${user.cursor} + 1` })
    .where(eq(user.id, owner)).returning({ cursor: user.cursor });
  const [change] = await tx.insert(changes).values({
    userId: owner, cursor: revision.cursor, recordId: row.id, entity, version: BigInt(row.version),
    op: deleted ? 'delete' : 'upsert', record: deleted ? null : row,
  }).returning();
  return change;
}

const invalid = () => new LedgerError(422, 'invalid_input');

// Call with the owner's row locked. Only trusted server callers can supply
// provenance. Editing an existing transaction never replaces its source.
export async function saveTransaction(
  tx: Tx, owner: string, id: string, input: unknown, prior?: ReturnType<typeof transactionDto>,
  source?: { fee: string | null; needsReview: boolean },
) {
  const previous = prior && {
    wallet_id: prior.wallet_id, category_id: prior.category_id, title: prior.title, note: prior.note,
    amount: prior.amount, currency: prior.currency, income: prior.income, paid: prior.paid, occurred_at: prior.occurred_at,
  };
  const draft = transactionDraft.parse({ ...previous, ...record.parse(input) });
  if (/^-?0(\.0+)?$/.test(draft.amount) || draft.income === draft.amount.startsWith('-') ||
      (draft.currency === 'RWF' && draft.amount.includes('.'))) throw invalid();
  const [wallet] = await tx.select().from(wallets).where(active(wallets, owner, draft.wallet_id));
  const [category] = await tx.select().from(categories).where(active(categories, owner, draft.category_id));
  if (wallet?.currency !== draft.currency || category?.income !== draft.income) throw invalid();
  const fields = {
    walletId: draft.wallet_id, categoryId: draft.category_id, title: draft.title, note: draft.note,
    amount: draft.amount, currency: draft.currency, income: draft.income, paid: draft.paid,
    occurredAt: new Date(draft.occurred_at),
  };
  const [row] = prior
    ? await tx.update(transactions).set({
        ...fields, version: BigInt(prior.version) + 1n,
        needsReview: draft.category_id === prior.category_id && prior.needs_review,
      }).where(active(transactions, owner, id)).returning()
    : await tx.insert(transactions).values({
        ...fields, id, userId: owner,
        ...(source ? { source: 'sms', fee: source.fee, needsReview: source.needsReview } : {}),
      }).returning();
  return transactionDto(row);
}

async function save(tx: Tx, owner: string, entity: Entity, id: string, data: Record<string, unknown>, prior?: LedgerRecord) {
  if (entity === 'transaction') {
    return saveTransaction(tx, owner, id, data, prior && 'amount' in prior ? prior : undefined);
  }
  if (prior && !('name' in prior)) throw invalid();
  const ids = { userId: owner, id };
  if (entity === 'wallet') {
    if (prior && !('currency' in prior)) throw invalid();
    const fields = walletDraft.parse({ ...(prior && { name: prior.name, currency: prior.currency }), ...data });
    if (prior && fields.currency !== prior.currency) throw invalid();
    const [row] = prior
      ? await tx.update(wallets).set({ ...fields, version: BigInt(prior.version) + 1n }).where(active(wallets, owner, id)).returning()
      : await tx.insert(wallets).values({ ...ids, ...fields }).returning();
    return walletDto(row);
  }
  if (prior && !('income' in prior)) throw invalid();
  const fields = categoryDraft.parse({ ...(prior && { name: prior.name, income: prior.income }), ...data });
  if (prior && fields.income !== prior.income) throw invalid();
  const [row] = prior
    ? await tx.update(categories).set({ ...fields, version: BigInt(prior.version) + 1n }).where(active(categories, owner, id)).returning()
    : await tx.insert(categories).values({ ...ids, ...fields }).returning();
  return categoryDto(row);
}

async function softDelete(tx: Tx, owner: string, entity: Entity, prior: LedgerRecord) {
  if (entity !== 'transaction') {
    const key = entity === 'wallet' ? transactions.walletId : transactions.categoryId;
    const [ref] = await tx.select({ id: transactions.id }).from(transactions)
      .where(and(active(transactions, owner), eq(key, prior.id))).limit(1);
    if (ref) throw new LedgerError(409, 'in_use');
  }
  const table = { wallet: wallets, category: categories, transaction: transactions }[entity];
  const version = BigInt(prior.version) + 1n;
  await tx.update(table).set({ deletedAt: new Date(), version }).where(active(table, owner, prior.id));
  return { ...prior, version: String(version) };
}

export function changeDto(row: typeof changes.$inferSelect) {
  return { entity: row.entity, id: row.recordId, version: String(row.version), op: row.op,
    ...(row.op === 'upsert' ? { record: row.record } : {}) };
}

export async function mutate(db: Database, owner: string, entity: Entity,
  method: 'POST' | 'PATCH' | 'DELETE', id: string | undefined, input: unknown) {
  if ((method === 'POST') !== (id === undefined)) throw invalid();
  const command = (method === 'POST' ? create : method === 'PATCH' ? update : remove).parse(input);
  const values = 'record' in command ? command.record : {};
  if (method !== 'DELETE' && !Object.keys(values).length) throw invalid();
  const fingerprint = createHash('sha256').update(JSON.stringify([
    method, entity, id, 'expected_version' in command ? command.expected_version : null,
    Object.entries(values).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
  ])).digest('hex');
  return db.transaction(async tx => {
    await lockOwner(tx, owner);
    const [seen] = await tx.select().from(operations)
      .where(and(eq(operations.userId, owner), eq(operations.id, command.operation_id)));
    if (seen) {
      if (seen.fingerprint !== fingerprint) throw new LedgerError(409, 'operation_conflict');
      const [original] = await tx.select().from(changes)
        .where(and(eq(changes.userId, owner), eq(changes.cursor, seen.cursor)));
      return changeDto(original);
    }
    const prior = id ? (await listRows(tx, owner, entity, id))[0] : undefined;
    if (id && !prior) throw new LedgerError(404, 'not_found');
    if ('expected_version' in command && prior?.version !== command.expected_version) {
      throw new LedgerError(409, 'version_conflict');
    }
    const row = method === 'DELETE' && prior
      ? await softDelete(tx, owner, entity, prior)
      : await save(tx, owner, entity, id ?? randomUUID(), values, prior);
    const change = await appendChange(tx, owner, entity, row, method === 'DELETE');
    await tx.insert(operations).values({ userId: owner, id: command.operation_id, fingerprint, cursor: change.cursor });
    return changeDto(change);
  });
}

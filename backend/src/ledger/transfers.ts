import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client';
import { transactions, transferPairs } from '../db/schema';
import { execute } from './commands';
import {
  appendChange, currency, instant, invalid, LedgerError, money, positiveMoney, recordId, wholeFrancs,
  type Tx, type Values,
} from './core';
import { correctionCategory, referenced } from './entities';
import { deleteTransaction, saveTransaction, transactionDto } from './ledger';

const title = z.string().trim().max(250);
const note = z.string().max(500).default('');
const transferDraft = z.strictObject({
  from_wallet_id: recordId, to_wallet_id: recordId, currency, amount: positiveMoney, occurred_at: instant,
  title: title.default('Transferred Balance'), note, paid: z.boolean().default(true),
}).refine(v => v.from_wallet_id !== v.to_wallet_id);
const correction = z.strictObject({
  operation_id: z.uuid(),
  record: z.strictObject({
    wallet_id: recordId, balance: money, occurred_at: instant, title: title.default('Updated Total Balance'), note,
  }),
});

// One debit and one credit of the same size, always written together. Both sides
// share every edit, so they also share one version.
export async function applyTransfer(
  tx: Tx, owner: string, id: string, method: 'POST' | 'PATCH' | 'DELETE', values: Values, expected?: string,
) {
  if (!z.uuid().safeParse(id).success) throw new LedgerError(404, 'not_found');
  const legs = method === 'POST' ? [] : (await tx.select().from(transactions).where(and(
    eq(transactions.userId, owner), eq(transactions.transferId, id), isNull(transactions.deletedAt),
  ))).map(transactionDto);
  const debit = legs.find(leg => leg.transfer_side === 'debit');
  const credit = legs.find(leg => leg.transfer_side === 'credit');
  if (method !== 'POST') {
    if (!debit || !credit) throw new LedgerError(404, 'not_found');
    if (legs.some(leg => leg.version !== expected)) throw new LedgerError(409, 'version_conflict');
    if (method === 'DELETE') {
      for (const leg of legs) await deleteTransaction(tx, owner, leg);
      return;
    }
  }
  const previous = debit && credit && {
    from_wallet_id: debit.wallet_id, to_wallet_id: credit.wallet_id, currency: credit.currency, amount: credit.amount,
    occurred_at: debit.occurred_at, title: debit.title, note: debit.note, paid: debit.paid,
  };
  const draft = transferDraft.parse({ ...previous, ...values });
  if (previous && previous.currency !== draft.currency) throw invalid();
  const { from_wallet_id: fromWalletId, to_wallet_id: toWalletId, amount, ...common } = draft;
  for (const wallet of await referenced(tx, owner, 'wallet', [fromWalletId, toWalletId])) {
    if (wallet.currency !== draft.currency) throw invalid();
  }
  const pair = { fromWalletId, toWalletId, currency: draft.currency };
  if (previous) {
    await tx.update(transferPairs).set(pair).where(and(eq(transferPairs.userId, owner), eq(transferPairs.id, id)));
  } else {
    await tx.insert(transferPairs).values({ ...pair, userId: owner, id });
  }
  for (const side of ['debit', 'credit'] as const) {
    const income = side === 'credit';
    const prior = income ? credit : debit;
    await appendChange(tx, owner, 'transaction', await saveTransaction(tx, owner, prior?.id ?? randomUUID(), {
      ...common, income, amount: income ? amount : `-${amount}`, wallet_id: income ? toWalletId : fromWalletId,
      category_id: prior?.category_id ?? await correctionCategory(tx, owner, income),
    }, prior, undefined, { transferId: id, transferSide: side }));
  }
}

// The owner states the real balance. The difference is worked out under the
// account lock, so a payment that lands meanwhile is never counted twice.
export async function correctBalance(db: Database, owner: string, input: unknown) {
  const { operation_id, record } = correction.parse(input);
  return execute(db, owner, operation_id, ['correction', record], async tx => {
    const { balance, ...fields } = record;
    const [wallet] = await referenced(tx, owner, 'wallet', [fields.wallet_id]);
    if (!wholeFrancs(wallet.currency, balance)) throw invalid();
    const [{ amount }] = await tx.select({
      amount: sql<string>`(${balance}::numeric - coalesce(sum(${transactions.amount}), 0))::text`,
    }).from(transactions).where(and(eq(transactions.userId, owner), eq(transactions.walletId, fields.wallet_id),
      eq(transactions.paid, true), isNull(transactions.deletedAt)));
    const income = !amount.startsWith('-');
    await appendChange(tx, owner, 'transaction', await saveTransaction(tx, owner, randomUUID(), {
      ...fields, amount, income, currency: wallet.currency, category_id: await correctionCategory(tx, owner, income),
    }));
  });
}

import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client';
import { changes, user } from '../db/schema';

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Reader = Database | Tx;
export type Values = Record<string, unknown>;
export type Row = Values & { id: string; version: string };

export class LedgerError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
export const invalid = () => new LedgerError(422, 'invalid_input');

export const recordId = z.string().min(1).max(128);
export const currency = z.enum(['RWF', 'USD', 'KES']);
export const name = z.string().trim().min(1).max(250);
export const instant = z.iso.datetime({ offset: true }).refine(v => Number.isFinite(Date.parse(v)));
// Exact decimals travel as strings. RWF has no minor unit, see wholeFrancs.
export const money = z.string().regex(/^-?(0|[1-9]\d{0,17})(\.\d{1,2})?$/);
export const isZero = (amount: string) => /^-?0(\.0+)?$/.test(amount);
export const positiveMoney = money.refine(v => !v.startsWith('-') && !isZero(v));
export const wholeFrancs = (code: unknown, amount: unknown) =>
  code !== 'RWF' || typeof amount !== 'string' || !amount.includes('.');

// Serializes every writer of one account until the transaction ends.
export async function lockOwner(tx: Tx, owner: string) {
  const [row] = await tx.select({ cursor: user.cursor }).from(user).where(eq(user.id, owner)).for('update');
  if (!row) throw new LedgerError(401, 'unauthorized');
  return row.cursor;
}

export async function appendChange(
  tx: Tx, owner: string, entity: string, row: { id: string; version: string }, deleted = false,
) {
  const [revision] = await tx.update(user).set({ cursor: sql`${user.cursor} + 1` })
    .where(eq(user.id, owner)).returning({ cursor: user.cursor });
  const [change] = await tx.insert(changes).values({
    userId: owner, cursor: revision.cursor, recordId: row.id, entity, version: BigInt(row.version),
    op: deleted ? 'delete' : 'upsert', record: deleted ? null : row,
  }).returning();
  return change;
}

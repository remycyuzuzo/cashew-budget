import { and, eq, gt, lte } from 'drizzle-orm';
import type { Database } from '../db/client';
import { categories, changes, user, wallets } from '../db/schema';
import { changeDto } from './commands';
import { recordDto } from './entities';
import { appendChange, categoryDto, LedgerError, listImports, listRows, lockOwner } from './ledger';
import { listSettings } from './settings';

// The same account lock guards all writers and the first snapshot.
// A nonzero cursor means this account already has history, including deletions.
export async function bootstrap(db: Database, owner: string) {
  return db.transaction(async tx => {
    let cursor = await lockOwner(tx, owner);
    if (cursor === 0n) {
      const [wallet] = await tx.insert(wallets).values({
        userId: owner, id: '0', name: 'MoMo', currency: 'RWF',
      }).returning();
      await appendChange(tx, owner, 'wallet', recordDto(wallets, wallet));
      for (const income of [false, true]) {
        const [category] = await tx.insert(categories).values({
          userId: owner, id: income ? 'uncategorized-income' : 'uncategorized', name: 'Uncategorized', income,
        }).returning();
        cursor = (await appendChange(tx, owner, 'category', categoryDto(category))).cursor;
      }
    }
    return {
      cursor: String(cursor),
      wallets: await listRows(tx, owner, 'wallet'),
      categories: await listRows(tx, owner, 'category'),
      transactions: await listRows(tx, owner, 'transaction'),
      sms_imports: await listImports(tx, owner),
      objectives: await listRows(tx, owner, 'objective'),
      budgets: await listRows(tx, owner, 'budget'),
      category_limits: await listRows(tx, owner, 'category_limit'),
      associated_titles: await listRows(tx, owner, 'associated_title'),
      recurrences: await listRows(tx, owner, 'recurrence'),
      scanner_drafts: await listRows(tx, owner, 'scanner_draft'),
      settings: await listSettings(tx, owner),
    };
  });
}

export async function changesAfter(db: Database, owner: string, after: string, limit = 100) {
  if (!/^(0|[1-9]\d{0,18})$/.test(after) || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new LedgerError(422, 'invalid_input');
  }
  const start = BigInt(after);
  return db.transaction(async tx => {
    const [profile] = await tx.select({ cursor: user.cursor }).from(user).where(eq(user.id, owner));
    if (!profile) throw new LedgerError(401, 'unauthorized');
    if (start > profile.cursor) throw new LedgerError(410, 'invalid_cursor');
    const rows = await tx.select().from(changes).where(and(
      eq(changes.userId, owner), gt(changes.cursor, start), lte(changes.cursor, profile.cursor),
    )).orderBy(changes.cursor).limit(limit);
    let last = start;
    for (const row of rows) {
      if (row.cursor !== last + 1n) throw new LedgerError(410, 'invalid_cursor');
      last = row.cursor;
    }
    if (last < profile.cursor && rows.length < limit) throw new LedgerError(410, 'invalid_cursor');
    return { cursor: String(last), has_more: last < profile.cursor, changes: rows.map(changeDto) };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client';
import { accountSettings } from '../db/schema';
import { execute } from './commands';
import { appendChange, LedgerError, type Reader, type Tx } from './core';

const label = z.string().min(1).max(64);
// Portable preferences only. The table rejects any other key as well.
export const settingValues = {
  theme: z.enum(['light', 'dark', 'system']), locale: label, first_day_of_week: z.int().min(0).max(6),
  date_format: label, number_format: label, show_cents: z.boolean(), show_expense_total: z.boolean(),
};
const update = z.strictObject({ operation_id: z.uuid(), value: z.unknown() });

const dto = (row: typeof accountSettings.$inferSelect) =>
  ({ id: row.key, version: String(row.version), value: row.value });

export const listSettings = async (db: Reader, owner: string) =>
  (await db.select().from(accountSettings).where(eq(accountSettings.userId, owner)).orderBy(accountSettings.key)).map(dto);

export async function writeSetting(tx: Tx, owner: string, key: string, value: unknown) {
  if (!Object.hasOwn(settingValues, key)) throw new LedgerError(404, 'not_found');
  const parsed = settingValues[key as keyof typeof settingValues].parse(value);
  const mine = and(eq(accountSettings.userId, owner), eq(accountSettings.key, key));
  const [prior] = await tx.select().from(accountSettings).where(mine);
  const [row] = prior
    ? await tx.update(accountSettings).set({ value: parsed, version: prior.version + 1n, updatedAt: new Date() })
      .where(mine).returning()
    : await tx.insert(accountSettings).values({ userId: owner, key, value: parsed }).returning();
  return dto(row);
}

// The last write wins. A preference is replaced whole, so there is nothing to merge.
export async function setSetting(db: Database, owner: string, key: string, input: unknown) {
  const { operation_id, value } = update.parse(input);
  const [change] = await execute(db, owner, operation_id, ['setting', key, value],
    async tx => { await appendChange(tx, owner, 'setting', await writeSetting(tx, owner, key, value)); });
  return change;
}

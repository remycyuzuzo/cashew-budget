import { randomUUID } from 'node:crypto';
import { and, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { recurrenceSchedules as schedules, transactions, user } from '../db/schema';
import { appendChange, lockOwner, type Row, type Tx, type Values } from './core';
import { deleteRecord, listRecords, saveRecord } from './entities';
import { deleteTransaction, saveTransaction, transactionDto } from './ledger';

// next_at is the due date of the newest generated entry. Once it passes, the
// following entry is added, so one upcoming entry is always visible.
const copied = [
  'title', 'note', 'wallet_id', 'category_id', 'subcategory_id', 'objective_id', 'amount', 'currency', 'income',
] as const;
const perRun = 100;
const spans = { day: [1, 1], week: [7, 7], month: [28, 31], year: [365, 366] } as const;

// Every due date counts from the start in the owner's time zone, so a schedule
// on the 31st uses shorter months' last day and then returns to the 31st.
// Returns missed dates up to now, then one upcoming date.
async function dueDates(tx: Tx, owner: string, schedule: Row, after: Date | null, now: Date) {
  const start = new Date(schedule.starts_at as string);
  const length = schedule.period_length as number;
  const [least, most] = spans[schedule.period_unit as keyof typeof spans];
  const days = (until: Date) => Math.max(0, (until.getTime() - start.getTime()) / 86_400_000);
  const from = after ?? start;
  const low = Math.max(0, Math.floor(days(from) / (most * length)) - 1);
  const high = Math.ceil(days(now > from ? now : from) / (least * length)) + 2;
  const step = `${length} ${schedule.period_unit}`;
  const floor = after?.toISOString() ?? null;
  const { rows } = await tx.execute<{ ms: string }>(sql`
    SELECT extract(epoch FROM dates.due) * 1000 AS ms FROM (
      SELECT (${start.toISOString()}::timestamptz AT TIME ZONE ${user.timezone} + n * ${step}::interval)
        AT TIME ZONE ${user.timezone} AS due
      FROM ${user}, generate_series(${low}::int, ${high}::int) AS n
      WHERE ${user.id} = ${owner}
    ) AS dates
    WHERE (${floor}::timestamptz IS NULL OR dates.due > ${floor}::timestamptz)
      AND (${schedule.ends_at}::timestamptz IS NULL OR dates.due <= ${schedule.ends_at}::timestamptz)
    ORDER BY dates.due LIMIT ${perRun}`);
  const dates = rows.map(row => new Date(Number(row.ms)));
  const upcoming = dates.findIndex(date => date > now);
  return upcoming < 0 ? dates : dates.slice(0, upcoming + 1);
}

async function generate(tx: Tx, owner: string, schedule: Row, dates: Date[]) {
  if (!dates.length) return;
  // A deleted entry still holds its due date, so it never comes back.
  const known = await tx.select({ due: transactions.originalDueAt }).from(transactions).where(and(
    eq(transactions.userId, owner), eq(transactions.recurrenceId, schedule.id), inArray(transactions.originalDueAt, dates),
  ));
  const taken = new Set(known.map(row => row.due!.getTime()));
  const values = Object.fromEntries(copied.map(key => [key, schedule[key]]));
  for (const due of dates) {
    if (taken.has(due.getTime())) continue;
    await appendChange(tx, owner, 'transaction', await saveTransaction(tx, owner, randomUUID(),
      { ...values, occurred_at: due.toISOString(), paid: false }, undefined, undefined,
      { recurrenceId: schedule.id, originalDueAt: due }));
  }
}

// Upcoming entries nobody has paid or skipped still follow their schedule.
const pending = async (tx: Tx, owner: string, id: string, now: Date) =>
  (await tx.select().from(transactions).where(and(
    eq(transactions.userId, owner), eq(transactions.recurrenceId, id), isNull(transactions.deletedAt),
    eq(transactions.paid, false), eq(transactions.skipped, false), gt(transactions.originalDueAt, now),
  ))).map(transactionDto);

export async function saveRecurrence(
  tx: Tx, owner: string, id: string, input: Values, prior?: Row, now = new Date(),
) {
  let schedule = await saveRecord(tx, owner, 'recurrence', id, input, prior, prior ? {} : { next_at: input.starts_at });
  // Resuming continues from today instead of filling in the paused time.
  const resumed = prior && !prior.active && new Date(prior.next_at as string) <= now;
  const dates = schedule.active && (!prior || resumed)
    ? await dueDates(tx, owner, schedule, prior ? now : null, now) : [];
  if (dates.length) {
    await tx.update(schedules).set({ nextAt: dates.at(-1) }).where(and(eq(schedules.userId, owner), eq(schedules.id, id)));
    [schedule] = await listRecords(tx, owner, 'recurrence', id);
  }
  await appendChange(tx, owner, 'recurrence', schedule);
  if (prior) {
    const edits = Object.fromEntries(copied.filter(key => prior[key] !== schedule[key]).map(key => [key, schedule[key]]));
    if (Object.keys(edits).length) {
      for (const entry of await pending(tx, owner, id, now)) {
        await appendChange(tx, owner, 'transaction', await saveTransaction(tx, owner, entry.id, edits, entry));
      }
    }
  }
  await generate(tx, owner, schedule, dates);
}

export async function deleteRecurrence(tx: Tx, owner: string, prior: Row, now = new Date()) {
  for (const entry of await pending(tx, owner, prior.id, now)) await deleteTransaction(tx, owner, entry);
  await deleteRecord(tx, owner, 'recurrence', prior);
}

// The server is the only writer of scheduled entries. Opening the app calls
// this, and the account lock makes simultaneous opens take turns.
export async function runDue(db: Database, owner: string, now = new Date()) {
  const due = and(eq(schedules.userId, owner), isNull(schedules.deletedAt), eq(schedules.active, true),
    lte(schedules.nextAt, now));
  const [waiting] = await db.select({ id: schedules.id }).from(schedules).where(due).limit(1);
  if (!waiting) return;
  await db.transaction(async tx => {
    await lockOwner(tx, owner);
    for (const row of await tx.select().from(schedules).where(due).orderBy(schedules.id)) {
      const [prior] = await listRecords(tx, owner, 'recurrence', row.id);
      const dates = await dueDates(tx, owner, prior, row.nextAt, now);
      // No dates left means the schedule has ended.
      await tx.update(schedules).set({
        version: row.version + 1n, ...(dates.length ? { nextAt: dates.at(-1) } : { active: false }),
      }).where(and(eq(schedules.userId, owner), eq(schedules.id, row.id)));
      const [schedule] = await listRecords(tx, owner, 'recurrence', row.id);
      await appendChange(tx, owner, 'recurrence', schedule);
      await generate(tx, owner, schedule, dates);
    }
  });
}

// Reading the budget must still work when a schedule cannot be processed.
export async function refreshDue(db: Database, owner: string) {
  try {
    await runDue(db, owner);
  } catch {
    console.error('Recurring entries failed');
  }
}

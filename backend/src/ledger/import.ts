import { randomUUID } from 'node:crypto';
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { Database } from '../db/client';
import {
  accountSettings, associatedTitles, budgetCategories, budgets, budgetTransactionExclusions, budgetWallets, categories,
  categoryBudgetLimits, categoryParents, deletionHistory, importBatches, importBatchRecords, objectives,
  recurrenceSchedules, scannerDrafts, transactions, transferPairs, user, wallets,
} from '../db/schema';
import { invalid, LedgerError, lockOwner, recordId, type Reader, type Tx } from './core';
import { correctionCategories, inUse } from './entities';
import { planImport, sourceSchema, sourceTables, stageRow, type Balance, type ImportPlan, type Issue, type SourceTable } from './import-plan';

const table = z.enum(sourceTables as [SourceTable, ...SourceTable[]]);
const startInput = z.strictObject({
  source_schema: z.literal(sourceSchema),
  // SHA-256 of the backup file. The same file always finds the same import.
  source_fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  counts: z.strictObject(Object.fromEntries(sourceTables.map(name => [name, z.int().min(0).max(200_000)])) as
    Record<SourceTable, z.ZodInt>),
});
const rowsInput = z.strictObject({ table, rows: z.array(z.unknown()).min(1).max(500) });
const excludeInput = z.strictObject({ table, source_ids: z.array(recordId).min(1).max(500) });

type Counts = Record<SourceTable, number>;
type Report = {
  ready: boolean; errors: number; warnings: number; issues: Issue[];
  tables: Record<SourceTable, { expected: number; received: number; excluded: number; imported: number; skipped: number }>;
  balances: Balance[];
};
type Stored = { expected: Counts; report?: Report };
type Batch = typeof importBatches.$inferSelect;

const shownIssues = 200;
const insertSize = 500;
const defaultWallet = '0';

const batchScope = (owner: string, id: string) => and(eq(importBatches.userId, owner), eq(importBatches.id, id));
const recordScope = (owner: string, id: string) =>
  and(eq(importBatchRecords.userId, owner), eq(importBatchRecords.batchId, id));

async function received(db: Reader, owner: string, id: string) {
  const rows = await db.select({ table: importBatchRecords.entity, total: count() }).from(importBatchRecords)
    .where(recordScope(owner, id)).groupBy(importBatchRecords.entity);
  const found = new Map(rows.map(row => [row.table, row.total]));
  return Object.fromEntries(sourceTables.map(name => [name, found.get(name) ?? 0])) as Counts;
}

async function describe(db: Reader, owner: string, batch: Batch) {
  const { expected, report } = batch.counts as Stored;
  return {
    id: batch.id, status: batch.status, source_schema: batch.sourceSchema, expected,
    received: await received(db, owner, batch.id), report: report ?? null,
    committed_at: batch.committedAt?.toISOString() ?? null,
  };
}

async function find(db: Reader, owner: string, id: string) {
  const [batch] = z.uuid().safeParse(id).success
    ? await db.select().from(importBatches).where(batchScope(owner, id)) : [];
  if (!batch) throw new LedgerError(404, 'not_found');
  return batch;
}

// Every step takes the account lock, so a batch never changes under another.
const locked = <T>(db: Database, owner: string, work: (tx: Tx) => Promise<T>) => db.transaction(async tx => {
  await lockOwner(tx, owner);
  return work(tx);
});

async function open(tx: Tx, owner: string, id: string) {
  const batch = await find(tx, owner, id);
  if (batch.status === 'committed') throw new LedgerError(409, 'import_committed');
  return batch;
}

async function setState(tx: Tx, owner: string, batch: Batch, status: 'staged' | 'validated', report?: Report) {
  const [row] = await tx.update(importBatches).set({ status, counts: { expected: (batch.counts as Stored).expected, report } })
    .where(batchScope(owner, batch.id)).returning();
  return describe(tx, owner, row);
}

export const getImport = async (db: Database, owner: string, id: string) => describe(db, owner, await find(db, owner, id));

// Starting again with the same backup resumes it, or returns the finished one.
export const startImport = (db: Database, owner: string, input: unknown) => locked(db, owner, async tx => {
  const { source_schema, source_fingerprint, counts } = startInput.parse(input);
  const [known] = await tx.select().from(importBatches)
    .where(and(eq(importBatches.userId, owner), eq(importBatches.sourceFingerprint, source_fingerprint)));
  const [batch] = known ? [known] : await tx.insert(importBatches).values({
    userId: owner, id: randomUUID(), sourceSchema: source_schema, sourceFingerprint: source_fingerprint,
    counts: { expected: counts },
  }).returning();
  return describe(tx, owner, batch);
});

// A chunk can be sent again at any time before activation.
export const stageRows = (db: Database, owner: string, id: string, input: unknown) => locked(db, owner, async tx => {
  const batch = await open(tx, owner, id);
  const chunk = rowsInput.parse(input);
  const staged = new Map(chunk.rows.map(row => stageRow(chunk.table, row)).map(row => [row.sourceId, row.payload]));
  if (staged.size !== chunk.rows.length) throw invalid();
  await tx.insert(importBatchRecords).values([...staged].map(([sourceId, payload]) =>
    ({ userId: owner, batchId: id, entity: chunk.table, sourceId, status: 'staged', payload })))
    .onConflictDoUpdate({
      target: [importBatchRecords.userId, importBatchRecords.batchId, importBatchRecords.entity, importBatchRecords.sourceId],
      set: { status: 'staged', payload: sql`excluded.payload` },
    });
  return setState(tx, owner, batch, 'staged');
});

// Lets the owner leave out a broken row instead of editing the backup.
export const excludeRows = (db: Database, owner: string, id: string, input: unknown) => locked(db, owner, async tx => {
  const batch = await open(tx, owner, id);
  const { table: entity, source_ids: sourceIds } = excludeInput.parse(input);
  const changed = await tx.update(importBatchRecords).set({ status: 'skipped' })
    .where(and(recordScope(owner, id), eq(importBatchRecords.entity, entity), inArray(importBatchRecords.sourceId, sourceIds)))
    .returning({ id: importBatchRecords.sourceId });
  if (changed.length !== new Set(sourceIds).size) throw new LedgerError(404, 'not_found');
  return setState(tx, owner, batch, 'staged');
});

async function examine(tx: Tx, owner: string, batch: Batch) {
  const rows = await tx.select({ table: importBatchRecords.entity, status: importBatchRecords.status,
    payload: importBatchRecords.payload, sourceId: importBatchRecords.sourceId }).from(importBatchRecords)
    .where(recordScope(owner, batch.id)).orderBy(importBatchRecords.entity, importBatchRecords.sourceId);
  const staged = rows.filter(row => row.status === 'staged') as { table: SourceTable; payload: unknown }[];
  const plan = planImport(staged, new Date());
  const { expected } = batch.counts as Stored;
  const issues = [...plan.issues, ...await conflicts(tx, owner, plan)];
  const tables = Object.fromEntries(sourceTables.map(name => {
    const mine = rows.filter(row => row.table === name);
    const excluded = mine.filter(row => row.status === 'skipped').length;
    const skipped = mine.filter(row => plan.skipped.has(`${name}/${row.sourceId}`)).length;
    if (mine.length !== expected[name]) issues.push({ level: 'error', table: name, source_id: '', code: 'incomplete' });
    return [name, { expected: expected[name], received: mine.length, excluded, skipped, imported: mine.length - excluded - skipped }];
  })) as Report['tables'];
  const errors = issues.filter(issue => issue.level === 'error');
  const warnings = issues.filter(issue => issue.level === 'warning');
  const report: Report = { ready: !errors.length, errors: errors.length, warnings: warnings.length,
    issues: [...errors, ...warnings].slice(0, shownIssues), tables, balances: plan.balances };
  return { plan, report };
}

// Imported records keep their IDs, so an ID already in use cannot be imported.
// The exceptions are the starter wallet and the correction categories, which
// every account may already have.
async function conflicts(tx: Tx, owner: string, { inserts }: ImportPlan) {
  const issues: Issue[] = [];
  const reported = new Set<string>();
  const shared = new Set<string>(Object.values(correctionCategories));
  // A schedule has no row of its own in the backup. The entry it came from does.
  const entries = new Map(inserts.transactions.filter(row => row.recurrenceId).map(row => [`${row.recurrenceId}/${+row.originalDueAt!}`, row.id]));
  const origin = new Map(inserts.recurrenceSchedules.map(row => [row.id, entries.get(`${row.id}/${+row.startsAt}`)!]));
  for (const [target, source, name] of [
    [wallets, inserts.wallets, 'wallets'], [categories, inserts.categories, 'categories'],
    [objectives, inserts.objectives, 'objectives'], [budgets, inserts.budgets, 'budgets'],
    [categoryBudgetLimits, inserts.categoryBudgetLimits, 'category_budget_limits'],
    [associatedTitles, inserts.associatedTitles, 'associated_titles'],
    [transactions, inserts.transactions, 'transactions'], [recurrenceSchedules, inserts.recurrenceSchedules, 'transactions'],
    [scannerDrafts, inserts.scannerDrafts, 'scanner_templates'],
  ] as [PgTable & { id: PgColumn; userId: PgColumn }, { id: string }[], SourceTable][]) {
    for (const { id } of await known(tx, owner, target, source.map(row => row.id))) {
      if (name === 'wallets' && id === defaultWallet) {
        const [used] = await tx.select({ id: transactions.id }).from(transactions)
          .where(and(eq(transactions.userId, owner), eq(transactions.walletId, id))).limit(1);
        if (used || await inUse(tx, owner, 'wallet', id)) issues.push({ level: 'error', table: name, source_id: id, code: 'wallet_in_use' });
      } else if (name !== 'categories' || !shared.has(id)) {
        const sourceId = target === recurrenceSchedules ? origin.get(id)! : id;
        if (reported.has(`${name}/${sourceId}`)) continue;
        reported.add(`${name}/${sourceId}`);
        issues.push({ level: 'error', table: name, source_id: sourceId, code: 'id_conflict' });
      }
    }
  }
  return issues;
}

async function known(tx: Tx, owner: string, target: PgTable & { id: PgColumn; userId: PgColumn }, ids: string[]) {
  const found: { id: string }[] = [];
  for (let start = 0; start < ids.length; start += 5000) {
    found.push(...await tx.select({ id: target.id }).from(target)
      .where(and(eq(target.userId, owner), inArray(target.id, ids.slice(start, start + 5000)))) as { id: string }[]);
  }
  return found;
}

// The dry run. It writes only the report.
export const validateImport = (db: Database, owner: string, id: string) => locked(db, owner, async tx => {
  const batch = await open(tx, owner, id);
  const { report } = await examine(tx, owner, batch);
  return setState(tx, owner, batch, report.ready ? 'validated' : 'staged', report);
});

export const cancelImport = (db: Database, owner: string, id: string) => locked(db, owner, async tx => {
  await open(tx, owner, id);
  await tx.delete(importBatches).where(batchScope(owner, id));
});

// Everything becomes visible in one commit, or nothing does. Repeating the call
// returns the finished import.
export const activateImport = (db: Database, owner: string, id: string) => locked(db, owner, async tx => {
  const batch = await find(tx, owner, id);
  if (batch.status === 'committed') return describe(tx, owner, batch);
  if (batch.status !== 'validated') throw new LedgerError(409, 'not_validated');
  // The account may have changed since the dry run.
  const { plan, report } = await examine(tx, owner, batch);
  if (!report.ready) throw new LedgerError(409, 'not_validated');
  await insertPlan(tx, owner, plan);

  const done = recordScope(owner, id);
  for (const name of sourceTables) {
    const skipped = [...plan.skipped].filter(key => key.startsWith(name + '/')).map(key => key.slice(name.length + 1));
    const mine = and(done, eq(importBatchRecords.entity, name), eq(importBatchRecords.status, 'staged'));
    for (let start = 0; start < skipped.length; start += insertSize) {
      await tx.update(importBatchRecords).set({ status: 'skipped' })
        .where(and(mine, inArray(importBatchRecords.sourceId, skipped.slice(start, start + insertSize))));
    }
    await tx.update(importBatchRecords).set({ status: 'imported', targetId: sql`${importBatchRecords.sourceId}` }).where(mine);
  }
  await tx.update(importBatchRecords).set({ payload: null }).where(done);
  // One revision without a change record makes every client fetch a fresh
  // snapshot instead of paging through the whole import.
  await tx.update(user).set({ cursor: sql`${user.cursor} + 1` }).where(eq(user.id, owner));
  const [row] = await tx.update(importBatches).set({ status: 'committed', committedAt: new Date(),
    counts: { expected: (batch.counts as Stored).expected, report } }).where(batchScope(owner, id)).returning();
  return describe(tx, owner, row);
});

async function insertPlan(tx: Tx, owner: string, { inserts }: ImportPlan) {
  const [starter] = await tx.select().from(wallets).where(and(eq(wallets.userId, owner), eq(wallets.id, defaultWallet)));
  const replacement = starter && inserts.wallets.find(row => row.id === defaultWallet);
  if (replacement) {
    await tx.update(wallets).set({ ...replacement, deletedAt: null, version: starter.version + 1n })
      .where(and(eq(wallets.userId, owner), eq(wallets.id, defaultWallet)));
  }
  const add = async (target: PgTable, rows: object[]) => {
    for (let start = 0; start < rows.length; start += insertSize) {
      await tx.insert(target).values(rows.slice(start, start + insertSize).map(row => ({ ...row, userId: owner })));
    }
  };
  await add(wallets, inserts.wallets.filter(row => row !== replacement));
  const present = new Set((await known(tx, owner, categories, Object.values(correctionCategories))).map(row => row.id));
  await add(categories, inserts.categories.filter(row => !present.has(row.id)));
  await add(categoryParents, inserts.categoryParents.filter(row => !present.has(row.categoryId)));
  await add(objectives, inserts.objectives);
  await add(budgets, inserts.budgets);
  await add(budgetWallets, inserts.budgetWallets);
  await add(budgetCategories, inserts.budgetCategories);
  await add(categoryBudgetLimits, inserts.categoryBudgetLimits);
  await add(associatedTitles, inserts.associatedTitles);
  await add(recurrenceSchedules, inserts.recurrenceSchedules);
  await add(transferPairs, inserts.transferPairs);
  await add(transactions, inserts.transactions);
  await add(budgetTransactionExclusions, inserts.budgetTransactionExclusions);
  await add(scannerDrafts, inserts.scannerDrafts);
  if (inserts.accountSettings.length) {
    // Preferences already chosen here win over the backup.
    await tx.insert(accountSettings).values(inserts.accountSettings.map(row => ({ ...row, userId: owner }))).onConflictDoNothing();
  }
  for (let start = 0; start < inserts.deletionHistory.length; start += insertSize) {
    await tx.insert(deletionHistory).values(inserts.deletionHistory.slice(start, start + insertSize)
      .map(row => ({ ...row, userId: owner }))).onConflictDoNothing();
  }
}

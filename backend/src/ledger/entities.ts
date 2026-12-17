import { and, eq, getTableColumns, gt, inArray, isNull, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  associatedTitles, budgetCategories, budgets, budgetTransactionExclusions, budgetWallets, categories,
  categoryBudgetLimits, categoryParents, objectives, recurrenceSchedules, scannerDrafts, smsDevices, transactions, wallets,
} from '../db/schema';
import {
  appendChange, currency, instant, invalid, isZero, LedgerError, money, name, positiveMoney, recordId, wholeFrancs,
  type Reader, type Row, type Tx, type Values,
} from './core';

export const resources = {
  wallets: 'wallet', categories: 'category', transactions: 'transaction', objectives: 'objective',
  budgets: 'budget', 'category-limits': 'category_limit', 'associated-titles': 'associated_title',
  recurrences: 'recurrence', 'scanner-drafts': 'scanner_draft',
} as const;
export type Resource = keyof typeof resources;
export type Entity = (typeof resources)[Resource];
export type RecordEntity = Exclude<Entity, 'transaction'>;

// Balance corrections and transfers keep Cashew's reserved category 0. Hosted
// categories have one direction, so incoming corrections need their own row.
export const correctionCategories = { expense: '0', income: '0-income' } as const;
const reserved = new Set<string>(Object.values(correctionCategories));

// Every account-owned table shares these columns, so one type covers them all.
type Table = typeof wallets;
type Links = {
  read(db: Reader, owner: string, id?: string): Promise<Map<string, Values>>;
  write(tx: Tx, owner: string, id: string, draft: Values, prior?: Row): Promise<void>;
};
type Spec = {
  table: Table;
  // Without a draft the record is read-only apart from deletion.
  draft?: z.ZodObject;
  fixed?: string[];
  refs?: Record<string, RecordEntity | 'transaction'>;
  links?: Links;
  usedBy?: [PgTable, PgColumn][];
  cascade?: [RecordEntity, PgColumn][];
  // For rows whose unique key must be free again after deletion.
  hardDelete?: boolean;
};

const look = { colour: z.string().max(32).nullish(), icon_name: z.string().max(120).nullish() };
const emoji = z.string().max(120).nullish();
const position = z.int().min(0).max(1_000_000).optional();
const flag = z.boolean().optional();
const ids = (max: number) => z.array(recordId).max(max)
  .refine(list => new Set(list).size === list.length).default([]);
const period = {
  period_unit: z.enum(['day', 'week', 'month', 'year']),
  period_length: z.int().min(1).max(1000),
};
const budgetFilters = z.partialRecord(z.enum([
  'added_to_other_budget', 'shared_to_other_budget', 'include_income', 'include_debt_and_credit',
  'added_to_objective', 'default', 'include_balance_correction',
]), z.boolean());

const parentLinks: Links = {
  async read(db, owner, id) {
    const rows = await db.select().from(categoryParents).where(scope(categoryParents, owner, categoryParents.categoryId, id));
    return new Map(rows.map(row => [row.categoryId, { parent_category_id: row.parentCategoryId }]));
  },
  async write(tx, owner, id, draft, prior) {
    const parent = draft.parent_category_id as string | null;
    if (parent === (prior?.parent_category_id ?? null)) return;
    // Transactions store both levels, so moving a used subcategory would leave
    // them pointing at the wrong parent.
    if (await isUsed(tx, owner, id, [[transactions, transactions.subcategoryId],
      [recurrenceSchedules, recurrenceSchedules.subcategoryId]])) throw new LedgerError(409, 'in_use');
    await tx.delete(categoryParents).where(scope(categoryParents, owner, categoryParents.categoryId, id));
    if (parent === null) return;
    const nested = await isUsed(tx, owner, id, [[categoryParents, categoryParents.parentCategoryId]])
      || await isUsed(tx, owner, parent, [[categoryParents, categoryParents.categoryId]]);
    if (nested || parent === id) throw invalid();
    await tx.insert(categoryParents).values({
      userId: owner, categoryId: id, parentCategoryId: parent, income: draft.income as boolean,
    });
  },
};

const budgetLinks: Links = {
  async read(db, owner, id) {
    const [walletRows, categoryRows, excluded] = [
      await db.select().from(budgetWallets).where(scope(budgetWallets, owner, budgetWallets.budgetId, id))
        .orderBy(budgetWallets.walletId),
      await db.select().from(budgetCategories).where(scope(budgetCategories, owner, budgetCategories.budgetId, id))
        .orderBy(budgetCategories.categoryId),
      await db.select().from(budgetTransactionExclusions)
        .where(scope(budgetTransactionExclusions, owner, budgetTransactionExclusions.budgetId, id))
        .orderBy(budgetTransactionExclusions.transactionId),
    ];
    const found = new Map<string, Record<string, string[]>>();
    const add = (budget: string, key: string, value: string) => {
      if (!found.has(budget)) found.set(budget, {});
      (found.get(budget)![key] ??= []).push(value);
    };
    for (const row of walletRows) add(row.budgetId, 'wallet_ids', row.walletId);
    for (const row of categoryRows) add(row.budgetId, row.excluded ? 'excluded_category_ids' : 'category_ids', row.categoryId);
    for (const row of excluded) add(row.budgetId, 'excluded_transaction_ids', row.transactionId);
    return found;
  },
  async write(tx, owner, id, draft) {
    const key = { userId: owner, budgetId: id };
    const list = (field: string) => (draft[field] ?? []) as string[];
    for (const [table, column] of [[budgetWallets, budgetWallets.budgetId], [budgetCategories, budgetCategories.budgetId],
      [budgetTransactionExclusions, budgetTransactionExclusions.budgetId]] as const) {
      await tx.delete(table).where(scope(table, owner, column, id));
    }
    const walletIds = list('wallet_ids'), excluded = list('excluded_transaction_ids');
    const categoryIds = [...list('category_ids').map(categoryId => ({ categoryId, excluded: false })),
      ...list('excluded_category_ids').map(categoryId => ({ categoryId, excluded: true }))];
    if (walletIds.length) await tx.insert(budgetWallets).values(walletIds.map(walletId =>
      ({ ...key, walletId, currency: draft.currency as string })));
    if (categoryIds.length) await tx.insert(budgetCategories).values(categoryIds.map(row =>
      ({ ...key, ...row, income: draft.income as boolean })));
    if (excluded.length) await tx.insert(budgetTransactionExclusions).values(excluded.map(transactionId =>
      ({ ...key, transactionId })));
  },
};

const specs: Record<RecordEntity, Spec> = {
  wallet: {
    table: wallets,
    draft: z.strictObject({
      name, currency, ...look, position, currency_format: z.string().max(32).nullish(),
      decimals: z.int().min(0).max(2).optional(),
    }),
    fixed: ['currency'],
    usedBy: [[transactions, transactions.walletId], [objectives, objectives.walletId], [budgets, budgets.walletId],
      [budgetWallets, budgetWallets.walletId], [categoryBudgetLimits, categoryBudgetLimits.walletId],
      [recurrenceSchedules, recurrenceSchedules.walletId], [scannerDrafts, scannerDrafts.walletId]],
  },
  category: {
    table: categories as unknown as Table,
    draft: z.strictObject({
      name, income: z.boolean(), ...look, emoji_icon_name: emoji, position,
      parent_category_id: recordId.nullable().default(null),
    }),
    fixed: ['income'],
    refs: { parent_category_id: 'category' },
    links: parentLinks,
    usedBy: [[transactions, transactions.categoryId], [transactions, transactions.subcategoryId],
      [recurrenceSchedules, recurrenceSchedules.categoryId], [recurrenceSchedules, recurrenceSchedules.subcategoryId],
      [categoryParents, categoryParents.parentCategoryId], [budgetCategories, budgetCategories.categoryId],
      [scannerDrafts, scannerDrafts.categoryId]],
    cascade: [['associated_title', associatedTitles.categoryId], ['category_limit', categoryBudgetLimits.categoryId]],
  },
  objective: {
    table: objectives as unknown as Table,
    draft: z.strictObject({
      type: z.enum(['goal', 'loan', 'savings']), name, target_amount: money.refine(v => !v.startsWith('-')), currency, wallet_id: recordId,
      income: flag, ...look, emoji_icon_name: emoji, position, pinned: flag, archived: flag, end_at: instant.nullish(),
      // Zero is a loan without a fixed total.
    }).refine(v => v.type === 'loan' || !isZero(v.target_amount)),
    fixed: ['type'],
    refs: { wallet_id: 'wallet' },
    usedBy: [[transactions, transactions.objectiveId], [transactions, transactions.objectiveLoanId],
      [recurrenceSchedules, recurrenceSchedules.objectiveId]],
  },
  budget: {
    table: budgets as unknown as Table,
    draft: z.strictObject({
      name, amount: positiveMoney, currency, wallet_id: recordId, income: z.boolean().default(false),
      start_at: instant, end_at: instant, archived: flag, pinned: flag, position, colour: look.colour,
      added_transactions_only: flag, absolute_limit: flag, filters: budgetFilters.optional(),
      period_unit: period.period_unit.nullish(), period_length: period.period_length.nullish(),
      wallet_ids: ids(100), category_ids: ids(200), excluded_category_ids: ids(200), excluded_transaction_ids: ids(500),
    }).refine(v => Date.parse(v.end_at) >= Date.parse(v.start_at))
      .refine(v => (v.period_unit == null) === (v.period_length == null))
      .refine(v => !v.category_ids.some(id => v.excluded_category_ids.includes(id))),
    // Category limits copy both values from the budget.
    fixed: ['currency', 'income'],
    refs: { wallet_id: 'wallet', wallet_ids: 'wallet', category_ids: 'category', excluded_category_ids: 'category',
      excluded_transaction_ids: 'transaction' },
    links: budgetLinks,
    usedBy: [[transactions, transactions.budgetId]],
    cascade: [['category_limit', categoryBudgetLimits.budgetId]],
  },
  category_limit: {
    table: categoryBudgetLimits as unknown as Table,
    draft: z.strictObject({
      budget_id: recordId, category_id: recordId, wallet_id: recordId, amount: money.refine(v => !v.startsWith('-')),
    }),
    fixed: ['budget_id', 'category_id', 'wallet_id'],
    refs: { budget_id: 'budget', category_id: 'category', wallet_id: 'wallet' },
    hardDelete: true,
  },
  associated_title: {
    table: associatedTitles as unknown as Table,
    draft: z.strictObject({ category_id: recordId, title: name, position, exact_match: flag }),
    refs: { category_id: 'category' },
  },
  // Create and change these through recurring.ts, which also owns next_at.
  recurrence: {
    table: recurrenceSchedules as unknown as Table,
    draft: z.strictObject({
      title: z.string().trim().max(250), note: z.string().max(500).optional(), wallet_id: recordId, category_id: recordId,
      subcategory_id: recordId.nullish(), objective_id: recordId.nullish(), amount: money, currency, income: z.boolean(),
      kind: z.enum(['repetitive', 'subscription']).optional(), ...period,
      starts_at: instant, ends_at: instant.nullish(), active: flag,
    }).refine(v => !isZero(v.amount) && v.income !== v.amount.startsWith('-'))
      .refine(v => !v.ends_at || Date.parse(v.ends_at) >= Date.parse(v.starts_at)),
    // Occurrences are keyed by due date, so the timing cannot move under them.
    fixed: ['starts_at', 'period_unit', 'period_length', 'currency', 'income'],
    refs: { wallet_id: 'wallet', category_id: 'category', subcategory_id: 'category', objective_id: 'objective' },
  },
  scanner_draft: { table: scannerDrafts as unknown as Table },
};

const scope = (table: PgTable, owner: string, column: PgColumn, id?: string) => {
  const { userId } = getTableColumns(table) as Record<string, PgColumn>;
  return and(eq(userId, owner), id === undefined ? undefined : eq(column, id));
};
const alive = (table: Table, owner: string, extra?: SQL) =>
  and(eq(table.userId, owner), isNull(table.deletedAt), extra);

export const inUse = (tx: Tx, owner: string, entity: RecordEntity, id: string) =>
  isUsed(tx, owner, id, specs[entity].usedBy);

async function isUsed(tx: Tx, owner: string, id: string, usedBy: [PgTable, PgColumn][] = []) {
  for (const [table, column] of usedBy) {
    const { deletedAt } = getTableColumns(table) as Record<string, PgColumn | undefined>;
    const [row] = await tx.select({ id: column }).from(table)
      .where(and(scope(table, owner, column, id), deletedAt && isNull(deletedAt))).limit(1);
    if (row) return true;
  }
  return false;
}

const hidden = new Set(['userId', 'createdAt', 'updatedAt', 'deletedAt']);
const columnsOf = (table: PgTable) => Object.entries(getTableColumns(table)).filter(([key]) => !hidden.has(key));
const wire = (value: unknown) =>
  typeof value === 'bigint' ? String(value) : value instanceof Date ? value.toISOString() : value;

// The same instant can arrive with another offset.
const canonical = (value: unknown) =>
  instant.safeParse(value).success ? new Date(value as string).toISOString() : value;

// Records use the database column names, with exact decimals and revisions as
// strings and instants in UTC.
export const recordDto = (table: PgTable, row: Values) =>
  Object.fromEntries(columnsOf(table).map(([key, column]) => [column.name, wire(row[key])])) as Row;

function columnValues(table: PgTable, values: Values) {
  return Object.fromEntries(columnsOf(table).filter(([, column]) => values[column.name] !== undefined)
    .map(([key, column]) => {
      const value = values[column.name];
      return [key, column.dataType === 'date' && typeof value === 'string' ? new Date(value) : value];
    }));
}

const noLinks: Partial<Record<RecordEntity, Values>> = {
  category: { parent_category_id: null },
  budget: { wallet_ids: [], category_ids: [], excluded_category_ids: [], excluded_transaction_ids: [] },
};

export async function listRecords(db: Reader, owner: string, entity: RecordEntity, id?: string): Promise<Row[]> {
  const { table, links } = specs[entity];
  const rows = await db.select().from(table)
    .where(alive(table, owner, id === undefined ? undefined : eq(table.id, id))).orderBy(table.id);
  const extra = rows.length ? await links?.read(db, owner, id) : undefined;
  return rows.map(row => ({ ...recordDto(table, row), ...noLinks[entity], ...extra?.get(row.id) }));
}

// Loads live records the caller wants to point at. Anything missing, deleted or
// owned by someone else is the same invalid input.
export async function referenced(tx: Tx, owner: string, entity: Entity, wanted: string[]) {
  const table = entity === 'transaction' ? transactions as unknown as Table : specs[entity].table;
  const rows = await tx.select().from(table).where(alive(table, owner, inArray(table.id, wanted)));
  if (rows.length !== wanted.length) throw invalid();
  return rows as Values[];
}

export async function checkSubcategory(tx: Tx, owner: string, id: unknown, parent: unknown) {
  if (id == null) return;
  const link = (await parentLinks.read(tx, owner, id as string)).get(id as string);
  if (!link || link.parent_category_id !== parent) throw invalid();
}

// Call with the owner's row locked. The caller records the change. `extra` holds
// columns that only the server may set.
export async function saveRecord(
  tx: Tx, owner: string, entity: RecordEntity, id: string, input: Values, prior?: Row, extra: Values = {},
): Promise<Row> {
  const { table, draft: schema, fixed = [], refs = {}, links } = specs[entity];
  if (!schema) throw invalid();
  const previous = prior && Object.fromEntries(Object.keys(schema.shape).map(key => [key, prior[key]]));
  const draft: Values = schema.parse({ ...previous, ...input });
  if (prior && fixed.some(key => canonical(draft[key]) !== prior[key])) throw invalid();

  // Currency and direction must agree across a record and what it points at.
  const shared: Values = { currency: draft.currency, income: draft.income };
  for (const [key, target] of Object.entries(refs)) {
    const value = draft[key];
    const listed = Array.isArray(value) ? value as string[] : value == null ? [] : [value as string];
    // A transaction can be deleted while a budget still excludes it. Entries
    // already saved must not block later edits.
    const kept = target === 'transaction' ? (prior?.[key] ?? []) as string[] : [];
    const wanted = listed.filter(item => !kept.includes(item));
    if (!wanted.length) continue;
    for (const row of await referenced(tx, owner, target, wanted)) {
      if (target === 'transaction' || target === 'objective') continue;
      if (row.currency !== undefined && (shared.currency ??= row.currency) !== row.currency) throw invalid();
      if (row.income !== undefined && (shared.income ??= row.income) !== row.income) throw invalid();
    }
  }
  if (!wholeFrancs(shared.currency, draft.amount) || !wholeFrancs(shared.currency, draft.target_amount)) throw invalid();
  if ('subcategory_id' in draft) await checkSubcategory(tx, owner, draft.subcategory_id, draft.category_id);

  const values = columnValues(table, { ...shared, ...draft, ...extra }) as typeof table.$inferInsert;
  if (prior) {
    await tx.update(table).set({ ...values, version: BigInt(prior.version) + 1n })
      .where(alive(table, owner, eq(table.id, id)));
  } else {
    await tx.insert(table).values({ ...values, userId: owner, id });
  }
  await links?.write(tx, owner, id, draft, prior);
  return (await listRecords(tx, owner, entity, id))[0];
}

// Records a deletion marker for each dependent before its parent.
export async function deleteRecord(tx: Tx, owner: string, entity: RecordEntity, prior: Row) {
  const { table, cascade = [], links, hardDelete } = specs[entity];
  if (entity === 'category' && reserved.has(prior.id)) throw new LedgerError(409, 'reserved');
  if (await inUse(tx, owner, entity, prior.id)) throw new LedgerError(409, 'in_use');
  if (entity === 'wallet') {
    // A working phone posts to this wallet. Not part of inUse, so connecting a
    // phone first never stops an import from replacing the starter wallet.
    const [phone] = await tx.select({ id: smsDevices.id }).from(smsDevices).where(and(eq(smsDevices.userId, owner),
      eq(smsDevices.walletId, prior.id), isNull(smsDevices.revokedAt), gt(smsDevices.expiresAt, new Date()))).limit(1);
    if (phone) throw new LedgerError(409, 'in_use');
  }
  for (const [child, column] of cascade) {
    const dependents = await tx.select({ id: specs[child].table.id }).from(specs[child].table)
      .where(alive(specs[child].table, owner, eq(column, prior.id)));
    for (const { id } of dependents) {
      await deleteRecord(tx, owner, child, (await listRecords(tx, owner, child, id))[0]);
    }
  }
  if (links) await links.write(tx, owner, prior.id, { parent_category_id: null }, prior);
  const version = BigInt(prior.version) + 1n;
  const target = alive(table, owner, eq(table.id, prior.id));
  if (hardDelete) await tx.delete(table).where(target);
  else await tx.update(table).set({ deletedAt: new Date(), version }).where(target);
  await appendChange(tx, owner, entity, { ...prior, version: String(version) }, true);
}

export async function correctionCategory(tx: Tx, owner: string, income: boolean) {
  const id = correctionCategories[income ? 'income' : 'expense'];
  if (!(await listRecords(tx, owner, 'category', id)).length) {
    const row = await saveRecord(tx, owner, 'category', id, { name: 'Balance Correction', income });
    await appendChange(tx, owner, 'category', row);
  }
  return id;
}

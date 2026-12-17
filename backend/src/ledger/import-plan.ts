import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  accountSettings, associatedTitles, budgetCategories, budgets, budgetTransactionExclusions, budgetWallets, categories,
  categoryBudgetLimits, categoryParents, deletionHistory, objectives, recurrenceSchedules, scannerDrafts, transactions,
  transferPairs, wallets,
} from '../db/schema';
import { currency as currencyCode, recordId } from './core';
import { correctionCategories } from './entities';
import { settingValues } from './settings';

// Rows arrive as SQLite stores them in a schema 46 backup: snake_case columns,
// 0 or 1 for booleans, unix seconds for dates and JSON text for lists.
export const sourceSchema = 46;
const text = z.string().max(10_000);
const id = recordId;
const link = id.nullish().transform(value => value ?? null);
const bool = z.union([z.boolean(), z.literal(0), z.literal(1)]).nullish().transform(Boolean);
const integer = z.int().nullish().transform(value => value ?? null);
const order = z.int().nullish().transform(value => Math.min(Math.max(value ?? 0, 0), 1_000_000));
const seconds = z.int().min(-62_135_596_800).max(253_402_300_799);
const date = seconds;
const optionalDate = seconds.nullish().transform(value => value ?? null);
const look = { colour: text.nullish(), icon_name: text.nullish() };
const list = <T extends z.ZodType>(item: T) => z.string().nullish().transform((value, context) => {
  if (!value) return null;
  try {
    const parsed = z.array(item).safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* reported below */ }
  context.addIssue({ code: 'custom', message: 'Invalid list' });
  return z.NEVER;
});
const ids = list(z.coerce.string());

const shapes = {
  wallets: z.object({ wallet_pk: id, name: text, ...look, order, currency: text.nullish(), currency_format: text.nullish(),
    decimals: integer }),
  categories: z.object({ category_pk: id, name: text, ...look, emoji_icon_name: text.nullish(), order, income: bool,
    main_category_pk: link }),
  objectives: z.object({ objective_pk: id, type: z.int(), name: text, amount: z.number(), order, ...look,
    emoji_icon_name: text.nullish(), end_date: optionalDate, income: bool, pinned: bool, archived: bool, wallet_fk: id }),
  budgets: z.object({ budget_pk: id, name: text, amount: z.number(), colour: text.nullish(), start_date: date, end_date: date,
    wallet_fks: ids, category_fks: ids, category_fks_exclude: ids, income: bool, archived: bool,
    added_transactions_only: bool, period_length: integer, reoccurrence: integer, pinned: bool, order, wallet_fk: id,
    budget_transaction_filters: list(z.int()), is_absolute_spending_limit: bool }),
  category_budget_limits: z.object({ category_limit_pk: id, category_fk: id, budget_fk: id, amount: z.number(), wallet_fk: id }),
  associated_titles: z.object({ associated_title_pk: id, category_fk: id, title: text, order, is_exact_match: bool }),
  transactions: z.object({ transaction_pk: id, paired_transaction_fk: link, name: text, amount: z.number(), note: text,
    category_fk: id, sub_category_fk: link, wallet_fk: id, date_created: date, original_date_due: optionalDate,
    period_length: integer, reoccurrence: integer, end_date: optionalDate, type: integer, paid: bool,
    created_another_future_transaction: bool, skip_paid: bool, shared_reference_budget_pk: link, objective_fk: link,
    objective_loan_fk: link, budget_fks_exclude: ids }),
  app_settings: z.object({ settings_pk: z.int(), settings_json: z.string().max(200_000) }),
  scanner_templates: z.object({ scanner_template_pk: id, template_name: text, contains: text, title_transaction_before: text,
    title_transaction_after: text, amount_transaction_before: text, amount_transaction_after: text,
    default_category_fk: id, wallet_fk: id, ignore: bool }),
  delete_logs: z.object({ delete_log_pk: id, entry_pk: id, type: z.int(), date_time_modified: date }),
} as const;
export type SourceTable = keyof typeof shapes;
export const sourceTables = Object.keys(shapes) as SourceTable[];
type Source<T extends SourceTable> = z.output<(typeof shapes)[T]>;
const keys = {
  wallets: 'wallet_pk', categories: 'category_pk', objectives: 'objective_pk', budgets: 'budget_pk',
  category_budget_limits: 'category_limit_pk', associated_titles: 'associated_title_pk', transactions: 'transaction_pk',
  app_settings: 'settings_pk', scanner_templates: 'scanner_template_pk', delete_logs: 'delete_log_pk',
} as const;

// Validates one row and keeps only the columns the import uses. Preferences are
// cut to the portable ones here, so secrets in them are never stored.
export function stageRow(table: SourceTable, input: unknown) {
  const raw = z.record(z.string(), z.unknown()).parse(input);
  const parsed = shapes[table].parse(raw) as Record<string, unknown>;
  const sourceId = String(parsed[keys[table]]);
  if (table === 'app_settings') return { sourceId, payload: { settings_pk: parsed.settings_pk, ...portable(parsed.settings_json as string) } };
  return { sourceId, payload: Object.fromEntries(Object.keys(parsed).map(key => [key, raw[key]])) };
}

function portable(json: string) {
  let all: Record<string, unknown>;
  try { all = z.record(z.string(), z.unknown()).parse(JSON.parse(json)); } catch { return { settings: {} }; }
  const candidates = {
    theme: all.theme === 'black' ? 'dark' : all.theme,
    locale: all.locale === 'System' ? undefined : all.locale,
    first_day_of_week: all.firstDayOfWeek,
  };
  return { settings: Object.fromEntries(Object.entries(candidates)
    .filter(([key, value]) => settingValues[key as keyof typeof candidates].safeParse(value).success)) };
}

export type Issue = { level: 'error' | 'warning'; table: SourceTable; source_id: string; code: string };
type Insert<T extends { $inferInsert: object }> = Omit<T['$inferInsert'], 'userId'>;
type Sums = { source: number; target: bigint };
export type Balance = {
  wallet_id: string; currency: string; matches: boolean;
  paid: { source: string; target: string }; upcoming: { source: string; target: string };
};

const cut = (value: string, length: number) => value.trim().slice(0, length);
const short = (value: string | null | undefined, length: number) => value && value.length <= length ? value : null;
const at = (value: number) => new Date(value * 1000);
const digits = (currency: string) => currency === 'RWF' ? 0 : 2;
const units = ['custom', 'day', 'week', 'month', 'year'] as const;
const filterNames = ['added_to_other_budget', 'shared_to_other_budget', 'include_income', 'include_debt_and_credit',
  'added_to_objective', 'default', 'include_balance_correction'] as const;
const deletedEntities = ['wallet', 'category', 'budget', 'category_limit', 'transaction', 'associated_title', 'scanner_draft', 'objective'];
const deletedTables: SourceTable[] = ['wallets', 'categories', 'budgets', 'category_budget_limits', 'transactions', 'associated_titles',
  'scanner_templates', 'objectives'];
const uuid = (value: string) => {
  if (z.uuid().safeParse(value).success) return value;
  const hex = createHash('sha256').update(value).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

// Turns staged rows into hosted ones without touching the database. An error
// blocks activation. A warning says what will be left out or changed.
export function planImport(staged: { table: SourceTable; payload: unknown }[], now: Date) {
  const issues: Issue[] = [];
  const skipped = new Set<string>();
  const report = (level: Issue['level'], table: SourceTable, source_id: string, code: string) =>
    void issues.push({ level, table, source_id, code });
  const skip = (table: SourceTable, sourceId: string, code: string) => {
    report('warning', table, sourceId, code);
    skipped.add(`${table}/${sourceId}`);
  };
  const rows = <T extends SourceTable>(table: T): Map<string, Source<T>> => new Map(
    staged.filter(row => row.table === table && table !== 'app_settings').map(row => {
      const value = shapes[table].parse(row.payload) as Source<T>;
      return [String((value as Record<string, unknown>)[keys[table]]), value];
    }));
  const inserts = {
    wallets: [] as Insert<typeof wallets>[], categories: [] as Insert<typeof categories>[],
    categoryParents: [] as Insert<typeof categoryParents>[], objectives: [] as Insert<typeof objectives>[],
    budgets: [] as Insert<typeof budgets>[], budgetWallets: [] as Insert<typeof budgetWallets>[],
    budgetCategories: [] as Insert<typeof budgetCategories>[], categoryBudgetLimits: [] as Insert<typeof categoryBudgetLimits>[],
    associatedTitles: [] as Insert<typeof associatedTitles>[], recurrenceSchedules: [] as Insert<typeof recurrenceSchedules>[],
    transferPairs: [] as Insert<typeof transferPairs>[], transactions: [] as Insert<typeof transactions>[],
    budgetTransactionExclusions: [] as Insert<typeof budgetTransactionExclusions>[],
    scannerDrafts: [] as Insert<typeof scannerDrafts>[], accountSettings: [] as Insert<typeof accountSettings>[],
    deletionHistory: [] as Insert<typeof deletionHistory>[],
  };

  // SQLite stored floating point. Noise is dropped silently, real precision the
  // currency cannot hold is reported.
  const exact = (table: SourceTable, sourceId: string, value: number, currency: string) => {
    if (!Number.isFinite(value) || Math.abs(value) >= 1e15) {
      report('error', table, sourceId, 'amount_out_of_range');
      return '0';
    }
    const result = Math.abs(value).toFixed(digits(currency));
    if (Math.abs(Math.abs(value) - Number(result)) > 1e-4) report('warning', table, sourceId, 'amount_rounded');
    return Number(result) === 0 ? '0' : (value < 0 ? '-' : '') + result;
  };
  const require = (found: unknown, table: SourceTable, sourceId: string) => {
    if (!found) report('error', table, sourceId, 'missing_reference');
    return Boolean(found);
  };

  const walletCurrency = new Map<string, string>();
  const totals = new Map<string, { paid: Sums; upcoming: Sums }>();
  const walletRows = rows('wallets');
  for (const [key, row] of walletRows) {
    const currency = currencyCode.safeParse(row.currency?.toUpperCase());
    if (!currency.success) { report('error', 'wallets', key, 'unsupported_currency'); continue; }
    walletCurrency.set(key, currency.data);
    totals.set(key, { paid: { source: 0, target: 0n }, upcoming: { source: 0, target: 0n } });
    inserts.wallets.push({ id: key, name: cut(row.name, 250) || 'Wallet', currency: currency.data, colour: short(row.colour, 32),
      iconName: short(row.icon_name, 120), position: row.order, currencyFormat: short(row.currency_format, 32),
      decimals: Math.min(Math.max(row.decimals ?? 2, 0), 2) });
  }
  // A wallet with an unusable currency is reported once, not once per entry.
  const currencyOf = (wallet: string, table: SourceTable, sourceId: string) => {
    require(walletRows.has(wallet), table, sourceId);
    return walletCurrency.get(wallet);
  };

  // Hosted categories have one direction. Cashew lets loans and corrections use
  // either, so the other direction gets a copy of the category.
  const categoryRows = rows('categories');
  const placed = new Set<string>();
  const directionOf = (key: string) => key === correctionCategories.expense ? false : categoryRows.get(key)!.income;
  const categoryId = (key: string, income: boolean) => {
    if (directionOf(key) === income) return key;
    return key === correctionCategories.expense ? correctionCategories.income : `${key}-${income ? 'income' : 'expense'}`;
  };
  const parentOf = (key: string) => {
    const parent = categoryRows.get(key)?.main_category_pk;
    return parent && parent !== key && !categoryRows.get(parent)?.main_category_pk ? parent : null;
  };
  const placeCategory = (key: string, income: boolean): string => {
    const target = categoryId(key, income);
    if (placed.has(target)) return target;
    placed.add(target);
    const row = categoryRows.get(key)!;
    if (target !== key) {
      if (target.length > 128 || categoryRows.has(target)) report('error', 'categories', key, 'id_conflict');
      else if (key !== correctionCategories.expense) report('warning', 'categories', key, 'category_copied_for_direction');
    }
    inserts.categories.push({ id: target, name: cut(row.name, 250) || 'Category', income, colour: short(row.colour, 32),
      iconName: short(row.icon_name, 120), emojiIconName: short(row.emoji_icon_name, 120), position: row.order });
    const parent = parentOf(key);
    if (parent) inserts.categoryParents.push({ categoryId: target, parentCategoryId: placeCategory(parent, income), income });
    return target;
  };
  for (const [key, row] of categoryRows) {
    if (row.main_category_pk && require(categoryRows.has(row.main_category_pk), 'categories', key) && !parentOf(key)) {
      report('warning', 'categories', key, 'nested_subcategory');
    }
    if (!row.main_category_pk || categoryRows.has(row.main_category_pk)) placeCategory(key, directionOf(key));
  }

  const objectiveRows = rows('objectives');
  const objectiveTypes = new Map<string, string>();
  for (const [key, row] of objectiveRows) {
    const currency = currencyOf(row.wallet_fk, 'objectives', key);
    if (!currency) continue;
    const type = row.type === 1 ? 'loan' : 'goal';
    // Cashew marks a loan without a fixed total with -1.
    const open = type === 'loan' && row.amount === -1;
    const targetAmount = open ? '0' : exact('objectives', key, Math.abs(row.amount), currency);
    if (targetAmount === '0' && type === 'goal') { report('error', 'objectives', key, 'invalid_amount'); continue; }
    objectiveTypes.set(key, type);
    inserts.objectives.push({ id: key, type, name: cut(row.name, 250) || 'Goal', targetAmount, currency, walletId: row.wallet_fk,
      income: row.income, position: row.order, colour: short(row.colour, 32), iconName: short(row.icon_name, 120),
      emojiIconName: short(row.emoji_icon_name, 120), pinned: row.pinned, archived: row.archived,
      endAt: row.end_date === null ? null : at(row.end_date) });
  }

  const budgetRows = rows('budgets');
  const budgetsById = new Map<string, { currency: string; income: boolean }>();
  for (const [key, row] of budgetRows) {
    const currency = currencyOf(row.wallet_fk, 'budgets', key);
    if (!currency) continue;
    const amount = exact('budgets', key, Math.abs(row.amount), currency);
    if (amount === '0') { skip('budgets', key, 'zero_amount'); continue; }
    const unit = units[row.reoccurrence ?? 0];
    const repeats = unit && unit !== 'custom' && row.period_length !== null && row.period_length > 0 && row.period_length <= 1000;
    budgetsById.set(key, { currency, income: row.income });
    inserts.budgets.push({ id: key, name: cut(row.name, 250) || 'Budget', amount, currency, walletId: row.wallet_fk, income: row.income,
      startAt: at(row.start_date), endAt: at(Math.max(row.start_date, row.end_date)), archived: row.archived, pinned: row.pinned,
      position: row.order, addedTransactionsOnly: row.added_transactions_only, absoluteLimit: row.is_absolute_spending_limit,
      periodUnit: repeats ? unit : null, periodLength: repeats ? row.period_length : null, colour: short(row.colour, 32),
      filters: row.budget_transaction_filters === null ? {} : Object.fromEntries(filterNames.map((name, index) =>
        [name, row.budget_transaction_filters!.includes(index)])) });
    for (const wallet of new Set(row.wallet_fks ?? [])) {
      if (walletCurrency.get(wallet) === currency) inserts.budgetWallets.push({ budgetId: key, walletId: wallet, currency });
      else report('warning', 'budgets', key, walletCurrency.has(wallet) ? 'budget_wallet_currency' : 'stale_reference');
    }
    const excluded = new Set(row.category_fks_exclude ?? []);
    for (const category of new Set([...excluded, ...row.category_fks ?? []])) {
      if (!categoryRows.has(category)) report('warning', 'budgets', key, 'stale_reference');
      else if (directionOf(category) !== row.income) report('warning', 'budgets', key, 'budget_category_direction');
      else inserts.budgetCategories.push({ budgetId: key, categoryId: category, income: row.income, excluded: excluded.has(category) });
    }
  }

  const limitScopes = new Set<string>();
  for (const [key, row] of rows('category_budget_limits')) {
    const currency = currencyOf(row.wallet_fk, 'category_budget_limits', key);
    if (!require(budgetRows.has(row.budget_fk) && categoryRows.has(row.category_fk), 'category_budget_limits', key) || !currency) continue;
    const budget = budgetsById.get(row.budget_fk);
    const unique = JSON.stringify([row.budget_fk, row.category_fk, row.wallet_fk]);
    const reason = !budget ? 'budget_skipped' : budget.currency !== currency ? 'limit_currency'
      : budget.income !== directionOf(row.category_fk) ? 'budget_category_direction' : limitScopes.has(unique) ? 'duplicate' : null;
    if (reason) { skip('category_budget_limits', key, reason); continue; }
    limitScopes.add(unique);
    inserts.categoryBudgetLimits.push({ id: key, budgetId: row.budget_fk, categoryId: row.category_fk, walletId: row.wallet_fk,
      amount: exact('category_budget_limits', key, Math.abs(row.amount), currency), currency, income: budget!.income });
  }

  const titles = new Set<string>();
  for (const [key, row] of rows('associated_titles')) {
    if (!require(categoryRows.has(row.category_fk), 'associated_titles', key)) continue;
    const title = cut(row.title, 250);
    const unique = JSON.stringify([row.category_fk, title.toLowerCase(), row.is_exact_match]);
    if (!title || titles.has(unique)) { skip('associated_titles', key, title ? 'duplicate' : 'empty_title'); continue; }
    titles.add(unique);
    inserts.associatedTitles.push({ id: key, categoryId: row.category_fk, income: directionOf(row.category_fk), title,
      position: row.order, exactMatch: row.is_exact_match });
  }

  planTransactions();

  for (const [key, row] of rows('scanner_templates')) {
    if (!require(categoryRows.has(row.default_category_fk), 'scanner_templates', key) ||
        !currencyOf(row.wallet_fk, 'scanner_templates', key)) continue;
    const { template_name: name, contains, title_transaction_before, title_transaction_after, amount_transaction_before,
      amount_transaction_after, ignore } = row;
    inserts.scannerDrafts.push({ id: key, name: cut(name, 250) || 'Scanner', walletId: row.wallet_fk, categoryId: row.default_category_fk,
      income: directionOf(row.default_category_fk), enabled: false,
      definition: { contains, title_transaction_before, title_transaction_after, amount_transaction_before, amount_transaction_after, ignore } });
  }

  const settings = new Map<string, unknown>();
  for (const { payload } of staged.filter(row => row.table === 'app_settings')) {
    for (const [key, value] of Object.entries((payload as { settings: object }).settings)) settings.set(key, value);
  }
  for (const [key, value] of settings) inserts.accountSettings.push({ key, value });

  const present = new Set(staged.filter(row => row.table !== 'app_settings' && row.table !== 'delete_logs')
    .map(({ table, payload }) => `${table}/${(payload as Record<string, unknown>)[keys[table]]}`));
  const deleted = new Set<string>();
  for (const [key, row] of rows('delete_logs')) {
    const entity = deletedEntities[row.type];
    const unique = `${deletedTables[row.type]}/${row.entry_pk}`;
    // A record that exists again was restored after this entry.
    if (!entity || present.has(unique) || deleted.has(unique)) {
      skip('delete_logs', key, !entity ? 'unused_type' : present.has(unique) ? 'record_restored' : 'duplicate');
      continue;
    }
    deleted.add(unique);
    inserts.deletionHistory.push({ id: uuid(key), entity, recordId: row.entry_pk, recordVersion: 1n, source: 'migration',
      deletedAt: at(row.date_time_modified) });
  }

  return { inserts, issues, skipped, balances: balances() };

  function planTransactions() {
    const source = rows('transactions');
    const made = new Map<string, Insert<typeof transactions>>();
    for (const [key, row] of source) {
      const currency = currencyOf(row.wallet_fk, 'transactions', key);
      const known = require(categoryRows.has(row.category_fk), 'transactions', key);
      const linked = [row.objective_fk, row.objective_loan_fk].every(value => value === null || objectiveRows.has(value));
      if (!linked) report('error', 'transactions', key, 'missing_reference');
      if (!currency) continue;
      const sums = totals.get(row.wallet_fk)![row.paid ? 'paid' : 'upcoming'];
      sums.source += row.amount;
      if (!known || !linked) continue;
      const amount = exact('transactions', key, row.amount, currency);
      if (amount === '0') { skip('transactions', key, 'zero_amount'); continue; }
      sums.target += BigInt(amount.replace('.', ''));
      // The sign decides balances in Cashew, so it also decides the direction.
      const income = !amount.startsWith('-');
      let subcategoryId: string | null = null;
      if (row.sub_category_fk !== null) {
        if (categoryRows.has(row.sub_category_fk) && parentOf(row.sub_category_fk) === row.category_fk) {
          subcategoryId = placeCategory(row.sub_category_fk, income);
        } else report('warning', 'transactions', key, 'subcategory_dropped');
      }
      const objective = (value: string | null, loan: boolean) => {
        if (value === null) return null;
        if (objectiveTypes.has(value) && (objectiveTypes.get(value) === 'loan') === loan) return value;
        report('warning', 'transactions', key, 'objective_dropped');
        return null;
      };
      let budgetId = row.shared_reference_budget_pk;
      if (budgetId !== null && !budgetsById.has(budgetId)) {
        report('warning', 'transactions', key, 'budget_link_dropped');
        budgetId = null;
      }
      made.set(key, { id: key, walletId: row.wallet_fk, categoryId: placeCategory(row.category_fk, income), subcategoryId,
        title: cut(row.name, 250), note: row.note.slice(0, 500), amount, currency, income, paid: row.paid,
        skipped: !row.paid && row.skip_paid, occurredAt: at(row.date_created),
        kind: row.type === 3 ? 'credit' : row.type === 4 ? 'debt' : null,
        objectiveId: objective(row.objective_fk, false), objectiveLoanId: objective(row.objective_loan_fk, true), budgetId });
      for (const budget of new Set(row.budget_fks_exclude ?? [])) {
        if (budgetsById.has(budget)) inserts.budgetTransactionExclusions.push({ budgetId: budget, transactionId: key });
      }
    }
    linkTransfers(source, made);
    linkSchedules(source, made);
    inserts.transactions.push(...made.values());
  }

  function linkTransfers(source: Map<string, Source<'transactions'>>, made: Map<string, Insert<typeof transactions>>) {
    for (const [key, { paired_transaction_fk: other }] of source) {
      const one = made.get(key), two = other === null ? undefined : made.get(other);
      if (other === null || !one || one.transferId || two?.transferId) continue;
      // Pairs across currencies or with unequal sides stay as two plain entries.
      if (!two || one.currency !== two.currency || one.walletId === two.walletId || one.income === two.income ||
          one.paid !== two.paid || one.amount.replace('-', '') !== two.amount.replace('-', '')) {
        report('warning', 'transactions', key, 'transfer_unpaired');
        continue;
      }
      const [debit, credit] = one.income ? [two, one] : [one, two];
      const transferId = randomUUID();
      inserts.transferPairs.push({ id: transferId, currency: one.currency, fromWalletId: debit.walletId, toWalletId: credit.walletId });
      Object.assign(debit, { transferId, transferSide: 'debit' });
      Object.assign(credit, { transferId, transferSide: 'credit' });
    }
  }

  // Cashew keeps the schedule on its newest unpaid entry and numbers repeats in
  // the ID. That entry becomes the schedule, and earlier repeats link to it.
  // A schedule writes one entry at a time, so it cannot keep both transfer legs equal.
  function linkSchedules(source: Map<string, Source<'transactions'>>, made: Map<string, Insert<typeof transactions>>) {
    const base = (key: string) => key.split('::predict::')[0];
    const schedules = new Map<string, { id: string; currency: string; income: boolean; dues: Set<number> }>();
    const repeating = [...source].filter(([key, row]) => made.has(key) && (row.type === 1 || row.type === 2));
    for (const [key, row] of repeating) {
      const entry = made.get(key)!;
      if (row.paid || row.skip_paid || row.created_another_future_transaction) continue;
      const unit = units[row.reoccurrence ?? 0], length = row.period_length ?? 0;
      if (entry.transferId || !unit || unit === 'custom' || length < 1 || length > 1000 || schedules.has(base(key))) {
        report('warning', 'transactions', key, 'repeat_dropped');
        continue;
      }
      const ended = row.end_date !== null && row.end_date < row.date_created;
      const scheduleId = uuid(`recurrence/${key}`);
      schedules.set(base(key), { id: scheduleId, currency: entry.currency, income: entry.income, dues: new Set([row.date_created]) });
      inserts.recurrenceSchedules.push({ id: scheduleId, title: entry.title, note: entry.note, walletId: entry.walletId,
        categoryId: entry.categoryId, subcategoryId: entry.subcategoryId, objectiveId: entry.objectiveId, amount: entry.amount,
        currency: entry.currency, income: entry.income, kind: row.type === 1 ? 'subscription' : 'repetitive',
        periodUnit: unit, periodLength: length, startsAt: entry.occurredAt,
        // An overdue entry continues from today instead of filling in the gap.
        nextAt: entry.occurredAt > now ? entry.occurredAt : now,
        endsAt: row.end_date === null || ended ? null : at(row.end_date), active: !ended });
      Object.assign(entry, { recurrenceId: scheduleId, originalDueAt: entry.occurredAt });
    }
    for (const [key, row] of repeating) {
      const schedule = schedules.get(base(key)), entry = made.get(key)!;
      const due = row.original_date_due ?? row.date_created;
      if (!schedule || entry.transferId || entry.recurrenceId || schedule.dues.has(due) ||
          schedule.currency !== entry.currency || schedule.income !== entry.income) continue;
      schedule.dues.add(due);
      Object.assign(entry, { recurrenceId: schedule.id, originalDueAt: at(due) });
    }
  }

  function balances(): Balance[] {
    return [...totals].map(([wallet_id, sums]) => {
      const currency = walletCurrency.get(wallet_id)!, scale = digits(currency);
      const show = ({ source, target }: Sums) => {
        const whole = target.toString().replace('-', '').padStart(scale + 1, '0');
        const amount = scale ? `${whole.slice(0, -scale)}.${whole.slice(-scale)}` : whole;
        return { source: (Math.round(source * 1e4) / 1e4 || 0).toFixed(scale || (Number.isInteger(Math.round(source * 1e4) / 1e4) ? 0 : 2)),
          target: (target < 0n ? '-' : '') + amount };
      };
      const paid = show(sums.paid), upcoming = show(sums.upcoming);
      return { wallet_id, currency, paid, upcoming,
        matches: Number(paid.source) === Number(paid.target) && Number(upcoming.source) === Number(upcoming.target) };
    });
  }
}
export type ImportPlan = ReturnType<typeof planImport>;

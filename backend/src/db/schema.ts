import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable,
  primaryKey, text, timestamp, unique, uniqueIndex, uuid, varchar,
} from 'drizzle-orm/pg-core';

const instant = (name: string) => timestamp(name, { withTimezone: true });
const timestamps = () => ({
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull().$onUpdate(() => new Date()),
});

// Export names and JS property names match the Better Auth Drizzle adapter.
export const user = pgTable('users', {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text(),
  timezone: text().notNull().default('Africa/Kigali'),
  cursor: bigint({ mode: 'bigint' }).default(sql`0`).notNull(),
  ...timestamps(),
}, t => [check('cursor_nonnegative', sql`${t.cursor} >= 0`)]);

const userId = () => text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' });

export const session = pgTable('sessions', {
  id: text().primaryKey(),
  userId: userId(),
  token: text().notNull().unique(),
  expiresAt: instant('expires_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  ...timestamps(),
}, t => [index('sessions_by_owner').on(t.userId)]);

export const account = pgTable('accounts', {
  id: text().primaryKey(),
  userId: userId(),
  providerId: text('provider_id').notNull(),
  accountId: text('account_id').notNull(),
  password: text(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: instant('access_token_expires_at'),
  refreshTokenExpiresAt: instant('refresh_token_expires_at'),
  scope: text(),
  ...timestamps(),
}, t => [
  index('accounts_by_owner').on(t.userId),
  unique('provider_account').on(t.providerId, t.accountId),
]);

export const verification = pgTable('verifications', {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: instant('expires_at').notNull(),
  ...timestamps(),
}, t => [index('verification_lookup').on(t.identifier)]);

// Opaque email fingerprint. Never persist credentials or a raw failed login.
export const loginAttempts = pgTable('login_attempts', {
  key: text().primaryKey(),
  expiresAt: instant('expires_at').notNull(),
  attempts: integer().notNull(),
}, t => [index('attempt_expiry').on(t.expiresAt)]);

const record = () => ({
  userId: userId(),
  id: varchar({ length: 128 }).notNull(),
  version: bigint({ mode: 'bigint' }).default(sql`1`).notNull(),
  deletedAt: instant('deleted_at'),
  ...timestamps(),
});

export const wallets = pgTable('wallets', {
  ...record(),
  name: varchar({ length: 250 }).notNull(),
  currency: varchar({ length: 3 }).notNull(),
  colour: varchar({ length: 32 }),
  iconName: varchar('icon_name', { length: 120 }),
  position: integer().notNull().default(0),
  currencyFormat: varchar('currency_format', { length: 32 }),
  decimals: integer().notNull().default(2),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('owner_wallet_currency').on(t.userId, t.id, t.currency),
  check('wallet_currency', sql`${t.currency} in ('RWF','USD','KES')`),
  check('wallet_version', sql`${t.version} > 0`),
  check('wallet_decimals', sql`${t.decimals} between 0 and 2`),
]);

export const categories = pgTable('categories', {
  ...record(),
  name: varchar({ length: 250 }).notNull(),
  income: boolean().notNull(),
  colour: varchar({ length: 32 }),
  iconName: varchar('icon_name', { length: 120 }),
  emojiIconName: varchar('emoji_icon_name', { length: 120 }),
  position: integer().notNull().default(0),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('owner_category_direction').on(t.userId, t.id, t.income),
  check('category_version', sql`${t.version} > 0`),
]);

// Legacy subcategories are represented as an owned relationship instead of a
// nullable self-reference embedded in the category row.
export const categoryParents = pgTable('category_parents', {
  userId: userId(),
  categoryId: varchar('category_id', { length: 128 }).notNull(),
  parentCategoryId: varchar('parent_category_id', { length: 128 }).notNull(),
  income: boolean().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.categoryId] }),
  foreignKey({ columns: [t.userId, t.categoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income],
    name: 'category_child_direction' }).onDelete('cascade'),
  foreignKey({ columns: [t.userId, t.parentCategoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income],
    name: 'category_parent_direction' }),
  check('different_parent_category', sql`${t.categoryId} <> ${t.parentCategoryId}`),
]);

export const objectives = pgTable('objectives', {
  ...record(),
  type: text().notNull(),
  name: varchar({ length: 250 }).notNull(),
  targetAmount: numeric('target_amount').notNull(),
  currency: varchar({ length: 3 }).notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  income: boolean().notNull().default(false),
  position: integer().notNull().default(0),
  colour: varchar({ length: 32 }),
  iconName: varchar('icon_name', { length: 120 }),
  emojiIconName: varchar('emoji_icon_name', { length: 120 }),
  pinned: boolean().notNull().default(true),
  archived: boolean().notNull().default(false),
  endAt: instant('end_at'),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('owner_objective_direction').on(t.userId, t.id, t.income),
  foreignKey({ columns: [t.userId, t.walletId, t.currency],
    foreignColumns: [wallets.userId, wallets.id, wallets.currency], name: 'objective_own_wallet' }),
  check('objective_version', sql`${t.version} > 0`),
  check('objective_type', sql`${t.type} in ('goal','loan','savings')`),
  // A loan without a fixed total has the target 0.
  check('objective_amount', sql`(${t.targetAmount} > 0 OR (${t.type} = 'loan' AND ${t.targetAmount} = 0)) AND abs(${t.targetAmount}) < 1e18 AND
    scale(${t.targetAmount}) <= CASE WHEN ${t.currency} = 'RWF' THEN 0 ELSE 2 END`),
]);

export const recurrenceSchedules = pgTable('recurrence_schedules', {
  ...record(),
  title: varchar({ length: 250 }).notNull(),
  note: varchar({ length: 500 }).default('').notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  categoryId: varchar('category_id', { length: 128 }).notNull(),
  amount: numeric().notNull(),
  currency: varchar({ length: 3 }).notNull(),
  income: boolean().notNull(),
  periodUnit: text('period_unit').notNull(),
  periodLength: integer('period_length').notNull(),
  startsAt: instant('starts_at').notNull(),
  nextAt: instant('next_at').notNull(),
  endsAt: instant('ends_at'),
  active: boolean().notNull().default(true),
  kind: text().notNull().default('repetitive'),
  subcategoryId: varchar('subcategory_id', { length: 128 }),
  objectiveId: varchar('objective_id', { length: 128 }),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('owner_recurrence_direction_currency').on(t.userId, t.id, t.currency, t.income),
  foreignKey({ columns: [t.userId, t.walletId, t.currency],
    foreignColumns: [wallets.userId, wallets.id, wallets.currency], name: 'recurrence_own_wallet' }),
  foreignKey({ columns: [t.userId, t.categoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income], name: 'recurrence_own_category' }),
  foreignKey({ columns: [t.userId, t.subcategoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income], name: 'recurrence_own_subcategory' }),
  foreignKey({ columns: [t.userId, t.objectiveId],
    foreignColumns: [objectives.userId, objectives.id], name: 'recurrence_own_objective' }),
  check('recurrence_kind', sql`${t.kind} in ('repetitive','subscription')`),
  check('recurrence_version', sql`${t.version} > 0`),
  check('recurrence_period', sql`${t.periodUnit} in ('day','week','month','year') AND ${t.periodLength} > 0`),
  check('recurrence_dates', sql`${t.endsAt} IS NULL OR ${t.endsAt} >= ${t.startsAt}`),
  check('recurrence_direction_sign', sql`${t.amount} <> 0 AND (${t.amount} > 0) = ${t.income}`),
  check('recurrence_amount_precision', sql`abs(${t.amount}) < 1e18 AND
    scale(${t.amount}) <= CASE WHEN ${t.currency} = 'RWF' THEN 0 ELSE 2 END`),
]);

export const transferPairs = pgTable('transfer_pairs', {
  userId: userId(),
  id: uuid().notNull(),
  currency: varchar({ length: 3 }).notNull(),
  fromWalletId: varchar('from_wallet_id', { length: 128 }).notNull(),
  toWalletId: varchar('to_wallet_id', { length: 128 }).notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('owner_transfer_currency').on(t.userId, t.id, t.currency),
  foreignKey({ columns: [t.userId, t.fromWalletId, t.currency],
    foreignColumns: [wallets.userId, wallets.id, wallets.currency], name: 'transfer_from_own_wallet' }),
  foreignKey({ columns: [t.userId, t.toWalletId, t.currency],
    foreignColumns: [wallets.userId, wallets.id, wallets.currency], name: 'transfer_to_own_wallet' }),
  check('transfer_different_wallets', sql`${t.fromWalletId} <> ${t.toWalletId}`),
]);

export const transactions = pgTable('transactions', {
  ...record(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  categoryId: varchar('category_id', { length: 128 }).notNull(),
  title: varchar({ length: 250 }).notNull(),
  note: varchar({ length: 500 }).default('').notNull(),
  // NUMERIC(p,s) can silently round incoming decimals before CHECK runs.
  amount: numeric().notNull(),
  currency: varchar({ length: 3 }).notNull(),
  fee: numeric(),
  income: boolean().notNull(),
  paid: boolean().default(true).notNull(),
  occurredAt: instant('occurred_at').notNull(),
  source: text().notNull().default('manual'),
  needsReview: boolean('needs_review').notNull().default(false),
  subcategoryId: varchar('subcategory_id', { length: 128 }),
  objectiveId: varchar('objective_id', { length: 128 }),
  objectiveLoanId: varchar('objective_loan_id', { length: 128 }),
  transferId: uuid('transfer_id'),
  transferSide: text('transfer_side'),
  recurrenceId: varchar('recurrence_id', { length: 128 }),
  originalDueAt: instant('original_due_at'),
  kind: text(),
  skipped: boolean().notNull().default(false),
  budgetId: varchar('budget_id', { length: 128 }),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  foreignKey({ columns: [t.userId, t.walletId, t.currency],
    foreignColumns: [wallets.userId, wallets.id, wallets.currency], name: 'own_wallet_currency' }),
  foreignKey({ columns: [t.userId, t.categoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income], name: 'own_category_direction' }),
  foreignKey({ columns: [t.userId, t.subcategoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income], name: 'own_subcategory_direction' }),
  foreignKey({ columns: [t.userId, t.objectiveId],
    foreignColumns: [objectives.userId, objectives.id], name: 'own_objective' }),
  foreignKey({ columns: [t.userId, t.objectiveLoanId],
    foreignColumns: [objectives.userId, objectives.id], name: 'own_loan_objective' }),
  foreignKey({ columns: [t.userId, t.transferId, t.currency],
    foreignColumns: [transferPairs.userId, transferPairs.id, transferPairs.currency], name: 'own_transfer_pair' }),
  foreignKey({ columns: [t.userId, t.recurrenceId, t.currency, t.income],
    foreignColumns: [recurrenceSchedules.userId, recurrenceSchedules.id,
      recurrenceSchedules.currency, recurrenceSchedules.income], name: 'own_recurrence_schedule' }),
  foreignKey({ columns: [t.userId, t.budgetId],
    foreignColumns: [budgets.userId, budgets.id], name: 'own_budget' }),
  // Deleted rows count too, so a removed occurrence or leg is never created again.
  uniqueIndex('recurrence_occurrence').on(t.userId, t.recurrenceId, t.originalDueAt)
    .where(sql`${t.recurrenceId} IS NOT NULL`),
  uniqueIndex('transfer_leg').on(t.userId, t.transferId, t.transferSide)
    .where(sql`${t.transferId} IS NOT NULL`),
  index('ledger_by_wallet_time').on(t.userId, t.walletId, t.occurredAt),
  check('transaction_version', sql`${t.version} > 0`),
  check('transaction_source', sql`${t.source} in ('manual','sms')`),
  check('direction_sign', sql`${t.amount} <> 0 AND (${t.amount} > 0) = ${t.income}`),
  check('amount_precision', sql`abs(${t.amount}) < 1e18 AND
    scale(${t.amount}) <= CASE WHEN ${t.currency} = 'RWF' THEN 0 ELSE 2 END`),
  check('fee_precision', sql`${t.fee} >= 0 AND ${t.fee} < 1e18 AND
    scale(${t.fee}) <= CASE WHEN ${t.currency} = 'RWF' THEN 0 ELSE 2 END`),
  check('transaction_kind', sql`${t.kind} in ('credit','debt')`),
  check('recurrence_due_date', sql`${t.recurrenceId} IS NULL OR ${t.originalDueAt} IS NOT NULL`),
  check('transfer_fields', sql`(${t.transferId} IS NULL AND ${t.transferSide} IS NULL)
    OR (${t.transferId} IS NOT NULL AND ${t.transferSide} in ('debit','credit'))`),
]);

// Allocate by incrementing users.cursor in the SAME transaction as the mutation.
// PostgreSQL's row lock serializes revisions per account, including rollback.
export const changes = pgTable('changes', {
  userId: userId(),
  cursor: bigint({ mode: 'bigint' }).notNull(),
  entity: text().notNull(),
  recordId: varchar('record_id', { length: 128 }).notNull(),
  version: bigint({ mode: 'bigint' }).notNull(),
  op: text().notNull(),
  record: jsonb(),
}, t => [
  primaryKey({ columns: [t.userId, t.cursor] }),
  check('positive_revision', sql`${t.cursor} > 0 AND ${t.version} > 0`),
  check('change_payload', sql`(${t.op} = 'delete' AND ${t.record} IS NULL)
    OR (${t.op} = 'upsert' AND jsonb_typeof(${t.record}) = 'object' AND ${t.record} IS NOT NULL)`),
]);

// The result is the immutable change at this cursor. A retry must not read
// today's value for a row that may have been edited or removed since posting.
export const operations = pgTable('operations', {
  userId: userId(),
  id: uuid().notNull(),
  fingerprint: text().notNull(),
  cursor: bigint({ mode: 'bigint' }).notNull(),
  firstCursor: bigint('first_cursor', { mode: 'bigint' }),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  foreignKey({ columns: [t.userId, t.cursor], foreignColumns: [changes.userId, changes.cursor] })
    .onDelete('cascade'),
]);

export const budgets = pgTable('budgets', {
  ...record(),
  name: varchar({ length: 250 }).notNull(),
  amount: numeric().notNull(),
  currency: varchar({ length: 3 }).notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  income: boolean().notNull().default(false),
  startAt: instant('start_at').notNull(),
  endAt: instant('end_at').notNull(),
  archived: boolean().notNull().default(false),
  pinned: boolean().notNull().default(false),
  position: integer().notNull().default(0),
  addedTransactionsOnly: boolean('added_transactions_only').notNull().default(false),
  absoluteLimit: boolean('absolute_limit').notNull().default(false),
  periodUnit: text('period_unit'),
  periodLength: integer('period_length'),
  filters: jsonb().notNull().default(sql`'{}'::jsonb`),
  colour: varchar({ length: 32 }),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('owner_budget_currency_direction').on(t.userId, t.id, t.currency, t.income),
  unique('owner_budget_currency').on(t.userId, t.id, t.currency),
  unique('owner_budget_direction').on(t.userId, t.id, t.income),
  foreignKey({ columns: [t.userId, t.walletId, t.currency],
    foreignColumns: [wallets.userId, wallets.id, wallets.currency], name: 'budget_own_wallet' }),
  check('budget_version', sql`${t.version} > 0`),
  check('budget_dates', sql`${t.endAt} >= ${t.startAt}`),
  check('budget_amount', sql`${t.amount} > 0 AND abs(${t.amount}) < 1e18 AND
    scale(${t.amount}) <= CASE WHEN ${t.currency} = 'RWF' THEN 0 ELSE 2 END`),
  check('budget_period', sql`(${t.periodUnit} IS NULL AND ${t.periodLength} IS NULL) OR
    (${t.periodUnit} in ('day','week','month','year') AND ${t.periodLength} > 0)`),
  check('budget_filters_object', sql`jsonb_typeof(${t.filters}) = 'object'`),
]);

export const budgetWallets = pgTable('budget_wallets', {
  userId: userId(),
  budgetId: varchar('budget_id', { length: 128 }).notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  currency: varchar({ length: 3 }).notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.budgetId, t.walletId] }),
  foreignKey({ columns: [t.userId, t.budgetId, t.currency],
    foreignColumns: [budgets.userId, budgets.id, budgets.currency], name: 'budget_wallet_parent' })
    .onDelete('cascade'),
  foreignKey({ columns: [t.userId, t.walletId, t.currency],
    foreignColumns: [wallets.userId, wallets.id, wallets.currency], name: 'budget_wallet_owned' }),
]);

export const budgetCategories = pgTable('budget_categories', {
  userId: userId(),
  budgetId: varchar('budget_id', { length: 128 }).notNull(),
  categoryId: varchar('category_id', { length: 128 }).notNull(),
  income: boolean().notNull(),
  excluded: boolean().notNull().default(false),
}, t => [
  primaryKey({ columns: [t.userId, t.budgetId, t.categoryId] }),
  foreignKey({ columns: [t.userId, t.budgetId, t.income],
    foreignColumns: [budgets.userId, budgets.id, budgets.income], name: 'budget_category_parent' })
    .onDelete('cascade'),
  foreignKey({ columns: [t.userId, t.categoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income], name: 'budget_category_owned' }),
]);

export const categoryBudgetLimits = pgTable('category_budget_limits', {
  ...record(),
  budgetId: varchar('budget_id', { length: 128 }).notNull(),
  categoryId: varchar('category_id', { length: 128 }).notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  amount: numeric().notNull(),
  currency: varchar({ length: 3 }).notNull(),
  income: boolean().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('category_limit_scope').on(t.userId, t.budgetId, t.categoryId, t.walletId),
  foreignKey({ columns: [t.userId, t.budgetId, t.currency, t.income],
    foreignColumns: [budgets.userId, budgets.id, budgets.currency, budgets.income],
    name: 'category_limit_budget' }).onDelete('cascade'),
  foreignKey({ columns: [t.userId, t.categoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income],
    name: 'category_limit_category' }),
  foreignKey({ columns: [t.userId, t.walletId, t.currency],
    foreignColumns: [wallets.userId, wallets.id, wallets.currency], name: 'category_limit_wallet' }),
  check('category_limit_version', sql`${t.version} > 0`),
  check('category_limit_amount', sql`${t.amount} >= 0 AND abs(${t.amount}) < 1e18 AND
    scale(${t.amount}) <= CASE WHEN ${t.currency} = 'RWF' THEN 0 ELSE 2 END`),
]);

export const associatedTitles = pgTable('associated_titles', {
  ...record(),
  categoryId: varchar('category_id', { length: 128 }).notNull(),
  income: boolean().notNull(),
  title: varchar({ length: 250 }).notNull(),
  position: integer().notNull().default(0),
  exactMatch: boolean('exact_match').notNull().default(false),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  uniqueIndex('associated_title_match').on(
    t.userId, t.categoryId, sql`lower(${t.title})`, t.exactMatch,
  ).where(sql`${t.deletedAt} IS NULL`),
  foreignKey({ columns: [t.userId, t.categoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income], name: 'associated_title_category' }),
  check('associated_title_version', sql`${t.version} > 0`),
  check('associated_title_nonempty', sql`length(trim(${t.title})) > 0`),
]);

// Only portable, non-secret preferences belong here. Device state, auth,
// active-account selection and sync cursors deliberately have no allowed key.
export const accountSettings = pgTable('account_settings', {
  userId: userId(),
  key: varchar({ length: 64 }).notNull(),
  value: jsonb().notNull(),
  version: bigint({ mode: 'bigint' }).notNull().default(sql`1`),
  updatedAt: instant('updated_at').defaultNow().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.key] }),
  check('portable_setting_version', sql`${t.version} > 0`),
  check('portable_setting_key', sql`${t.key} in
    ('theme','locale','first_day_of_week','date_format','number_format','show_cents','show_expense_total')`),
  check('portable_setting_value', sql`jsonb_typeof(${t.value}) in ('string','number','boolean','object')`),
]);

// Legacy email scanners can be retained only as disabled migration drafts.
// They never authorize ingestion or posting from the SMS endpoint.
export const scannerDrafts = pgTable('scanner_drafts', {
  ...record(),
  name: varchar({ length: 250 }).notNull(),
  source: text().notNull().default('legacy_email'),
  definition: jsonb().notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  categoryId: varchar('category_id', { length: 128 }).notNull(),
  income: boolean().notNull().default(false),
  enabled: boolean().notNull().default(false),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  foreignKey({ columns: [t.userId, t.walletId],
    foreignColumns: [wallets.userId, wallets.id], name: 'scanner_draft_wallet' }),
  foreignKey({ columns: [t.userId, t.categoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income], name: 'scanner_draft_category' }),
  check('scanner_draft_version', sql`${t.version} > 0`),
  check('scanner_draft_source', sql`${t.source} = 'legacy_email'`),
  check('scanner_draft_disabled', sql`${t.enabled} = false`),
  check('scanner_draft_definition', sql`jsonb_typeof(${t.definition}) = 'object'`),
]);

export const transactionAttachments = pgTable('transaction_attachments', {
  userId: userId(),
  id: uuid().notNull(),
  transactionId: varchar('transaction_id', { length: 128 }).notNull(),
  fileName: varchar('file_name', { length: 250 }).notNull(),
  mediaType: varchar('media_type', { length: 120 }).notNull(),
  byteLength: bigint('byte_length', { mode: 'bigint' }).notNull(),
  sha256: varchar({ length: 64 }).notNull(),
  storageKey: text('storage_key'),
  createdAt: instant('created_at').defaultNow().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('transaction_attachment_digest').on(t.userId, t.transactionId, t.sha256),
  foreignKey({ columns: [t.userId, t.transactionId],
    foreignColumns: [transactions.userId, transactions.id], name: 'attachment_transaction' }),
  check('attachment_size', sql`${t.byteLength} >= 0 AND ${t.byteLength} <= 26214400`),
  check('attachment_sha256', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
]);

export const budgetTransactionExclusions = pgTable('budget_transaction_exclusions', {
  userId: userId(),
  budgetId: varchar('budget_id', { length: 128 }).notNull(),
  transactionId: varchar('transaction_id', { length: 128 }).notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.budgetId, t.transactionId] }),
  foreignKey({ columns: [t.userId, t.budgetId], foreignColumns: [budgets.userId, budgets.id],
    name: 'budget_exclusion_budget' }).onDelete('cascade'),
  foreignKey({ columns: [t.userId, t.transactionId], foreignColumns: [transactions.userId, transactions.id],
    name: 'budget_exclusion_transaction' }),
]);

export const deletionHistory = pgTable('deletion_history', {
  userId: userId(),
  id: uuid().notNull(),
  entity: text().notNull(),
  recordId: varchar('record_id', { length: 128 }).notNull(),
  recordVersion: bigint('record_version', { mode: 'bigint' }).notNull(),
  source: text().notNull().default('user'),
  deletedAt: instant('deleted_at').defaultNow().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('deletion_record_version').on(t.userId, t.entity, t.recordId, t.recordVersion),
  index('deletion_history_order').on(t.userId, t.deletedAt),
  check('deletion_positive_version', sql`${t.recordVersion} > 0`),
  check('deletion_entity', sql`${t.entity} in
    ('wallet','category','transaction','objective','budget','category_limit',
     'associated_title','scanner_draft','attachment')`),
  check('deletion_source', sql`${t.source} in ('user','migration','retention')`),
]);

export const importBatches = pgTable('import_batches', {
  userId: userId(),
  id: uuid().notNull(),
  sourceSchema: integer('source_schema').notNull(),
  sourceFingerprint: text('source_fingerprint').notNull(),
  status: text().notNull().default('staged'),
  counts: jsonb().notNull().default(sql`'{}'::jsonb`),
  sanitizedError: varchar('sanitized_error', { length: 160 }),
  startedAt: instant('started_at').defaultNow().notNull(),
  committedAt: instant('committed_at'),
  updatedAt: instant('updated_at').defaultNow().notNull().$onUpdate(() => new Date()),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('import_source_once').on(t.userId, t.sourceFingerprint),
  check('import_source_schema', sql`${t.sourceSchema} > 0`),
  check('import_status', sql`${t.status} in ('staged','validated','committed','failed','rolled_back')`),
  check('import_counts_object', sql`jsonb_typeof(${t.counts}) = 'object'`),
  check('import_commit_state', sql`(${t.status} = 'committed') = (${t.committedAt} IS NOT NULL)`),
]);

export const importBatchRecords = pgTable('import_batch_records', {
  userId: userId(),
  batchId: uuid('batch_id').notNull(),
  entity: text().notNull(),
  sourceId: varchar('source_id', { length: 128 }).notNull(),
  targetId: varchar('target_id', { length: 128 }),
  status: text().notNull(),
  errorCode: varchar('error_code', { length: 80 }),
  payload: jsonb(),
}, t => [
  primaryKey({ columns: [t.userId, t.batchId, t.entity, t.sourceId] }),
  foreignKey({ columns: [t.userId, t.batchId], foreignColumns: [importBatches.userId, importBatches.id],
    name: 'import_record_batch' }).onDelete('cascade'),
  check('import_record_entity', sql`${t.entity} in
    ('wallets','categories','objectives','transactions','budgets','category_budget_limits',
     'associated_titles','app_settings','scanner_templates','delete_logs')`),
  check('import_record_status', sql`${t.status} in ('staged','imported','skipped','error')`),
  check('import_record_result', sql`(${t.status} = 'imported' AND ${t.targetId} IS NOT NULL
    AND ${t.errorCode} IS NULL) OR (${t.status} = 'skipped' AND ${t.targetId} IS NULL
    AND ${t.errorCode} IS NULL) OR (${t.status} = 'error' AND ${t.targetId} IS NULL
    AND ${t.errorCode} IS NOT NULL) OR (${t.status} = 'staged' AND ${t.targetId} IS NULL
    AND ${t.errorCode} IS NULL AND ${t.payload} IS NOT NULL)`),
]);

// A phone credential is submit-only. Store only the token hash; the random
// bearer value is shown once by the issuing service and can never be read back.
export const smsDevices = pgTable('sms_devices', {
  userId: userId(),
  id: uuid().notNull(),
  name: varchar({ length: 120 }).notNull(),
  tokenHash: text('token_hash').notNull(),
  scope: text().notNull().default('sms:submit'),
  allowedSource: varchar('allowed_source', { length: 80 }).notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  expiresAt: instant('expires_at').notNull(),
  revokedAt: instant('revoked_at'),
  lastUsedAt: instant('last_used_at'),
  // What the phone last said it still had to send. Null until it reports one.
  pendingCount: integer('pending_count'),
  ...timestamps(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('sms_device_token_hash').on(t.tokenHash),
  foreignKey({ columns: [t.userId, t.walletId], foreignColumns: [wallets.userId, wallets.id],
    name: 'sms_device_own_wallet' }),
  check('sms_device_scope', sql`${t.scope} = 'sms:submit'`),
  check('sms_device_pending_count', sql`${t.pendingCount} >= 0`),
  check('sms_device_expiry', sql`${t.expiresAt} > ${t.createdAt}`),
]);

export const smsTemplates = pgTable('sms_templates', {
  userId: userId(),
  id: uuid().notNull(),
  name: varchar({ length: 120 }).notNull(),
  provider: varchar({ length: 80 }).notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  fallbackCategoryId: varchar('fallback_category_id', { length: 128 }).notNull(),
  income: boolean().notNull(),
  enabled: boolean().notNull().default(true),
  priority: integer().notNull().default(0),
  // Null until the first publish. Rollback selects an earlier version.
  activeVersion: integer('active_version'),
  ...timestamps(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  check('sms_template_active_version', sql`${t.activeVersion} > 0`),
  foreignKey({ columns: [t.userId, t.walletId], foreignColumns: [wallets.userId, wallets.id],
    name: 'sms_template_own_wallet' }),
  foreignKey({ columns: [t.userId, t.fallbackCategoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income],
    name: 'sms_template_own_category' }),
]);

// Version rows are immutable after insertion. Activation and rollback select a
// version; they do not rewrite the extraction definition used for old receipts.
export const smsTemplateVersions = pgTable('sms_template_versions', {
  userId: userId(),
  templateId: uuid('template_id').notNull(),
  version: integer().notNull(),
  definition: jsonb().notNull(),
  examples: jsonb().notNull().default(sql`'[]'::jsonb`),
  publishedAt: instant('published_at').defaultNow().notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.templateId, t.version] }),
  foreignKey({ columns: [t.userId, t.templateId], foreignColumns: [smsTemplates.userId, smsTemplates.id],
    name: 'sms_template_version_parent' }).onDelete('cascade'),
  check('sms_template_version_positive', sql`${t.version} > 0`),
  check('sms_template_definition_object', sql`jsonb_typeof(${t.definition}) = 'object'`),
  check('sms_template_examples_array', sql`jsonb_typeof(${t.examples}) = 'array'`),
]);

export const contacts = pgTable('contacts', {
  ...record(),
  name: varchar({ length: 250 }).notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  check('contact_version', sql`${t.version} > 0`),
]);

// The category an owner always wants for a contact, separately per direction.
export const contactCategories = pgTable('contact_categories', {
  userId: userId(),
  contactId: varchar('contact_id', { length: 128 }).notNull(),
  income: boolean().notNull(),
  categoryId: varchar('category_id', { length: 128 }).notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.contactId, t.income] }),
  foreignKey({ columns: [t.userId, t.contactId], foreignColumns: [contacts.userId, contacts.id],
    name: 'contact_category_parent' }).onDelete('cascade'),
  foreignKey({ columns: [t.userId, t.categoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income], name: 'contact_category_owned' }),
]);

export const contactAliases = pgTable('contact_aliases', {
  userId: userId(),
  id: uuid().notNull(),
  contactId: varchar('contact_id', { length: 128 }).notNull(),
  provider: varchar({ length: 80 }).notNull(),
  value: varchar({ length: 250 }).notNull(),
  verifiedAt: instant('verified_at'),
  ...timestamps(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('contact_alias_per_provider').on(t.userId, t.provider, t.value),
  foreignKey({ columns: [t.userId, t.contactId], foreignColumns: [contacts.userId, contacts.id],
    name: 'contact_alias_parent' }).onDelete('cascade'),
]);

export const classificationRules = pgTable('classification_rules', {
  userId: userId(),
  id: uuid().notNull(),
  version: bigint({ mode: 'bigint' }).default(sql`1`).notNull(),
  name: varchar({ length: 120 }).notNull(),
  enabled: boolean().notNull().default(true),
  priority: integer().notNull().default(0),
  conditions: jsonb().notNull(),
  targetCategoryId: varchar('target_category_id', { length: 128 }).notNull(),
  income: boolean().notNull(),
  // Kept so an import link can still name the rule that chose its category.
  deletedAt: instant('deleted_at'),
  ...timestamps(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  foreignKey({ columns: [t.userId, t.targetCategoryId, t.income],
    foreignColumns: [categories.userId, categories.id, categories.income],
    name: 'classification_rule_own_category' }),
  check('classification_rule_version', sql`${t.version} > 0`),
  check('classification_rule_conditions', sql`jsonb_typeof(${t.conditions}) = 'array'`),
]);

export const smsReceipts = pgTable('sms_receipts', {
  userId: userId(),
  id: uuid().notNull(),
  deviceId: uuid('device_id').notNull(),
  deliveryId: uuid('delivery_id').notNull(),
  payloadFingerprint: text('payload_fingerprint').notNull(),
  senderFingerprint: text('sender_fingerprint').notNull(),
  bodyCiphertext: text('body_ciphertext'),
  bodyIv: text('body_iv'),
  bodyAuthTag: text('body_auth_tag'),
  keyVersion: integer('key_version'),
  bodyExpiresAt: instant('body_expires_at'),
  bodyPurgedAt: instant('body_purged_at'),
  receivedAt: instant('received_at').notNull(),
  state: text().notNull().default('accepted'),
  errorCode: varchar('error_code', { length: 80 }),
  ...timestamps(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('sms_delivery_per_device').on(t.userId, t.deviceId, t.deliveryId),
  foreignKey({ columns: [t.userId, t.deviceId], foreignColumns: [smsDevices.userId, smsDevices.id],
    name: 'sms_receipt_own_device' }),
  index('sms_receipts_by_state').on(t.userId, t.state, t.createdAt),
  check('sms_receipt_state', sql`${t.state} in
    ('accepted','processing','posted','needs_review','duplicate','rejected','failed')`),
  check('sms_receipt_encrypted_body', sql`(
    ${t.bodyCiphertext} IS NOT NULL AND ${t.bodyIv} IS NOT NULL AND ${t.bodyAuthTag} IS NOT NULL
    AND ${t.keyVersion} IS NOT NULL AND ${t.keyVersion} > 0 AND ${t.bodyPurgedAt} IS NULL
  ) OR (
    ${t.bodyCiphertext} IS NULL AND ${t.bodyIv} IS NULL AND ${t.bodyAuthTag} IS NULL
    AND ${t.keyVersion} IS NULL AND ${t.bodyPurgedAt} IS NOT NULL
  )`),
]);

export const pendingJobs = pgTable('pending_jobs', {
  userId: userId(),
  receiptId: uuid('receipt_id').notNull(),
  state: text().notNull().default('pending'),
  leaseId: uuid('lease_id'),
  leaseExpiresAt: instant('lease_expires_at'),
  nextAttemptAt: instant('next_attempt_at').defaultNow().notNull(),
  attempts: integer().notNull().default(0),
  lastError: varchar('last_error', { length: 160 }),
  ...timestamps(),
}, t => [
  primaryKey({ columns: [t.userId, t.receiptId] }),
  foreignKey({ columns: [t.userId, t.receiptId], foreignColumns: [smsReceipts.userId, smsReceipts.id],
    name: 'pending_job_receipt' }).onDelete('cascade'),
  index('pending_jobs_due').on(t.state, t.nextAttemptAt),
  check('pending_job_state', sql`${t.state} in ('pending','published','leased','completed','failed')`),
  check('pending_job_attempts', sql`${t.attempts} >= 0`),
  check('pending_job_lease', sql`(${t.state} = 'leased' AND ${t.leaseId} IS NOT NULL
    AND ${t.leaseExpiresAt} IS NOT NULL) OR (${t.state} <> 'leased' AND ${t.leaseId} IS NULL
    AND ${t.leaseExpiresAt} IS NULL)`),
]);

// This small row survives message-body purging and transaction soft deletion.
// A reliable provider reference is unique only inside its owner/provider/wallet scope.
export const smsDeduplication = pgTable('sms_deduplication', {
  userId: userId(),
  id: uuid().notNull(),
  receiptId: uuid('receipt_id').notNull(),
  walletId: varchar('wallet_id', { length: 128 }).notNull(),
  provider: varchar({ length: 80 }).notNull(),
  eventFingerprint: text('event_fingerprint').notNull(),
  providerReferenceHash: text('provider_reference_hash'),
  reliableProviderReference: boolean('reliable_provider_reference').notNull().default(false),
  disposition: text().notNull().default('accepted'),
  createdAt: instant('created_at').defaultNow().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.id] }),
  unique('sms_dedup_receipt').on(t.userId, t.receiptId),
  uniqueIndex('sms_reliable_provider_reference').on(
    t.userId, t.provider, t.walletId, t.providerReferenceHash,
  ).where(sql`${t.reliableProviderReference} AND ${t.providerReferenceHash} IS NOT NULL`),
  foreignKey({ columns: [t.userId, t.receiptId], foreignColumns: [smsReceipts.userId, smsReceipts.id],
    name: 'sms_dedup_receipt_parent' }).onDelete('cascade'),
  foreignKey({ columns: [t.userId, t.walletId], foreignColumns: [wallets.userId, wallets.id],
    name: 'sms_dedup_own_wallet' }),
  check('sms_dedup_reference_reliability', sql`NOT ${t.reliableProviderReference}
    OR ${t.providerReferenceHash} IS NOT NULL`),
  check('sms_dedup_disposition', sql`${t.disposition} in
    ('accepted','posted','duplicate','rejected','deleted')`),
]);

export const smsImportLinks = pgTable('sms_import_links', {
  userId: userId(),
  receiptId: uuid('receipt_id').notNull(),
  transactionId: varchar('transaction_id', { length: 128 }).notNull(),
  templateId: uuid('template_id'),
  templateVersion: integer('template_version'),
  ruleId: uuid('rule_id'),
  ruleVersion: bigint('rule_version', { mode: 'bigint' }),
  contactId: varchar('contact_id', { length: 128 }),
  matchedReason: jsonb('matched_reason').notNull().default(sql`'{}'::jsonb`),
  manualOverride: boolean('manual_override').notNull().default(false),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull().$onUpdate(() => new Date()),
}, t => [
  primaryKey({ columns: [t.userId, t.receiptId] }),
  unique('sms_import_transaction').on(t.userId, t.transactionId),
  foreignKey({ columns: [t.userId, t.receiptId], foreignColumns: [smsReceipts.userId, smsReceipts.id],
    name: 'sms_import_receipt' }).onDelete('cascade'),
  foreignKey({ columns: [t.userId, t.transactionId],
    foreignColumns: [transactions.userId, transactions.id], name: 'sms_import_transaction_parent' }),
  foreignKey({ columns: [t.userId, t.templateId, t.templateVersion],
    foreignColumns: [smsTemplateVersions.userId, smsTemplateVersions.templateId, smsTemplateVersions.version],
    name: 'sms_import_template_version' }),
  foreignKey({ columns: [t.userId, t.ruleId],
    foreignColumns: [classificationRules.userId, classificationRules.id], name: 'sms_import_rule' }),
  foreignKey({ columns: [t.userId, t.contactId],
    foreignColumns: [contacts.userId, contacts.id], name: 'sms_import_contact' }),
  check('sms_import_template_pair', sql`(${t.templateId} IS NULL) = (${t.templateVersion} IS NULL)`),
  check('sms_import_rule_pair', sql`(${t.ruleId} IS NULL) = (${t.ruleVersion} IS NULL)`),
  check('sms_import_reason_object', sql`jsonb_typeof(${t.matchedReason}) = 'object'`),
]);

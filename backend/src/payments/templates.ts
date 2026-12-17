import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNotNull, isNull, max } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client';
import { categories, smsTemplates, smsTemplateVersions, user, wallets } from '../db/schema';
import { LedgerError, lockOwner } from '../ledger/ledger';
import { builtInId, evaluateBuiltIn } from './builtin';
import { ruleDefinition, type Rule } from './classify';
import { listContacts, listRules } from './rules';
import {
  evaluate, templateDefinition, templateVersion,
  type Context, type Currency, type Message, type TemplateDefinition, type TemplateVersion,
} from './template';

export { builtInId };
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Reader = Database | Tx;

const message = z.string().min(1).max(2048);
const examples = z.array(z.discriminatedUnion('expected', [
  z.strictObject({ expected: z.literal('payment'), message, amount: z.string().max(24) }),
  z.strictObject({ expected: z.literal('not_payment'), message }),
])).max(20).default([]);
const name = z.string().trim().min(1).max(120);
const createInput = z.strictObject({ name, definition: templateDefinition, examples });
const versionInput = z.strictObject({ definition: templateDefinition, examples });
const publishInput = z.strictObject({
  version: z.number().int().min(1), expected_active_version: z.number().int().min(1).nullable(),
});
const updateInput = z.strictObject({ name: name.optional(), enabled: z.boolean().optional() })
  .refine(v => Object.keys(v).length > 0);
export const simulationInput = z.strictObject({
  template: templateVersion, sender: z.string().min(1).max(80),
  received_at: z.iso.datetime({ offset: true }).refine(v => Number.isFinite(Date.parse(v))),
  message, rules: z.array(ruleDefinition).max(200).default([]),
});

export class ExamplesFailed extends LedgerError {
  constructor(readonly failed: number[]) { super(409, 'examples_failed'); }
}

export async function loadContext(db: Reader, owner: string): Promise<Context> {
  const ownWallets = await db.select({ id: wallets.id, currency: wallets.currency }).from(wallets)
    .where(and(eq(wallets.userId, owner), isNull(wallets.deletedAt)));
  const ownCategories = await db.select({ id: categories.id, name: categories.name, income: categories.income })
    .from(categories).where(and(eq(categories.userId, owner), isNull(categories.deletedAt)));
  const [profile] = await db.select({ timezone: user.timezone }).from(user).where(eq(user.id, owner));
  return {
    contacts: await listContacts(db, owner), rules: await listRules(db, owner), timezone: profile.timezone,
    wallets: new Map(ownWallets.map(w => [w.id, w.currency as Currency])),
    categories: new Map(ownCategories.map(c => [c.id, { income: c.income, uncategorized: c.name === 'Uncategorized' }])),
  };
}

const withIdentity = (id: string, version: number, definition: unknown): TemplateVersion =>
  ({ template_id: id, version, immutable: true, ...definition as TemplateDefinition });

// The only path from a message to a decision, for both processing and simulation.
export async function evaluateLive(tx: Tx, owner: string, input: Message, walletId: string, rules?: Rule[]) {
  const saved = await loadContext(tx, owner);
  const context = rules ? { ...saved, rules } : saved;
  const rows = await tx.select({
    id: smsTemplates.id, name: smsTemplates.name,
    version: smsTemplateVersions.version, definition: smsTemplateVersions.definition,
  }).from(smsTemplates).innerJoin(smsTemplateVersions, and(
    eq(smsTemplateVersions.userId, smsTemplates.userId), eq(smsTemplateVersions.templateId, smsTemplates.id),
    eq(smsTemplateVersions.version, smsTemplates.activeVersion),
  )).where(and(eq(smsTemplates.userId, owner), eq(smsTemplates.enabled, true), isNotNull(smsTemplates.activeVersion)));
  const published = rows.map(row => withIdentity(row.id, row.version, row.definition))
    .filter(template => template.sender === input.sender);
  const evaluation = evaluate(published, input, context);
  // The owner's formats come first. The built-in one still reads what none of
  // them covers, such as payments when only an income format was added.
  if (evaluation.result.status !== 'matched' && evaluation.result.review_reason === 'no_template') {
    return { ...evaluateBuiltIn(input, walletId, context), label: 'momo-payment-v1' };
  }
  const used = rows.find(row => row.id === evaluation.result.template_id);
  return { ...evaluation, label: used ? `${used.name} v${used.version}` : null };
}

// Tests one stored version against a message, published or not.
export async function evaluateVersion(tx: Tx, owner: string, input: Message, walletId: string, id: string, version: number) {
  const context = await loadContext(tx, owner);
  if (id === builtInId && version === 1) return evaluateBuiltIn(input, walletId, context);
  const [row] = z.uuid().safeParse(id).success ? await tx.select().from(smsTemplateVersions).where(and(
    eq(smsTemplateVersions.userId, owner), eq(smsTemplateVersions.templateId, id),
    eq(smsTemplateVersions.version, version))) : [];
  if (!row) throw new LedgerError(404, 'not_found');
  return evaluate([withIdentity(id, version, row.definition)], input, context);
}

export function createTemplateService(db: Database) {
  // A stored definition may only point at the owner's active records.
  async function validate(tx: Reader, owner: string, definition: TemplateDefinition) {
    const context = await loadContext(tx, owner);
    const category = context.categories.get(definition.fallback_category_id);
    if (!context.wallets.has(definition.wallet_id) ||
        category?.income !== (definition.direction === 'income')) throw new LedgerError(422, 'invalid_input');
    return context;
  }
  // Mirrored into columns so foreign keys protect the wallet and category.
  const columns = (definition: TemplateDefinition) => ({
    provider: definition.provider, walletId: definition.wallet_id,
    fallbackCategoryId: definition.fallback_category_id, income: definition.direction === 'income',
    priority: definition.priority,
  });
  const own = (owner: string, id: string) =>
    and(eq(smsTemplates.userId, owner), eq(smsTemplates.id, z.uuid().parse(id)));

  async function list(owner: string, id?: string) {
    const templates = await db.select().from(smsTemplates)
      .where(id === undefined ? eq(smsTemplates.userId, owner) : own(owner, id))
      .orderBy(asc(smsTemplates.priority), asc(smsTemplates.createdAt));
    const versions = await db.select().from(smsTemplateVersions)
      .where(eq(smsTemplateVersions.userId, owner)).orderBy(asc(smsTemplateVersions.version));
    return templates.map(row => ({
      id: row.id, name: row.name, enabled: row.enabled, active_version: row.activeVersion,
      versions: versions.filter(v => v.templateId === row.id).map(v => ({
        ...withIdentity(row.id, v.version, v.definition), examples: v.examples,
      })),
    }));
  }
  async function one(owner: string, id: string) {
    const [row] = await list(owner, id);
    if (!row) throw new LedgerError(404, 'not_found');
    return row;
  }

  return {
    list,
    async create(owner: string, input: unknown) {
      const value = createInput.parse(input);
      const id = randomUUID();
      await db.transaction(async tx => {
        await validate(tx, owner, value.definition);
        await tx.insert(smsTemplates).values({ userId: owner, id, name: value.name, ...columns(value.definition) });
        await tx.insert(smsTemplateVersions).values({
          userId: owner, templateId: id, version: 1, definition: value.definition, examples: value.examples });
      });
      return one(owner, id);
    },
    async addVersion(owner: string, id: string, input: unknown) {
      const value = versionInput.parse(input);
      await db.transaction(async tx => {
        await lockOwner(tx, owner);
        await validate(tx, owner, value.definition);
        const [latest] = await tx.select({ version: max(smsTemplateVersions.version) }).from(smsTemplateVersions)
          .innerJoin(smsTemplates, and(eq(smsTemplates.userId, smsTemplateVersions.userId),
            eq(smsTemplates.id, smsTemplateVersions.templateId))).where(own(owner, id));
        if (!latest.version) throw new LedgerError(404, 'not_found');
        await tx.insert(smsTemplateVersions).values({ userId: owner, templateId: id,
          version: latest.version + 1, definition: value.definition, examples: value.examples });
      });
      return one(owner, id);
    },
    // Selects a version for new messages. Rolling back is publishing an older one.
    async publish(owner: string, id: string, input: unknown) {
      const value = publishInput.parse(input);
      await db.transaction(async tx => {
        await lockOwner(tx, owner);
        const [row] = await tx.select({ active: smsTemplates.activeVersion, version: smsTemplateVersions })
          .from(smsTemplates).innerJoin(smsTemplateVersions, and(eq(smsTemplateVersions.userId, smsTemplates.userId),
            eq(smsTemplateVersions.templateId, smsTemplates.id), eq(smsTemplateVersions.version, value.version)))
          .where(own(owner, id));
        if (!row) throw new LedgerError(404, 'not_found');
        if (row.active !== value.expected_active_version) throw new LedgerError(409, 'version_conflict');
        const template = withIdentity(id, value.version, row.version.definition);
        const context = await validate(tx, owner, template);
        const failed = examples.parse(row.version.examples).flatMap((example, index) => {
          const { result } = evaluate([template], { sender: template.sender, message: example.message,
            received_at: row.version.createdAt.toISOString() }, context);
          const passed = example.expected === 'not_payment' ? result.status !== 'matched'
            : result.status === 'matched' && result.proposed_transaction.amount === example.amount;
          return passed ? [] : [index];
        });
        if (failed.length) throw new ExamplesFailed(failed);
        await tx.update(smsTemplates).set({ activeVersion: value.version, ...columns(template) }).where(own(owner, id));
      });
      return one(owner, id);
    },
    async update(owner: string, id: string, input: unknown) {
      await db.update(smsTemplates).set(updateInput.parse(input)).where(own(owner, id));
      return one(owner, id);
    },
    // Reads only. The draft may have never been saved.
    async preview(owner: string, input: unknown) {
      const value = simulationInput.parse(input);
      const context = await validate(db, owner, value.template);
      return evaluate([value.template], value, { ...context, rules: value.rules }).result;
    },
  };
}
export type TemplateService = ReturnType<typeof createTemplateService>;

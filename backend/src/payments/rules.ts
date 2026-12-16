import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ok } from '../auth/owner-route';
import type { Database } from '../db/client';
import { classificationRules, contactAliases, contactCategories, contacts } from '../db/schema';
import { LedgerError, lockOwner, recordId } from '../ledger/ledger';
import { normalizeAlias, ruleDefinition, ruleFields, type Contact, type Rule } from './classify';
import { evaluateLive, loadContext } from './templates';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Reader = Database | Tx;

const expected = { expected_version: z.number().int().min(1) };
const ruleInput = z.strictObject({ ...ruleFields, enabled: z.boolean().default(true), priority: ruleFields.priority.optional() });
const ruleEdit = z.strictObject({ ...expected, ...ruleFields });
const removal = z.strictObject(expected);
const orderInput = z.strictObject({ rule_ids: z.array(z.uuid()).min(1).max(200)
  .refine(ids => new Set(ids).size === ids.length) });
const contactFields = {
  name: z.string().trim().min(1).max(250),
  expense_category_id: recordId.nullable(), income_category_id: recordId.nullable(),
  aliases: z.array(z.strictObject({
    provider: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(250), verified: z.boolean(),
  })).max(50),
};
const contactInput = z.strictObject(contactFields);
const contactEdit = z.strictObject({ ...expected, ...contactFields });
const simulateInput = z.strictObject({
  wallet_id: recordId, sender: z.string().min(1).max(80), message: z.string().min(1).max(2048),
  received_at: z.iso.datetime({ offset: true }).refine(v => Number.isFinite(Date.parse(v))),
  // Null uses the saved rules. A list tests an unsaved order or edit.
  rules: z.array(ruleDefinition).max(200).nullable().default(null),
});

export async function listRules(db: Reader, owner: string): Promise<Rule[]> {
  const rows = await db.select().from(classificationRules)
    .where(and(eq(classificationRules.userId, owner), isNull(classificationRules.deletedAt)))
    .orderBy(asc(classificationRules.priority), asc(classificationRules.createdAt), asc(classificationRules.id));
  return rows.map(row => ({
    rule_id: row.id, version: Number(row.version), name: row.name, enabled: row.enabled, priority: row.priority,
    conditions: row.conditions as Rule['conditions'], target_category_id: row.targetCategoryId,
    direction: row.income ? 'income' : 'expense',
  }));
}

export async function listContacts(db: Reader, owner: string) {
  const rows = await db.select().from(contacts)
    .where(and(eq(contacts.userId, owner), isNull(contacts.deletedAt))).orderBy(asc(contacts.name), asc(contacts.id));
  const aliases = await db.select().from(contactAliases)
    .where(eq(contactAliases.userId, owner)).orderBy(asc(contactAliases.createdAt), asc(contactAliases.value));
  const targets = await db.select().from(contactCategories).where(eq(contactCategories.userId, owner));
  return rows.map((row): Contact & { version: number; name: string } => {
    const target = (income: boolean) =>
      targets.find(t => t.contactId === row.id && t.income === income)?.categoryId ?? null;
    return {
      id: row.id, version: Number(row.version), name: row.name,
      expense_category_id: target(false), income_category_id: target(true),
      aliases: aliases.filter(a => a.contactId === row.id)
        .map(a => ({ provider: a.provider, value: a.value, verified: a.verifiedAt !== null })),
    };
  });
}

export function createRuleService(db: Database) {
  const ownRule = (owner: string, id: string) => and(eq(classificationRules.userId, owner),
    eq(classificationRules.id, z.uuid().parse(id)), isNull(classificationRules.deletedAt));
  const ownContact = (owner: string, id: string) =>
    and(eq(contacts.userId, owner), eq(contacts.id, recordId.parse(id)), isNull(contacts.deletedAt));

  async function validateRule(tx: Tx, owner: string, rule: Pick<Rule, 'conditions' | 'direction' | 'target_category_id'>) {
    const context = await loadContext(tx, owner);
    const valid = context.categories.get(rule.target_category_id)?.income === (rule.direction === 'income') &&
      rule.conditions.every(c => c.type === 'wallet' ? context.wallets.has(c.wallet_id)
        : c.type !== 'contact' || context.contacts.some(contact => contact.id === c.contact_id));
    if (!valid) throw new LedgerError(422, 'invalid_input');
  }
  async function currentRule(tx: Tx, owner: string, id: string, version: number) {
    const [row] = await tx.select({ version: classificationRules.version }).from(classificationRules).where(ownRule(owner, id));
    if (!row) throw new LedgerError(404, 'not_found');
    if (Number(row.version) !== version) throw new LedgerError(409, 'version_conflict');
  }
  const ruleRow = (rule: Omit<Rule, 'rule_id' | 'version'>) => ({
    name: rule.name, enabled: rule.enabled, priority: rule.priority, conditions: rule.conditions,
    targetCategoryId: rule.target_category_id, income: rule.direction === 'income',
  });
  const bump = { version: sql`${classificationRules.version} + 1` };

  async function writeContact(tx: Tx, owner: string, id: string, value: z.infer<typeof contactInput>) {
    const context = await loadContext(tx, owner);
    for (const [income, categoryId] of [[false, value.expense_category_id], [true, value.income_category_id]] as const) {
      if (categoryId === null) continue;
      if (context.categories.get(categoryId)?.income !== income) throw new LedgerError(422, 'invalid_input');
      await tx.insert(contactCategories).values({ userId: owner, contactId: id, income, categoryId });
    }
    // One identifier can only name one contact, regardless of letter case.
    const key = (alias: { provider: string; value: string }) => JSON.stringify([alias.provider, alias.value].map(normalizeAlias));
    const taken = new Set(context.contacts.filter(c => c.id !== id).flatMap(c => c.aliases.map(key)));
    for (const alias of value.aliases) {
      if (taken.has(key(alias))) throw new LedgerError(409, 'in_use');
      taken.add(key(alias));
    }
    if (value.aliases.length) {
      await tx.insert(contactAliases).values(value.aliases.map(alias => ({
        userId: owner, id: randomUUID(), contactId: id, provider: alias.provider, value: alias.value,
        verifiedAt: alias.verified ? new Date() : null,
      })));
    }
  }
  async function clearContact(tx: Tx, owner: string, id: string, version: number) {
    const [row] = await tx.select({ version: contacts.version }).from(contacts).where(ownContact(owner, id));
    if (!row) throw new LedgerError(404, 'not_found');
    if (Number(row.version) !== version) throw new LedgerError(409, 'version_conflict');
    await tx.delete(contactAliases).where(and(eq(contactAliases.userId, owner), eq(contactAliases.contactId, id)));
    await tx.delete(contactCategories).where(and(eq(contactCategories.userId, owner), eq(contactCategories.contactId, id)));
  }
  const write = <T>(owner: string, run: (tx: Tx) => Promise<T>) => db.transaction(async tx => {
    await lockOwner(tx, owner);
    return run(tx);
  });

  return {
    rules: (owner: string) => listRules(db, owner),
    contacts: (owner: string) => listContacts(db, owner),

    createRule: (owner: string, input: unknown) => write(owner, async tx => {
      const value = ruleInput.parse(input);
      await validateRule(tx, owner, value);
      const [last] = await tx.select({ priority: max(classificationRules.priority) }).from(classificationRules)
        .where(and(eq(classificationRules.userId, owner), isNull(classificationRules.deletedAt)));
      const id = randomUUID();
      await tx.insert(classificationRules).values({
        userId: owner, id, ...ruleRow({ ...value, priority: value.priority ?? (last.priority ?? 0) + 10 }) });
      return (await listRules(tx, owner)).find(rule => rule.rule_id === id)!;
    }),
    editRule: (owner: string, id: string, input: unknown) => write(owner, async tx => {
      const { expected_version, ...value } = ruleEdit.parse(input);
      await currentRule(tx, owner, id, expected_version);
      await validateRule(tx, owner, value);
      await tx.update(classificationRules).set({ ...ruleRow(value), ...bump }).where(ownRule(owner, id));
      return (await listRules(tx, owner)).find(rule => rule.rule_id === id)!;
    }),
    deleteRule: (owner: string, id: string, input: unknown) => write(owner, async tx => {
      await currentRule(tx, owner, id, removal.parse(input).expected_version);
      await tx.update(classificationRules).set({ deletedAt: new Date(), ...bump }).where(ownRule(owner, id));
      return { id };
    }),
    // The list must name every rule, so a stale screen cannot hide one.
    orderRules: (owner: string, input: unknown) => write(owner, async tx => {
      const { rule_ids: ids } = orderInput.parse(input);
      const current = await listRules(tx, owner);
      if (current.length !== ids.length || current.some(rule => !ids.includes(rule.rule_id))) {
        throw new LedgerError(409, 'version_conflict');
      }
      for (const [index, id] of ids.entries()) {
        const priority = (index + 1) * 10;
        if (current.find(rule => rule.rule_id === id)!.priority === priority) continue;
        await tx.update(classificationRules).set({ priority, ...bump }).where(ownRule(owner, id));
      }
      return listRules(tx, owner);
    }),

    createContact: (owner: string, input: unknown) => write(owner, async tx => {
      const value = contactInput.parse(input);
      const id = randomUUID();
      await tx.insert(contacts).values({ userId: owner, id, name: value.name });
      await writeContact(tx, owner, id, value);
      return (await listContacts(tx, owner)).find(contact => contact.id === id)!;
    }),
    editContact: (owner: string, id: string, input: unknown) => write(owner, async tx => {
      const { expected_version, ...value } = contactEdit.parse(input);
      await clearContact(tx, owner, id, expected_version);
      await tx.update(contacts).set({ name: value.name, version: sql`${contacts.version} + 1` }).where(ownContact(owner, id));
      await writeContact(tx, owner, id, value);
      return (await listContacts(tx, owner)).find(contact => contact.id === id)!;
    }),
    deleteContact: (owner: string, id: string, input: unknown) => write(owner, async tx => {
      const users = (await listRules(tx, owner)).filter(rule =>
        rule.conditions.some(c => c.type === 'contact' && c.contact_id === id));
      if (users.length) throw new LedgerError(409, 'in_use');
      await clearContact(tx, owner, id, removal.parse(input).expected_version);
      await tx.update(contacts).set({ deletedAt: new Date(), version: sql`${contacts.version} + 1` }).where(ownContact(owner, id));
      return { id };
    }),

    // The live decision for a sample message. Writes nothing.
    simulate: (owner: string, input: unknown) => db.transaction(async tx => {
      const { wallet_id, rules, ...message } = simulateInput.parse(input);
      return (await evaluateLive(tx, owner, message, wallet_id, rules ?? undefined)).result;
    }, { accessMode: 'read only' }),
  };
}
export type RuleService = ReturnType<typeof createRuleService>;

export async function routeRules(
  service: RuleService, kind: 'rules' | 'contacts', method: string, path: string[], owner: string, body: unknown,
) {
  const [id, ...rest] = path;
  if (rest.length) return null;
  const rules = kind === 'rules';
  if (!id) {
    if (method === 'GET') return ok(rules ? await service.rules(owner) : await service.contacts(owner));
    if (method !== 'POST') return null;
    return ok(rules ? await service.createRule(owner, body) : await service.createContact(owner, body), 201);
  }
  if (rules && method === 'POST' && id === 'order') return ok(await service.orderRules(owner, body));
  if (rules && method === 'POST' && id === 'simulate') return ok(await service.simulate(owner, body));
  if (method === 'PATCH') return ok(rules ? await service.editRule(owner, id, body) : await service.editContact(owner, id, body));
  if (method === 'DELETE') return ok(rules ? await service.deleteRule(owner, id, body) : await service.deleteContact(owner, id, body));
  return null;
}

import { z } from 'zod';
import { recordId } from '../ledger/ledger';
import type { Context, Facts, MatchedReason } from './template';

// Deterministic, side-effect free category decisions.
const currency = z.enum(['RWF', 'USD', 'KES']);
const direction = z.enum(['expense', 'income']);
const magnitude = z.string().regex(/^(0|[1-9]\d{0,17})(\.\d{1,2})?$/).nullable();
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const timezone = z.string().min(1).max(80).refine(zone => {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
});
const minor = (value: string) => {
  const [whole, cents = ''] = value.split('.');
  return BigInt(whole + cents.padEnd(2, '0'));
};

export const ruleCondition = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('contact'), contact_id: recordId }),
  z.strictObject({ type: z.literal('wallet'), wallet_id: recordId }),
  z.strictObject({ type: z.literal('provider'), provider: z.string().trim().min(1).max(80) }),
  z.strictObject({ type: z.literal('direction'), direction }),
  z.strictObject({ type: z.literal('currency'), currency }),
  z.strictObject({ type: z.literal('amount'), currency, minimum: magnitude, maximum: magnitude })
    .refine(c => c.minimum !== null || c.maximum !== null)
    .refine(c => c.minimum === null || c.maximum === null || minor(c.minimum) <= minor(c.maximum)),
  z.strictObject({ type: z.literal('weekday'), days: z.array(z.enum(days)).min(1).max(7)
    .refine(v => new Set(v).size === v.length) }),
  z.strictObject({ type: z.literal('local_time'), start: clock, end: clock, timezone })
    .refine(c => c.start !== c.end),
]);
export const ruleFields = {
  name: z.string().trim().min(1).max(120), enabled: z.boolean(),
  priority: z.number().int().min(0).max(1_000_000),
  conditions: z.array(ruleCondition).min(1).max(20),
  target_category_id: recordId, direction,
};
export const ruleDefinition = z.strictObject({ rule_id: recordId, version: z.number().int().min(1), ...ruleFields });
export type Rule = z.infer<typeof ruleDefinition>;
type Condition = Rule['conditions'][number];

export type Contact = {
  id: string; expense_category_id: string | null; income_category_id: string | null;
  aliases: { provider: string; value: string; verified: boolean }[];
};

export const normalizeAlias = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

// Only an exact, verified identifier from the same provider names a contact.
export function findContact(facts: Pick<Facts, 'provider' | 'contact' | 'title'>, contacts: Contact[]) {
  const identifier = normalizeAlias(facts.contact ?? facts.title);
  return contacts.find(contact => contact.aliases.some(alias => alias.verified &&
    normalizeAlias(alias.provider) === normalizeAlias(facts.provider) && normalizeAlias(alias.value) === identifier));
}

function local(instant: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', weekday: 'short',
  }).formatToParts(Date.parse(instant));
  const get = (type: string) => parts.find(p => p.type === type)!.value;
  return { time: `${get('hour')}:${get('minute')}`, day: get('weekday').toLowerCase() };
}

function check(condition: Condition, facts: Facts, contactId: string | undefined, context: Context, timed: boolean) {
  const result = (matched: boolean, observed: string | null) => ({ matched, observed });
  switch (condition.type) {
    case 'contact': return result(condition.contact_id === contactId, contactId ?? null);
    case 'wallet': return result(condition.wallet_id === facts.wallet_id, facts.wallet_id);
    case 'provider':
      return result(normalizeAlias(condition.provider) === normalizeAlias(facts.provider), facts.provider);
    case 'direction': return result((condition.direction === 'income') === facts.income, facts.income ? 'income' : 'expense');
    case 'currency': return result(condition.currency === facts.currency, facts.currency);
    case 'amount': {
      const value = facts.amount.replace('-', '');
      const size = minor(value);
      return result(condition.currency === facts.currency &&
        (condition.minimum === null || size >= minor(condition.minimum)) &&
        (condition.maximum === null || size <= minor(condition.maximum)), `${value} ${facts.currency}`);
    }
    // A receipt time says when the phone sent the message, not when the owner
    // paid, so time conditions never match without a payment time.
    case 'weekday': {
      if (!timed) return result(false, null);
      const { day } = local(facts.occurred_at, context.timezone);
      return result((condition.days as string[]).includes(day), day);
    }
    case 'local_time': {
      if (!timed) return result(false, null);
      const { time } = local(facts.occurred_at, condition.timezone);
      const { start, end } = condition;
      // Start is included and end is not. A start after the end spans midnight.
      return result(start < end ? time >= start && time < end : time >= start || time < end, time);
    }
  }
}

export function classify(facts: Facts, context: Context, timed: boolean): MatchedReason | 'tie' | null {
  const usable = (id: string | null): id is string =>
    id !== null && context.categories.get(id)?.income === facts.income;
  const contact = findContact(facts, context.contacts);
  const mapped = contact && (facts.income ? contact.income_category_id : contact.expense_category_id);
  if (contact && mapped && usable(mapped)) {
    return { strategy: 'contact', category_id: mapped, needs_review: false, contact_id: contact.id, condition_results: [] };
  }
  const matches = context.rules
    .filter(rule => rule.enabled && (rule.direction === 'income') === facts.income && usable(rule.target_category_id))
    .map(rule => ({ rule, results: rule.conditions.map(c => check(c, facts, contact?.id, context, timed)) }))
    .filter(({ results }) => results.every(r => r.matched));
  if (!matches.length) return null;
  const first = Math.min(...matches.map(({ rule }) => rule.priority));
  const [winner, ...tied] = matches.filter(({ rule }) => rule.priority === first);
  if (tied.length) return 'tie';
  return {
    strategy: 'rule', category_id: winner.rule.target_category_id, needs_review: false,
    rule_id: winner.rule.rule_id, rule_version: winner.rule.version,
    condition_results: winner.results.map((r, condition_index) => ({ condition_index, ...r })),
  };
}

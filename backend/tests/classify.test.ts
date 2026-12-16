import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, ruleDefinition, type Contact, type Rule } from '../src/payments/classify';
import { decide as decidePayment, type Context, type Facts } from '../src/payments/template';

const facts = (patch: Partial<Facts> = {}): Facts => ({
  provider: 'momo', wallet_id: '0', fallback_category_id: null, title: 'Sample Shop', amount: '-1000',
  currency: 'RWF', income: false, occurred_at: '2026-12-10T15:30:00Z', fee: null, reference: 'R1', contact: null, ...patch,
});
const rule = (id: string, conditions: Rule['conditions'], patch: Partial<Rule> = {}): Rule => ruleDefinition.parse({
  rule_id: id, version: 1, name: id, enabled: true, priority: 10, conditions,
  target_category_id: 'dining', direction: 'expense', ...patch,
});
const context = (rules: Rule[] = [], contacts: Contact[] = []): Context => ({
  wallets: new Map([['0', 'RWF']]), contacts, rules, timezone: 'Africa/Kigali',
  categories: new Map(['dining', 'groceries', 'transport'].map(id => [id, { income: false, uncategorized: false }] as const)),
});
const decide = (f: Facts, c: Context, timed = true) => {
  const result = classify(f, c, timed);
  return result && result !== 'tie' ? result.category_id : result;
};
const at = (kigali: string) => new Date(`2026-12-10T${kigali}:00+02:00`).toISOString();

test('amount limits are inclusive magnitudes and time windows exclude their end', () => {
  const rules = [rule('evening', [
    { type: 'amount', currency: 'RWF', minimum: '500', maximum: '1500' },
    { type: 'local_time', start: '17:00', end: '18:00', timezone: 'Africa/Kigali' },
  ])];
  const matched: string[] = [];
  for (const amount of ['499', '500', '1500', '1501']) {
    for (const time of ['16:59', '17:00', '17:59', '18:00']) {
      if (decide(facts({ amount: '-' + amount, occurred_at: at(time) }), context(rules))) matched.push(`${amount}@${time}`);
    }
  }
  assert.deepEqual(matched, ['500@17:00', '500@17:59', '1500@17:00', '1500@17:59']);
  assert.equal(decide(facts({ amount: '-1000', currency: 'KES', occurred_at: at('17:00') }), context(rules)), null);
  const open = context([rule('open', [{ type: 'amount', currency: 'USD', minimum: '10.05', maximum: null }])]);
  assert.equal(decide(facts({ currency: 'USD', amount: '-10.04' }), open), null);
  assert.equal(decide(facts({ currency: 'USD', amount: '-10.1' }), open), 'dining');
});

test('windows cross midnight and weekdays follow the owner timezone', () => {
  const night = context([rule('night', [{ type: 'local_time', start: '22:00', end: '02:00', timezone: 'Africa/Kigali' }])]);
  assert.deepEqual(['21:59', '22:00', '23:59', '00:00', '01:59', '02:00']
    .map(time => decide(facts({ occurred_at: at(time) }), night)), [null, 'dining', 'dining', 'dining', 'dining', null]);
  // 22:30 UTC on Thursday is already Friday in Kigali.
  const friday = [rule('friday', [{ type: 'weekday', days: ['fri'] }])];
  assert.equal(decide(facts({ occurred_at: '2026-12-10T22:30:00Z' }), context(friday)), 'dining');
  assert.equal(decide(facts({ occurred_at: '2026-12-10T21:30:00Z' }), context(friday)), null);
  assert.equal(decide(facts({ occurred_at: '2026-12-10T22:30:00Z' }), { ...context(friday), timezone: 'UTC' }), null);
  assert.equal(decide(facts({ occurred_at: '2026-12-10T22:30:00Z' }), context(friday), false), null,
    'Without a payment time, time rules are skipped');
});

test('contacts win over rules, priority decides overlaps and equal priority ties', () => {
  const contact = (patch: Partial<Contact> = {}): Contact => ({
    id: 'market', expense_category_id: 'groceries', income_category_id: null,
    aliases: [{ provider: 'MoMo', value: 'Green  Market 777', verified: true }], ...patch });
  const market = facts({ title: 'GREEN MARKET 777' });
  const broad = rule('broad', [{ type: 'direction', direction: 'expense' }]);
  assert.equal(decide(market, context([broad], [contact()])), 'groceries');
  assert.equal(decide(facts({ title: 'Green Market 778' }), context([broad], [contact()])), 'dining',
    'The same name with another identifier is another contact');
  assert.equal(decide(facts({ title: 'Anything', contact: 'Green Market 777' }), context([], [contact()])), 'groceries');
  const unverified = contact({ aliases: [{ provider: 'MoMo', value: 'Green Market 777', verified: false }] });
  assert.equal(decide(market, context([], [unverified])), null);
  assert.equal(decide({ ...market, provider: 'bank' }, context([], [contact()])), null);
  assert.equal(decide({ ...market, income: true, amount: '1000' }, context([broad], [contact()])), null);

  const byContact = rule('by-contact', [{ type: 'contact', contact_id: 'market' },
    { type: 'amount', currency: 'RWF', minimum: '1000', maximum: null }], { priority: 5, target_category_id: 'transport' });
  const unmapped = contact({ expense_category_id: null });
  assert.equal(decide(market, context([broad, byContact], [unmapped])), 'transport');
  assert.equal(decide(market, context([broad, { ...byContact, priority: 20 }], [unmapped])), 'dining');
  assert.equal(decide(market, context([broad, { ...byContact, priority: 10 }], [unmapped])), 'tie');
  assert.equal(decide(market, context([broad, { ...byContact, enabled: false }], [unmapped])), 'dining');
  assert.equal(decide(market, context([{ ...byContact, target_category_id: 'deleted' }, broad], [unmapped])), 'dining');
  assert.deepEqual(classify(market, context([byContact], [unmapped]), true), {
    strategy: 'rule', category_id: 'transport', needs_review: false, rule_id: 'by-contact', rule_version: 1,
    condition_results: [{ condition_index: 0, matched: true, observed: 'market' },
      { condition_index: 1, matched: true, observed: '1000 RWF' }],
  });
});

test('every condition must match and meaningless conditions are rejected', () => {
  const both = (provider: string) => context([rule('both', [
    { type: 'provider', provider }, { type: 'currency', currency: 'RWF' }, { type: 'wallet', wallet_id: '0' }])]);
  assert.equal(decide(facts(), both('MOMO')), 'dining');
  assert.equal(decide(facts(), both('bank')), null);
  for (const condition of [
    { type: 'amount', currency: 'RWF', minimum: null, maximum: null },
    { type: 'amount', currency: 'RWF', minimum: '2000', maximum: '1000' },
    { type: 'local_time', start: '10:00', end: '10:00', timezone: 'Africa/Kigali' },
    { type: 'local_time', start: '10:00', end: '11:00', timezone: 'Nowhere' },
    { type: 'weekday', days: ['fri', 'fri'] },
  ]) assert.throws(() => rule('bad', [condition as Rule['conditions'][number]]), { name: 'ZodError' });
  assert.throws(() => rule('empty', []), { name: 'ZodError' });
});

test('rule amounts compare the principal while the recorded total includes the fee', () => {
  const rules = [rule('up to 1,000', [{ type: 'amount', currency: 'RWF', minimum: null, maximum: '1000' }])];
  const { result } = decidePayment({ template_id: 't', template_version: 1, extractions: [], warnings: [] },
    facts({ amount: '-1000', fee: '50' }), context(rules));
  assert.ok(result.status === 'matched');
  assert.deepEqual([result.matched_reason.strategy, result.matched_reason.condition_results[0].observed,
    result.proposed_transaction.amount, result.proposed_transaction.fee], ['rule', '1000 RWF', '-1050', '50']);
});

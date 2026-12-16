import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recordedAmount, evaluate, templateVersion, type Context, type TemplateVersion } from '../src/payments/template';

const { templates, simulations, rules } = JSON.parse(readFileSync('../contracts/examples/automation.json', 'utf8'));
const [kenya, , salary] = templates.map((template: unknown) => templateVersion.parse(template)) as TemplateVersion[];
const context: Context = {
  wallets: new Map([['kes-wallet', 'KES'], ['usd-card', 'USD'], ['rwf', 'RWF']]),
  categories: new Map([
    ['uncategorized-expense', { income: false, uncategorized: true }],
    ['books', { income: false, uncategorized: false }], ['salary', { income: true, uncategorized: false }],
  ]),
  contacts: [], rules: [], timezone: 'Africa/Kigali',
};
// A compact format for exercising one field at a time.
const pay = (patch: Partial<TemplateVersion> = {}): TemplateVersion => ({
  ...kenya, template_id: 'pay', sender: 'PAY', wallet_id: 'rwf', locale: 'en-RW', timezone: 'Africa/Kigali',
  required_phrases: ['Paid'], excluded_phrases: ['failed'], currency_aliases: { RWF: 'RWF', Frw: 'RWF', USD: 'USD' },
  fields: [
    { field: 'principal', required: true, after: 'Paid ', before: ' to ', occurrence: 1 },
    { field: 'title', required: true, after: ' to ', before: ' at ', occurrence: 1 },
    { field: 'event_time', required: false, after: ' at ', before: ';', occurrence: 1 },
    { field: 'fee', required: false, after: 'Fee ', before: null, occurrence: 1 },
  ], ...patch,
});
const run = (message: string, template = pay(), others: TemplateVersion[] = []) =>
  evaluate([template, ...others], { sender: 'PAY', received_at: '2026-12-10T17:00:00+02:00', message }, context).result;
const amount = (text: string, patch: Partial<TemplateVersion> = {}) => {
  const result = run(`Paid ${text} to Shop at 2026-12-10 16:00;`, pay(patch));
  return result.status === 'matched' ? result.proposed_transaction.amount : result.review_reason;
};

test('shared simulations produce their exact contract result', () => {
  const contacts = [{
    id: 'contact-books', expense_category_id: 'books', income_category_id: null,
    aliases: [{ provider: 'Sample Card', value: 'Niño Books', verified: true }],
  }];
  for (const { request, result } of simulations) {
    const { template_index, sender, received_at, message } = request;
    assert.deepEqual(evaluate([templates[template_index]], { sender, received_at, message },
      { ...context, contacts, rules }).result, result);
  }
});

test('amounts follow the format locale and never guess', () => {
  const usd = { wallet_id: 'usd-card' };
  assert.equal(amount('1,000 RWF'), '-1000');
  assert.equal(amount('5 000RWF'), '-5000');
  assert.equal(amount('frw 2500'), '-2500');
  assert.equal(amount('1,000.00 RWF'), '-1000');
  assert.equal(amount('USD 1,234.5', usd), '-1234.5');
  assert.equal(amount('USD 1.234,56', { ...usd, locale: 'de-DE' }), '-1234.56');
  assert.equal(amount('USD 1 234,56', { ...usd, locale: 'fr-FR' }), '-1234.56');
  for (const [text, patch] of [
    ['1,25 RWF', {}], ['1.250 RWF', { locale: 'fr-FR' }], ['1,000.50 RWF', {}], ['0 RWF', {}], ['1000', {}],
    ['1000 EUR', {}], ['-1000 RWF', {}], ['1,000 RWF 2,000 RWF', {}], ['USD 1.2345', usd],
    ['1234567890123456789 RWF', {}],
  ] as const) assert.equal(amount(text, patch), 'missing_required_field', text);
  const unknown = run('Paid 1000 EUR to Shop at 2026-12-10 16:00;');
  assert.ok(unknown.status !== 'matched');
  assert.deepEqual(unknown.missing_fields, ['principal', 'currency']);
  assert.ok(!('proposed_transaction' in unknown));
});

test('dates use the format timezone and locale, and reject impossible values', () => {
  const time = (text: string, patch: Partial<TemplateVersion> = {}) => {
    const result = run(`Paid 1,000 RWF to Shop at ${text};`, pay(patch));
    assert.ok(result.status === 'matched');
    return [result.proposed_transaction.occurred_at, result.warnings.includes('event_time_from_receipt')];
  };
  assert.deepEqual(time('2026-12-10 16:00'), ['2026-12-10T14:00:00Z', false]);
  assert.deepEqual(time('10/12/2026 16:00:05'), ['2026-12-10T14:00:05Z', false]);
  assert.deepEqual(time('10/12/2026 16:00', { locale: 'en-US' }), ['2026-10-12T14:00:00Z', false]);
  assert.deepEqual(time('2026-07-01 12:00', { timezone: 'Europe/Paris' }), ['2026-07-01T10:00:00Z', false]);
  assert.deepEqual(time('2026-12-10T23:30:00-05:00'), ['2026-12-11T04:30:00Z', false]);
  // Optional and unreadable: use the receipt time and say so.
  for (const bad of ['2026-02-31 10:00', '2026-12-10 25:00', 'yesterday']) {
    assert.deepEqual(time(bad), ['2026-12-10T15:00:00Z', true], bad);
  }
  assert.deepEqual(time('2026-03-29 02:30', { timezone: 'Europe/Paris' }), ['2026-12-10T15:00:00Z', true],
    'A local time skipped by a clock change does not exist');
  const required = pay();
  required.fields = required.fields.map(field => ({ ...field, required: true }));
  const result = run('Paid 1,000 RWF to Shop at 2026-02-31 10:00;Fee 0 RWF', required);
  assert.ok(result.status !== 'matched');
  assert.deepEqual(result.missing_fields, ['event_time']);
});

test('a known fee is added exactly and only to expenses', () => {
  for (const [principal, fee, income, total] of [
    ['-1000', '0', false, '-1000'], ['-1000', null, false, '-1000'], ['-5000', '50', false, '-5050'],
    ['-12.50', '0.25', false, '-12.75'], ['-12.50', '0.00', false, '-12.50'], ['-0.05', '0.01', false, '-0.06'],
    ['-0.99', '0.01', false, '-1'], ['-9007199254740993.01', '0.1', false, '-9007199254740993.11'],
    ['1000', '50', true, '1000'],
  ] as const) assert.equal(recordedAmount(principal, fee, income), total, `${principal} + ${fee}`);
});

test('exclusions, repeats, fees, ties and wallets are explicit outcomes', () => {
  const reason = (message: string, template?: TemplateVersion, others?: TemplateVersion[]) => {
    const result = run(message, template, others);
    return result.status === 'matched' ? 'matched' : result.review_reason;
  };
  const good = 'Paid 1,000 RWF to Shop at 2026-12-10 16:00;';
  assert.equal(reason(good + ' Fee 20 RWF.'), 'matched');
  assert.equal(reason(good + ' Transfer failed.'), 'non_payment');
  assert.equal(run(good + ' Transfer failed.').status, 'rejected');
  assert.equal(reason(good + ' Unfailedness'), 'matched', 'Exclusions match whole words');
  assert.equal(reason('Hello'), 'no_template');
  assert.equal(reason(good + ' Fee 1 USD'), 'currency_mismatch');
  assert.equal(reason(good + ' Fee unknown'), 'ambiguous_field');
  assert.equal(reason(good + ' Paid 2,000 RWF to Other at 2026-12-10 16:00;'), 'ambiguous_field');
  assert.equal(reason(good, pay({ wallet_id: 'usd-card' })), 'currency_mismatch');
  assert.equal(reason(good, pay({ wallet_id: 'gone' })), 'missing_required_field');
  const rival = pay({ template_id: 'rival' });
  assert.equal(reason(good, pay(), [rival]), 'template_tie');
  const chosen = run(good, pay(), [{ ...rival, priority: 1 }]);
  assert.equal(chosen.template_id, 'rival', 'The lower priority value runs first');

  const deleted = run(good, pay({ fallback_category_id: 'deleted' }));
  assert.ok(deleted.status === 'matched');
  assert.deepEqual([deleted.proposed_transaction.category_id, deleted.proposed_transaction.needs_review],
    ['uncategorized-expense', true]);
});

test('definitions reject missing essentials, repeated fields and unknown zones', () => {
  const valid = (patch: object) => templateVersion.safeParse({ ...salary, ...patch }).success;
  assert.ok(valid({}));
  assert.ok(!valid({ timezone: 'Mars/Base' }));
  assert.ok(!valid({ locale: 'not a locale' }));
  assert.ok(!valid({ currency_aliases: {} }));
  assert.ok(!valid({ currency_aliases: { '(a+)+$': 'USD' } }));
  assert.ok(!valid({ fields: salary.fields.filter(field => field.field !== 'principal') }));
  assert.ok(!valid({ fields: [...salary.fields, salary.fields[0]] }));
  assert.ok(!valid({ fields: salary.fields.map(field => ({ ...field, after: null, before: null })) }));
});

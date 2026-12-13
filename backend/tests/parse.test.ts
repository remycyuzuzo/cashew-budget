import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePayment, paymentTemplate } from '../src/payments/parse';

const { submission, transaction } = JSON.parse(readFileSync('../contracts/examples/payment.json', 'utf8'));
const change = (from: string, to: string) => ({ ...submission, message: submission.message.replace(from, to) });

test('a completed payment identifies three distinct amounts and source fields', () => {
  const result = parsePayment(submission);
  assert.equal(result.status, 'matched');
  const p = result.payment;
  assert.equal(p.amount, transaction.amount);
  assert.equal(p.fee, transaction.fee);
  assert.equal(p.occurredAt, transaction.occurred_at);
  assert.equal(p.title, transaction.title);
  assert.equal(p.currency, 'RWF');
  assert.equal(p.reference, 'TEST00001');
  assert.equal(p.direction, 'expense');
  const { message } = submission;
  for (const [name, raw] of Object.entries({
    principal: '1,000 RWF', fee: '0 RWF', title: transaction.title,
    time: '2026-12-10 17:19:31', reference: 'TEST00001',
  })) {
    const span = p.spans[name as keyof typeof p.spans]!;
    assert.equal(message.slice(span.start, span.end), raw);
  }
  assert.deepEqual(result.candidates.map(c => c.role), ['principal', 'balance', 'fee']);
});

test('absent fee is distinct from zero and the balance cannot become the fee', () => {
  const r = parsePayment(change('Fee 0 RWF.', ''));
  assert.equal(r.status, 'matched');
  assert.equal(r.payment.fee, null);
  assert.deepEqual(r.warnings, ['fee_missing']);
  assert.equal(parsePayment(submission, { ...paymentTemplate, feeAfter: 'Your payment of Fee ' }).status, 'review');
});

test('exact decimal strings, KSh aliases, multiple words and literal anchors', () => {
  for (const [raw, value, currency] of [['9,007,199,254,740,993.01 USD', '-9007199254740993.01', 'USD'],
    ['1200Ksh', '-1200', 'KES']]) {
    const message = change('1,000 RWF', raw).message.replace('0 RWF.', '0 ' + currency + '.')
      .replace('Sample Shop', 'Shop 🛒 to home');
    const r = parsePayment({ ...submission, message });
    assert.equal(r.status, 'matched');
    assert.equal(r.payment.currency, currency);
    assert.equal(r.payment.amount, value);
    assert.equal(r.payment.title, 'Shop 🛒 to home 1234567');
    assert.equal(message.slice(r.payment.spans.time.start, r.payment.spans.time.end), '2026-12-10 17:19:31');
  }
});

test('never silently posts pending, ambiguous or malformed messages', () => {
  for (const invalid of [
    ...['failed', 'PENDING', 'reversed', 'cancelled', 'reversal', 'not completed'].map(word => change('*S*', '*' + word + '*')),
    { ...submission, sender: 'Other' },
    change('TxId:TEST00001', 'TxId:'), change('2026-12-10', '2026-02-30'),
    change('17:19:31', '24:19:31'), change('17:19:31', '17:19:319'),
    change('Your payment of ', ''), change('1,000 RWF', 'Balance: 8,000 RWF'),
    change('1,000 RWF', '1,000 ZZZ'), change('1,000 RWF', '100.01 RWF'),
    change('1,000 RWF', '1,00 RWF'), change('1,000 RWF', '0 RWF'),
    change('1,000 RWF', '1 RWF 2 RWF'), change('Fee 0 RWF.', 'Fee 1 USD.'),
    change('Fee 0 RWF.', 'Fee 0 RWF. Fee 0 RWF.'), change('Fee 0 RWF.', 'Fee ?? RWF.'),
    change('Fee 0 RWF.', 'Fee: ?'),
    change('Sample Shop 1234567', ''), change('*EN#', 'Your payment of 100 RWF'),
  ]) assert.equal(parsePayment(invalid).status, 'review', invalid.message);
});

// Deterministic, side-effect free. Span offsets are half-open UTF-16 indices,
// also used by Dart's TextSelection. Amounts never pass through a JS number.
type Currency = 'RWF' | 'USD' | 'KES';
type Span = { start: number; end: number };
type Template = {
  sender: string;
  version: string;
  direction: 'expense' | 'income';
  principalAfter: string;
  titleAfter: string;
  completedAt: string;
  feeAfter: string;
  referenceAfter: string;
  excluded: string[];
  timezone: 'Africa/Kigali';
};
export const paymentTemplate: Template = {
  sender: 'MoMo', version: 'momo-payment-v1', direction: 'expense',
  principalAfter: 'Your payment of ', titleAfter: ' to ',
  completedAt: ' was completed at ', feeAfter: 'Fee ', referenceAfter: 'TxId:',
  excluded: ['failed', 'pending', 'reversed', 'cancelled', 'canceled', 'not completed',
    'unsuccessful', 'reversal', 'declined', 'refunded', 'otp', 'pin'],
  timezone: 'Africa/Kigali',
};

type Reason = 'sender' | 'excluded' | 'template' | 'ambiguous' | 'reference' |
  'principal' | 'currency' | 'title' | 'time' | 'fee';
export type Candidate = Span & {
  raw: string;
  currency: Currency | null;
  value: string | null;
  role: 'principal' | 'fee' | 'balance' | 'other';
};
export type Payment = {
  title: string; amount: string; currency: Currency; fee: string | null;
  direction: Template['direction']; occurredAt: string; reference: string;
  spans: { title: Span; principal: Span; time: Span; reference: Span; fee?: Span };
};
export type ParseResult = {
  template: string; candidates: Candidate[]; warnings: string[];
} & (
  { status: 'review'; reason: Reason } |
  { status: 'matched'; payment: Payment }
);

function currencyOf(raw: string): Currency | null {
  switch (raw.toUpperCase()) {
    case 'KSH': case 'KES': return 'KES';
    case 'USD': return 'USD';
    case 'RWF': return 'RWF';
    default: return null;
  }
}

function candidatesIn(text: string): Candidate[] {
  const result: Candidate[] = [];
  for (const match of text.matchAll(/(?<![\d.,+-])(\d[\d,.]*)[ \t]*([A-Za-z]{3})\b/g)) {
    const start = match.index!;
    const raw = match[0];
    const currency = currencyOf(match[2]);
    // A merchant ID followed by "was completed" is not a monetary field.
    if (!currency && match[2] !== match[2].toUpperCase()) continue;
    const [whole, decimal] = match[1].split('.');
    const valid = /^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(match[1])
      && whole.replaceAll(',', '').length <= 18
      && (currency !== 'RWF' || decimal === undefined);
    const balance = /\bbalance\s*:?\s*$/i.test(text.slice(0, start));
    result.push({ start, end: start + raw.length, raw, currency,
      value: valid && currency ? match[1].replaceAll(',', '') : null,
      role: balance ? 'balance' : 'other' });
  }
  return result;
}

// The v1 provider uses Kigali civil time (UTC+02:00). Round trip to
// reject impossible dates that Date.parse would silently normalize.
function kigaliTime(raw: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return null;
  const civil = raw.replace(' ', 'T');
  const ms = Date.parse(civil + 'Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== civil) return null;
  return new Date(ms - 2 * 3600_000).toISOString().replace('.000Z', 'Z');
}

export function parsePayment(
  input: { sender: string; message: string },
  template: Template = paymentTemplate,
): ParseResult {
  const text = input.message;
  const candidates = candidatesIn(text);
  const details = { template: template.version, candidates, warnings: [] as string[] };
  const review = (reason: Reason): ParseResult => ({ ...details, status: 'review', reason });
  if (input.sender !== template.sender) return review('sender');
  const words = text.toLowerCase().split(/[^a-z]+/).join(' ');
  if (template.excluded.some(term => (' ' + words + ' ').includes(' ' + term + ' '))) return review('excluded');
  if (!text.includes(template.principalAfter) || !text.includes(template.completedAt)) return review('template');
  const repeated = (part: string) => text.lastIndexOf(part) !== text.indexOf(part);
  if ([template.principalAfter, template.completedAt, template.feeAfter, template.referenceAfter].some(repeated)) {
    return review('ambiguous');
  }

  const referenceStart = text.indexOf(template.referenceAfter) + template.referenceAfter.length;
  const referenceEnd = text.indexOf('*', referenceStart);
  const reference = text.slice(referenceStart, referenceEnd);
  if (!text.startsWith(template.referenceAfter) || referenceEnd < 0 ||
      !/^[a-zA-Z0-9_-]{1,96}$/.test(reference) || referenceEnd > text.indexOf(template.principalAfter)) {
    return review('reference');
  }
  const at = (anchor: string) => {
    const after = text.indexOf(anchor) + anchor.length;
    const start = after + (text.slice(after).match(/^[ \t]*/)?.[0].length ?? 0);
    return candidates.find(c => c.start === start && c.role !== 'balance');
  };
  const principal = at(template.principalAfter);
  if (!principal) return review('principal');
  if (!principal.currency) return review('currency');
  if (!principal.value || /^0(?:\.0+)?$/.test(principal.value)) return review('principal');
  principal.role = 'principal';
  if (!text.startsWith(template.titleAfter, principal.end)) return review('ambiguous');
  const left = principal.end + template.titleAfter.length;
  const right = text.indexOf(template.completedAt);
  if (right <= left) return review('title');
  const title = text.slice(left, right).trim();
  if (!title || title.length > 250) return review('title');
  if (candidates.some(c => c.start >= left && c.start < right && c.currency)) return review('ambiguous');
  const titleStart = text.indexOf(title, left);
  const start = right + template.completedAt.length;
  const occurredAt = kigaliTime(text.slice(start, start + 19));
  if (!occurredAt || !/^(?:[.*\s]|$)/.test(text.slice(start + 19))) return review('time');

  const hasFee = text.includes(template.feeAfter);
  if (!hasFee && /\bfee\b/i.test(text.slice(start + 19))) return review('fee');
  const fee = hasFee ? at(template.feeAfter) : undefined;
  if (hasFee && (!fee || fee.start < start + 19 || fee.currency !== principal.currency || !fee.value)) {
    return review('fee');
  }
  if (fee) fee.role = 'fee';
  else details.warnings.push('fee_missing');
  if (candidates.some(c => c.role === 'other' && c.currency)) return review('ambiguous');
  const span = ({ start, end }: Span) => ({ start, end });
  return {
    ...details, status: 'matched',
    payment: {
      title, amount: (template.direction === 'expense' ? '-' : '') + principal.value,
      currency: principal.currency, fee: fee?.value ?? null, direction: template.direction,
      occurredAt, reference,
      spans: {
        reference: { start: referenceStart, end: referenceEnd },
        principal: span(principal), title: { start: titleStart, end: titleStart + title.length },
        time: { start, end: start + 19 }, ...(fee && { fee: span(fee) }),
      },
    },
  };
}

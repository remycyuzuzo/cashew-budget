import { z } from 'zod';
import { recordId } from '../ledger/ledger';
import { classify, type Contact, type Rule } from './classify';

// Deterministic, side-effect free. Preview and live processing both call
// evaluate(), so the same version always gives the same result.
const currency = z.enum(['RWF', 'USD', 'KES']);
export type Currency = z.infer<typeof currency>;
const phrase = z.string().min(1).max(120);
const fieldName = z.enum(['principal', 'title', 'fee', 'event_time', 'provider_reference', 'contact']);
type FieldName = z.infer<typeof fieldName>;

function supports(check: () => unknown) {
  try { check(); return true; } catch { return false; }
}

const definitionShape = {
  provider: z.string().trim().min(1).max(80),
  sender: z.string().min(1).max(80),
  wallet_id: recordId,
  fallback_category_id: recordId,
  direction: z.enum(['expense', 'income']),
  locale: z.string().min(2).max(35).refine(v => supports(() => new Intl.Locale(v))),
  timezone: z.string().min(1).max(80)
    .refine(v => supports(() => new Intl.DateTimeFormat('en', { timeZone: v }))),
  priority: z.number().int().min(0).max(1_000_000),
  required_phrases: z.array(phrase).max(20),
  excluded_phrases: z.array(phrase).max(40),
  currency_aliases: z.record(z.string().regex(/^[\p{L}$€£.]{1,8}$/u), currency)
    .refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 20),
  fields: z.array(z.strictObject({
    field: fieldName, required: z.boolean(), after: phrase.nullable(), before: phrase.nullable(),
    occurrence: z.number().int().min(1).max(20),
  })).min(2).max(6)
    .refine(fields => new Set(fields.map(f => f.field)).size === fields.length)
    .refine(fields => (['principal', 'title'] as const).every(name =>
      fields.some(f => f.field === name && f.required)))
    .refine(fields => fields.every(f => f.after !== null || f.before !== null)),
};
export const templateDefinition = z.strictObject(definitionShape);
export const templateVersion = z.strictObject({
  template_id: recordId, version: z.number().int().min(1), immutable: z.literal(true), ...definitionShape,
});
export type TemplateDefinition = z.infer<typeof templateDefinition>;
export type TemplateVersion = z.infer<typeof templateVersion>;

export type Message = { sender: string; received_at: string; message: string };
export type ReviewReason = 'template_tie' | 'rule_tie' | 'missing_required_field' | 'ambiguous_field' |
  'currency_mismatch' | 'wallet_mismatch' | 'no_template' | 'non_payment';
type MissingField = 'principal' | 'currency' | 'direction' | 'wallet' | 'title' | 'event_time';
type Warning = 'fee_missing' | 'event_time_from_receipt' | 'uncategorized' | 'possible_duplicate';
type Extraction = {
  field: FieldName; raw: string; normalized: string | null;
  span: { start: number; end: number; unit: 'utf8_byte' };
};

// What the message says, before any decision about its category.
export type Facts = {
  provider: string; wallet_id: string; fallback_category_id: string | null;
  title: string; amount: string; currency: Currency; income: boolean;
  occurred_at: string; fee: string | null; reference: string | null; contact: string | null;
};
export type MatchedReason = {
  strategy: 'manual' | 'contact' | 'rule' | 'template_default' | 'fallback';
  category_id: string; needs_review: boolean;
  condition_results: { condition_index: number; matched: boolean; observed: string | null }[];
  contact_id?: string; rule_id?: string; rule_version?: number;
};
export type Context = {
  // Active wallets and categories owned by the account.
  wallets: Map<string, Currency>;
  categories: Map<string, { income: boolean; uncategorized: boolean }>;
  contacts: Contact[];
  rules: Rule[];
  timezone: string;
};
type Located = { template_id: string | null; template_version: number | null; extractions: Extraction[]; warnings: Warning[] };
export type ProposedTransaction = {
  wallet_id: string; category_id: string; title: string; amount: string; currency: Currency;
  income: boolean; paid: true; occurred_at: string; fee: string | null; needs_review: boolean;
};
type Matched = Located & {
  status: 'matched'; matched_reason: MatchedReason; proposed_transaction: ProposedTransaction;
};
type Unmatched = Located & {
  status: 'review' | 'rejected'; review_reason: ReviewReason; missing_fields: MissingField[];
};
export type SimulationResult = Matched | Unmatched;
export type Evaluation = { result: Matched; facts: Facts } | { result: Unmatched; facts: null };

export function review(located: Located, review_reason: ReviewReason, missing_fields: MissingField[] = []): Evaluation {
  return { facts: null, result: { ...located, review_reason, missing_fields,
    status: review_reason === 'non_payment' ? 'rejected' : 'review' } };
}

// ---- Amounts

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anySpace = '[ \\u00a0\\u202f]';

function decimalOf(raw: string, locale: string): string | null {
  const parts = new Intl.NumberFormat(locale).formatToParts(1234567.8);
  const group = parts.find(p => p.type === 'group')?.value ?? ',';
  const decimal = parts.find(p => p.type === 'decimal')?.value ?? '.';
  const groupPattern = /\s/.test(group) ? anySpace : `(?:${escape(group)}|${anySpace})`;
  // A dot or comma that the locale does not use for grouping can only be a
  // decimal mark when exactly two digits follow. Anything else stays invalid.
  const other = ['.', ','].filter(mark => mark !== group && mark !== decimal).map(escape);
  const fraction = [`${escape(decimal)}(\\d{1,2})`, ...other.map(mark => `${mark}(\\d{2})`)].join('|');
  const match = raw.match(new RegExp(`^(0|[1-9]\\d*|[1-9]\\d{0,2}(?:${groupPattern}\\d{3})+)(?:${fraction})?$`));
  if (!match) return null;
  const whole = match[1].replace(/\D/g, '');
  const cents = match.slice(2).find(Boolean);
  return whole.length > 18 ? null : whole + (cents ? '.' + cents : '');
}

type Amount = { value: string | null; currency: Currency | null };
const digits = `\\d(?:[.,]?\\d|${anySpace}(?=\\d{3}(?!\\d))\\d)*`;

function amountPattern(template: TemplateDefinition) {
  const names = Object.keys(template.currency_aliases).sort((a, b) => b.length - a.length).map(escape).join('|');
  return `(?:(${names})\\s*(${digits})|(${digits})\\s*(${names})(?![\\p{L}\\p{N}]))`;
}

function toAmount(match: RegExpMatchArray, template: TemplateDefinition): Amount {
  const alias = (match[1] ?? match[4]).toLowerCase();
  const code = Object.entries(template.currency_aliases).find(([name]) => name.toLowerCase() === alias)![1];
  let value = decimalOf(match[2] ?? match[3], template.locale);
  if (code === 'RWF' && value?.includes('.')) value = /\.0+$/.test(value) ? value.split('.')[0] : null;
  return { value, currency: code };
}

// ---- Dates

function civilTime(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(ms);
  const get = (type: string) => parts.find(p => p.type === type)!.value;
  const [year, month, day, hour, minute, second] =
    ['year', 'month', 'day', 'hour', 'minute', 'second'].map(type => Number(get(type)));
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

const toIso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

function instantOf(raw: string, template: TemplateDefinition): string | null {
  const offset = raw.match(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d)?)(Z|[+-]\d\d:\d\d)$/);
  if (offset) {
    const shift = offset[3] === 'Z' ? '+00:00' : offset[3];
    const civil = `${offset[1]}T${offset[2].padEnd(8, ':00')}`;
    const ms = Date.parse(civil + shift);
    if (!Number.isFinite(ms)) return null;
    const minutes = Number(shift.slice(1, 3)) * 60 + Number(shift.slice(4));
    const back = ms + (shift[0] === '-' ? -1 : 1) * minutes * 60_000;
    return new Date(back).toISOString().startsWith(civil) ? toIso(ms) : null;
  }
  const iso = raw.match(/^(\d{4})-(\d\d)-(\d\d)[T ]+(\d\d):(\d\d)(?::(\d\d))?$/);
  const slashed = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),? +(\d\d):(\d\d)(?::(\d\d))?$/);
  let [year, month, day] = [0, 0, 0];
  if (iso) [year, month, day] = iso.slice(1, 4).map(Number);
  else if (slashed) {
    const order = new Intl.DateTimeFormat(template.locale).formatToParts(0)
      .map(p => p.type).filter(type => type === 'day' || type === 'month');
    const [first, second] = slashed.slice(1, 3).map(Number);
    [year, month, day] = [Number(slashed[3]), ...(order[0] === 'day' ? [second, first] : [first, second])];
  } else return null;
  const [hour, minute, second] = (iso ?? slashed)!.slice(4, 7).map(v => Number(v ?? 0));
  const civil = Date.UTC(year, month - 1, day, hour, minute, second);
  // Date.UTC normalizes 31 February and 25:00, so compare every part.
  if (new Date(civil).toISOString().slice(0, 19) !==
      `${year}-${[month, day].map(n => String(n).padStart(2, '0')).join('-')}T` +
      [hour, minute, second].map(n => String(n).padStart(2, '0')).join(':')) return null;
  // Shift by the zone's offset at that instant. A local time skipped by a
  // clock change never converts back, so it is rejected.
  let ms = civil - (civilTime(civil, template.timezone) - civil);
  ms = civil - (civilTime(ms, template.timezone) - ms);
  return civilTime(ms, template.timezone) === civil ? toIso(ms) : null;
}

// ---- Matching

const letter = /[\p{L}\p{N}]/u;
function containsWords(text: string, words: string) {
  const [haystack, needle] = [text.toLowerCase(), words.toLowerCase()];
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
    const before = haystack[at - 1] ?? ' ', after = haystack[at + needle.length] ?? ' ';
    if (!(letter.test(needle[0]) && letter.test(before)) &&
        !(letter.test(needle.at(-1)!) && letter.test(after))) return true;
  }
  return false;
}

type Span = { start: number; end: number };
type Field = TemplateDefinition['fields'][number];

// Bounded text for a field, trimmed, as UTF-16 offsets into the message.
function locate(text: string, field: Field, occurrence = field.occurrence): Span | null {
  let start = 0;
  if (field.after !== null) {
    let at = -1;
    for (let n = 0; n < occurrence; n++) {
      at = text.indexOf(field.after, at + 1);
      if (at < 0) return null;
    }
    start = at + field.after.length;
  } else if (occurrence > 1) return null;
  let end = field.before === null ? text.length : text.indexOf(field.before, start);
  if (end < 0) return null;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return start < end ? { start, end } : null;
}

export function utf8Span(text: string, { start, end }: Span) {
  const from = Buffer.byteLength(text.slice(0, start));
  return { start: from, end: from + Buffer.byteLength(text.slice(start, end)), unit: 'utf8_byte' as const };
}

function extract(template: TemplateVersion, input: Message, context: Context): Evaluation {
  const text = input.message;
  const located: Located = {
    template_id: template.template_id, template_version: template.version, extractions: [], warnings: [],
  };
  const pattern = amountPattern(template);
  const missing: MissingField[] = [];
  let ambiguous = false;
  const found: Partial<Record<FieldName, string | null>> = {};
  let principal: Amount | null = null, fee: Amount | null = null;

  const amountAt = (field: Field, occurrence?: number) => {
    const span = locate(text, field, occurrence);
    if (!span) return null;
    const raw = text.slice(span.start, span.end);
    // Without an end anchor, read only the amount that starts the text.
    const match = raw.match(new RegExp('^' + pattern + (field.before === null ? '' : '$'), 'iu'));
    return match
      ? { span: { start: span.start, end: span.start + match[0].length }, amount: toAmount(match, template) }
      : { span, amount: { value: null, currency: null } };
  };

  for (const field of template.fields) {
    const add = (span: Span, normalized: string | null) => located.extractions.push({
      field: field.field, raw: text.slice(span.start, span.end), normalized, span: utf8Span(text, span),
    });
    if (field.field === 'principal' || field.field === 'fee') {
      const hit = amountAt(field);
      if (hit) {
        const { value, currency: code } = hit.amount;
        add(hit.span, value && code ? `${value} ${code}` : null);
      }
      if (field.field === 'fee') {
        fee = hit?.amount ?? null;
        if (!hit && field.required) ambiguous = true;
        continue;
      }
      principal = hit?.amount ?? null;
      if (!principal?.value || /^0(\.0+)?$/.test(principal.value)) missing.push('principal');
      if (!principal?.currency) missing.push('currency');
      // The same wording twice with another amount is never a safe guess.
      for (let n = 1; n <= 20; n++) {
        if (n === field.occurrence) continue;
        const another = field.after === null ? null : amountAt(field, n);
        if (!another) break;
        if (another.amount.value && another.amount.value !== principal?.value) ambiguous = true;
      }
      continue;
    }
    const span = locate(text, field);
    const raw = span && text.slice(span.start, span.end);
    let normalized: string | null = raw;
    if (field.field === 'event_time') normalized = raw && instantOf(raw, template);
    if (field.field === 'title' && raw && raw.length > 250) normalized = null;
    if (field.field === 'provider_reference' && raw && !/^[\p{L}\p{N}_./-]{1,96}$/u.test(raw)) normalized = null;
    if (field.field === 'contact' && raw && raw.length > 250) normalized = null;
    if (span) add(span, normalized);
    found[field.field] = normalized;
    if (normalized === null) {
      if (field.field === 'title') missing.push('title');
      else if (field.field === 'event_time' && field.required) missing.push('event_time');
      else if (field.required) ambiguous = true;
    }
  }

  if (missing.length) return review(located, 'missing_required_field', missing);
  if (ambiguous || (fee && !fee.value)) return review(located, 'ambiguous_field');
  if (fee && fee.currency !== principal!.currency) return review(located, 'currency_mismatch');
  if (!fee) located.warnings.push('fee_missing');
  if (!found.event_time) located.warnings.push('event_time_from_receipt');
  const income = template.direction === 'income';
  return decide(located, {
    provider: template.provider, wallet_id: template.wallet_id,
    fallback_category_id: template.fallback_category_id, title: found.title!,
    amount: (income ? '' : '-') + principal!.value, currency: principal!.currency!, income,
    occurred_at: found.event_time ?? toIso(Date.parse(input.received_at)),
    fee: fee?.value ?? null, reference: found.provider_reference ?? null, contact: found.contact ?? null,
  }, context);
}

// The recorded expense is what left the wallet: principal plus a known fee.
// Integer minor units keep it exact. Income and unknown fees change nothing.
export function recordedAmount(principal: string, fee: string | null, income: boolean) {
  if (income || fee === null || /^0(\.0+)?$/.test(fee)) return principal;
  const minor = (value: string) => {
    const [whole, cents = ''] = value.replace('-', '').split('.');
    return BigInt(whole + cents.padEnd(2, '0'));
  };
  const digits = String(minor(principal) + minor(fee)).padStart(3, '0');
  const cents = digits.slice(-2);
  return `-${digits.slice(0, -2)}${cents === '00' ? '' : '.' + cents}`;
}

export function decide(located: Located, facts: Facts, context: Context): Evaluation {
  const wallet = context.wallets.get(facts.wallet_id);
  if (!wallet) return review(located, 'missing_required_field', ['wallet']);
  if (wallet !== facts.currency) return review(located, 'currency_mismatch');
  // A fallback category that was deleted later behaves like no category.
  const usable = facts.fallback_category_id === null ? undefined : context.categories.get(facts.fallback_category_id);
  const preferred = facts.income ? 'uncategorized-income' : 'uncategorized';
  const generals = [...context.categories].filter(([, c]) => c.uncategorized && c.income === facts.income)
    .map(([id]) => id).sort();
  // Live processing creates this category if the account no longer has one.
  const general = generals.includes(preferred) ? preferred : generals[0] ?? preferred;
  const chosen = usable?.income === facts.income ? facts.fallback_category_id! : general;
  const unresolved = chosen === general || Boolean(usable?.uncategorized);
  const decision = classify(facts, context, !located.warnings.includes('event_time_from_receipt'));
  if (decision === 'tie') return review(located, 'rule_tie');
  const reason: MatchedReason = decision ?? {
    strategy: unresolved ? 'fallback' : 'template_default', category_id: chosen, needs_review: unresolved, condition_results: [],
  };
  const { needs_review } = reason;
  const { wallet_id, title, amount, currency: code, income, occurred_at, fee } = facts;
  return { facts, result: {
    template_id: located.template_id, template_version: located.template_version,
    extractions: located.extractions, status: 'matched',
    warnings: needs_review ? [...located.warnings, 'uncategorized'] : located.warnings,
    proposed_transaction: { wallet_id, category_id: reason.category_id, title,
      amount: recordedAmount(amount, fee, income), currency: code, income, paid: true,
      occurred_at, fee, needs_review },
    matched_reason: reason,
  } };
}

export function evaluate(templates: TemplateVersion[], input: Message, context: Context): Evaluation {
  const none: Located = { template_id: null, template_version: null, extractions: [], warnings: [] };
  const eligible = templates.filter(t => t.sender === input.sender &&
    t.required_phrases.every(words => input.message.toLowerCase().includes(words.toLowerCase())));
  const accepted = eligible.filter(t => !t.excluded_phrases.some(words => containsWords(input.message, words)));
  if (!accepted.length) return review(none, eligible.length ? 'non_payment' : 'no_template');
  const first = Math.min(...accepted.map(t => t.priority));
  const [winner, ...tied] = accepted.filter(t => t.priority === first);
  if (tied.length) return review(none, 'template_tie');
  return extract(winner, input, context);
}

import { parsePayment, paymentTemplate } from './parse';
import {
  decide, review, utf8Span, type Context, type Evaluation, type Message, type ReviewReason,
} from './template';

// The verified MoMo payment format, used for messages that none of the owner's
// own published formats matches.
export const builtInId = 'built-in-momo';

const reasons: Record<string, ReviewReason> = {
  sender: 'no_template', template: 'no_template', excluded: 'non_payment', ambiguous: 'ambiguous_field',
};

export function evaluateBuiltIn(input: Message, walletId: string, context: Context): Evaluation {
  const parsed = parsePayment(input);
  const located = { template_id: builtInId, template_version: 1, extractions: [], warnings: [] };
  if (parsed.status === 'review') return review(located, reasons[parsed.reason] ?? 'missing_required_field');
  const { payment } = parsed;
  const extraction = (field: 'principal' | 'title' | 'fee' | 'event_time' | 'provider_reference',
    span: { start: number; end: number }, normalized: string) =>
    ({ field, raw: input.message.slice(span.start, span.end), normalized, span: utf8Span(input.message, span) });
  const { spans } = payment;
  return decide({
    ...located,
    warnings: payment.fee === null ? ['fee_missing'] : [],
    extractions: [
      extraction('provider_reference', spans.reference, payment.reference),
      extraction('principal', spans.principal, `${payment.amount.replace('-', '')} ${payment.currency}`),
      extraction('title', spans.title, payment.title),
      extraction('event_time', spans.time, payment.occurredAt),
      ...(spans.fee ? [extraction('fee', spans.fee, `${payment.fee} ${payment.currency}`)] : []),
    ],
  }, {
    provider: 'momo', wallet_id: walletId, fallback_category_id: null, title: payment.title,
    amount: payment.amount, currency: payment.currency, income: paymentTemplate.direction === 'income',
    occurred_at: payment.occurredAt, fee: payment.fee, reference: payment.reference, contact: null,
  }, context);
}

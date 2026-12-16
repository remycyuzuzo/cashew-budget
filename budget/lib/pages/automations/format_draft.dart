import 'dart:convert';
import '../../struct/server/models.dart';

const formatFields = {
  'principal': 'Amount',
  'title': 'Title',
  'fee': 'Fee',
  'event_time': 'Date and time',
  'provider_reference': 'Reference',
  'contact': 'Contact ID',
};
const _optionalByDefault = {'fee', 'contact'};

/// Literal wording around a value. The server finds the value between
/// the numbered occurrence of [after] and the next [before].
class FieldAnchor {
  final String? after, before;
  final int occurrence;
  final bool required;
  const FieldAnchor(
      {this.after, this.before, this.occurrence = 1, this.required = true});

  FieldAnchor.fromJson(Json json)
      : after = field<String?>(json, 'after'),
        before = field<String?>(json, 'before'),
        occurrence = field<int>(json, 'occurrence'),
        required = field<bool>(json, 'required');

  Json toJson(String name) => {
        'field': name,
        'required': required,
        'after': after,
        'before': before,
        'occurrence': occurrence,
      };
}

final _digit = RegExp(r'\d');

// Grow the wording one word at a time until [accept] is satisfied. Words with
// digits are values that change between messages, so never learn them.
String? _wording(Iterable<String> words, String Function(String, String) join,
    bool Function(String) accept) {
  var text = '';
  String? first;
  for (final word in words) {
    if (_digit.hasMatch(word)) break;
    text = join(text, word);
    if (text.length > 120) break;
    first ??= text;
    if (accept(text)) return text;
  }
  return first;
}

/// Learns the stable wording around the selected text, or returns null when
/// the server could not find the same text again.
FieldAnchor? inferAnchor(String name, String message, int start, int end) {
  while (start < end && message[start].trim().isEmpty) start++;
  while (end > start && message[end - 1].trim().isEmpty) end--;
  if (start >= end) return null;
  final head = message.substring(0, start), tail = message.substring(end);

  String? after, before;
  var occurrence = 1;
  if (head.isNotEmpty) {
    final words = RegExp(r'\s*\S+\s*$|\s+$');
    Iterable<String> backwards() sync* {
      var rest = head;
      while (rest.isNotEmpty) {
        final match = words.firstMatch(rest)!;
        yield match[0]!;
        rest = rest.substring(0, match.start);
      }
    }

    after = _wording(backwards(), (text, word) => word + text,
        (text) => message.indexOf(text) == start - text.length);
    // Only a changing value comes first, so keep the punctuation beside it.
    after ??= RegExp(r'\D+$').firstMatch(head)?[0];
    if (after == null || after.length > 120) return null;
    for (var at = message.indexOf(after);
        at < start - after.length;
        at = message.indexOf(after, at + 1)) occurrence++;
    if (occurrence > 20) return null;
  }
  if (tail.isNotEmpty) {
    bool endsHere(String text) => message.indexOf(text, start) == end;
    before = _wording(
        RegExp(r'^\s+$|\s*\S+\s*').allMatches(tail).map((m) => m[0]!),
        (text, word) => text + word,
        endsHere);
    before ??= RegExp(r'^\D+').firstMatch(tail)?[0];
    if (before == null || before.length > 120 || !endsHere(before)) {
      // The server can read an amount without knowing what follows it.
      if (name != 'principal' && name != 'fee') return null;
      before = null;
    }
  }
  if (after == null && before == null) return null;
  return FieldAnchor(
      after: after,
      before: before,
      occurrence: occurrence,
      required: !_optionalByDefault.contains(name));
}

class FormatExample {
  final String message;
  final bool payment;

  /// The total the user expects, without a sign. An expense includes its fee.
  String amount;
  FormatExample(this.message, {required this.payment, this.amount = ''});

  FormatExample.fromJson(Json json)
      : message = field<String>(json, 'message'),
        payment = json['expected'] == 'payment',
        amount = (json['amount'] as String? ?? '').replaceFirst('-', '');

  Json toJson(bool income) => {
        'expected': payment ? 'payment' : 'not_payment',
        'message': message,
        if (payment) 'amount': (income ? '' : '-') + amount,
      };
}

class FormatDraft {
  String name = '', provider = '', sender = '';
  String? walletId, categoryId;
  bool income = false;
  String locale = 'en-GB';
  String timezone;
  int priority = 10;
  final List<String> requiredPhrases, excludedPhrases;
  final Json currencyAliases;
  final Map<String, FieldAnchor> fields;
  final List<FormatExample> examples;

  FormatDraft({required this.timezone})
      : requiredPhrases = [],
        excludedPhrases = ['failed', 'pending', 'declined', 'reversed'],
        currencyAliases = {
          'RWF': 'RWF',
          'FRW': 'RWF',
          'USD': 'USD',
          r'$': 'USD',
          'KES': 'KES',
          'KSH': 'KES',
        },
        fields = {},
        examples = [];

  FormatDraft.fromVersion(this.name, Json version)
      : provider = field<String>(version, 'provider'),
        sender = field<String>(version, 'sender'),
        walletId = field<String>(version, 'wallet_id'),
        categoryId = field<String>(version, 'fallback_category_id'),
        income = version['direction'] == 'income',
        locale = field<String>(version, 'locale'),
        timezone = field<String>(version, 'timezone'),
        priority = field<int>(version, 'priority'),
        requiredPhrases = List.from(version['required_phrases']),
        excludedPhrases = List.from(version['excluded_phrases']),
        currencyAliases = Map.of(field<Json>(version, 'currency_aliases')),
        fields = {
          for (final Json item in version['fields'])
            field<String>(item, 'field'): FieldAnchor.fromJson(item)
        },
        examples = [
          for (final Json item in version['examples'])
            FormatExample.fromJson(item)
        ];

  /// What is still missing before the server can evaluate this format.
  String? get incomplete {
    if (provider.trim().isEmpty || sender.trim().isEmpty)
      return 'Enter the provider and the message sender.';
    if (walletId == null || categoryId == null)
      return 'Choose a wallet and a category.';
    if (!fields.containsKey('principal') || !fields.containsKey('title'))
      return 'Highlight the amount and the title in a payment message.';
    return null;
  }

  Json definition() => {
        'provider': provider.trim(),
        'sender': sender.trim(),
        'wallet_id': walletId,
        'fallback_category_id': categoryId,
        'direction': income ? 'income' : 'expense',
        'locale': locale,
        'timezone': timezone,
        'priority': priority,
        'required_phrases': requiredPhrases,
        'excluded_phrases': excludedPhrases,
        'currency_aliases': currencyAliases,
        'fields': [for (final e in fields.entries) e.value.toJson(e.key)],
      };

  Json simulation(FormatExample example) => {
        'template': {
          'template_id': 'draft',
          'version': 1,
          'immutable': true,
          ...definition(),
        },
        'sender': sender.trim(),
        'received_at': DateTime.now().toUtc().toIso8601String(),
        'message': example.message,
        'rules': <Json>[],
      };
}

class TextSpanRange {
  final int start, end;
  const TextSpanRange(this.start, this.end);
  bool overlaps(TextSpanRange other) => start < other.end && other.start < end;
}

/// The server's decision about one example message.
class FormatPreview {
  final String status;
  final String? reason, title, amount, currency, fee, occurredAt;
  final List<String> missing, warnings;
  final String? templateId;
  final int? templateVersion;

  /// The transaction that the server would save.
  final Json? proposal;

  /// What each field means after the server cleaned it up.
  final Map<String, String?> values;

  /// Why the server chose the category.
  final Json? decision;

  /// Where each field was found, as offsets into the message.
  final Map<String, TextSpanRange> spans;

  FormatPreview.fromJson(String message, Json json)
      : status = field<String>(json, 'status'),
        reason = json['review_reason'],
        title = json['proposed_transaction']?['title'],
        amount = json['proposed_transaction']?['amount'],
        currency = json['proposed_transaction']?['currency'],
        fee = json['proposed_transaction']?['fee'],
        occurredAt = json['proposed_transaction']?['occurred_at'],
        decision = json['matched_reason'],
        templateId = json['template_id'],
        templateVersion = json['template_version'],
        proposal = json['proposed_transaction'],
        values = {
          for (final Json item in json['extractions'])
            field<String>(item, 'field'): item['normalized']
        },
        missing = List.from(json['missing_fields'] ?? []),
        warnings = List.from(field<List>(json, 'warnings')),
        spans = {
          for (final Json item in json['extractions'])
            field<String>(item, 'field'):
                _range(message, field<Json>(item, 'span'))
        };

  bool get matched => status == 'matched';

  bool passes(FormatExample example) {
    if (!example.payment) return !matched;
    return matched &&
        _cents(example.amount) == _cents(amount!.replaceFirst('-', ''));
  }
}

const _reasons = {
  'missing_required_field': 'some details were not found',
  'ambiguous_field': 'a detail could be read in more than one way',
  'currency_mismatch': 'the currency does not match the wallet',
  'wallet_mismatch': 'the wallet does not match',
  'no_template': 'no format fits the sender and wording',
  'non_payment': 'it contains wording to ignore',
  'template_tie': 'two formats with the same order fit',
  'rule_tie': 'two rules in the same position fit',
};
const _missing = {'principal': 'amount', 'event_time': 'date and time'};
const previewWarnings = {
  'fee_missing': 'No fee found.',
  'event_time_from_receipt': 'No date found, so the arrival time is used.',
  'uncategorized': 'The category needs review.',
  'possible_duplicate': 'This may be a duplicate.',
};

/// Explains a message that would not be saved.
String describeReview(FormatPreview result) {
  final missing =
      result.missing.map((name) => _missing[name] ?? name).join(', ');
  return '${result.status == 'rejected' ? 'Ignored' : 'Sent to review'}: '
      '${_reasons[result.reason] ?? 'it is unclear'}'
      '${missing.isEmpty ? '' : ' ($missing)'}.';
}

// 12.5 and 12.50 are the same amount. Compare text to avoid rounding.
String _cents(String amount) {
  final parts = amount.split('.');
  return parts.first + (parts.length > 1 ? parts[1] : '').padRight(2, '0');
}

// The contract counts UTF-8 bytes and Dart strings count UTF-16 units.
TextSpanRange _range(String message, Json span) {
  final bytes = utf8.encode(message);
  int offset(String key) =>
      utf8.decode(bytes.sublist(0, field<int>(span, key))).length;
  return TextSpanRange(offset('start'), offset('end'));
}

class MoneyCandidate extends TextSpanRange {
  final String text;
  final bool balance;
  const MoneyCandidate(super.start, super.end, this.text, this.balance);
}

/// Every number beside a known currency. These are only suggestions for the
/// user: the server decides which one is the amount.
List<MoneyCandidate> moneyCandidates(String message, Iterable<String> aliases) {
  final names = (aliases.toList()..sort((a, b) => b.length - a.length))
      .map(RegExp.escape)
      .join('|');
  const number = r'\d(?:[.,]?\d|[   ](?=\d{3}(?!\d))\d)*';
  return [
    for (final match in RegExp(
            '(?:$names)\\s*$number|$number\\s*(?:$names)(?![\\p{L}\\p{N}])',
            caseSensitive: false,
            unicode: true)
        .allMatches(message))
      MoneyCandidate(
          match.start,
          match.end,
          match[0]!,
          RegExp(r'\bbal(ance)?\b[^\d.;\n]*$', caseSensitive: false)
              .hasMatch(message.substring(0, match.start)))
  ];
}

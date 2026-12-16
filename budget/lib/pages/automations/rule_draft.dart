import '../../struct/server/models.dart';

const weekdays = {
  'mon': 'Mon',
  'tue': 'Tue',
  'wed': 'Wed',
  'thu': 'Thu',
  'fri': 'Fri',
  'sat': 'Sat',
  'sun': 'Sun',
};

class ContactAlias {
  String provider, value;
  bool verified;
  ContactAlias({this.provider = '', this.value = '', this.verified = false});
  Json toJson() => {
        'provider': provider.trim(),
        'value': value.trim(),
        'verified': verified
      };
}

/// A person or shop, named by the exact identifiers in payment messages.
class SmsContact {
  final String? id;
  final int version;
  String name;
  String? expenseCategoryId, incomeCategoryId;
  final List<ContactAlias> aliases;

  SmsContact()
      : id = null,
        version = 0,
        name = '',
        aliases = [ContactAlias()];
  SmsContact.fromJson(Json json)
      : id = field<String>(json, 'id'),
        version = field<int>(json, 'version'),
        name = field<String>(json, 'name'),
        expenseCategoryId = field<String?>(json, 'expense_category_id'),
        incomeCategoryId = field<String?>(json, 'income_category_id'),
        aliases = [
          for (final Json alias in json['aliases'])
            ContactAlias(
                provider: field<String>(alias, 'provider'),
                value: field<String>(alias, 'value'),
                verified: field<bool>(alias, 'verified'))
        ];

  String? category(bool income) =>
      income ? incomeCategoryId : expenseCategoryId;

  Json toJson() => {
        if (id != null) 'expected_version': version,
        'name': name.trim(),
        'expense_category_id': expenseCategoryId,
        'income_category_id': incomeCategoryId,
        'aliases': [for (final alias in aliases) alias.toJson()],
      };

  String? get problem {
    if (name.trim().isEmpty) return 'Enter a name.';
    if (aliases.any((a) => a.provider.trim().isEmpty || a.value.trim().isEmpty))
      return 'Complete or remove each identifier.';
    return null;
  }
}

/// Picks a category when every condition fits. Conditions keep the contract's
/// JSON shape, so a condition this screen cannot edit is still preserved.
class SmsRule {
  final String? id;
  final int version;
  final int priority;
  String name;
  bool enabled, income;
  String? categoryId;
  final List<Json> conditions;

  /// A new rule goes last, which is where the server puts it.
  SmsRule.last(List<SmsRule> rules)
      : id = null,
        version = 1,
        priority =
            rules.fold(0, (p, r) => r.priority > p ? r.priority : p) + 10,
        name = '',
        enabled = true,
        income = false,
        conditions = [];
  SmsRule.fromJson(Json json)
      : id = field<String>(json, 'rule_id'),
        version = field<int>(json, 'version'),
        priority = field<int>(json, 'priority'),
        name = field<String>(json, 'name'),
        enabled = field<bool>(json, 'enabled'),
        income = json['direction'] == 'income',
        categoryId = field<String>(json, 'target_category_id'),
        conditions = [for (final Json c in json['conditions']) Map.of(c)];

  Json get _fields => {
        'name': name.trim(),
        'enabled': enabled,
        'conditions': conditions,
        'target_category_id': categoryId,
        'direction': income ? 'income' : 'expense',
      };

  /// The body that saves this rule.
  Json toJson() => id == null
      ? _fields
      : {..._fields, 'expected_version': version, 'priority': priority};

  /// The form that a simulation needs.
  Json toDefinition() => {
        ..._fields,
        'rule_id': id ?? 'draft',
        'version': version,
        'priority': priority
      };

  SmsRule copy() => SmsRule._copy(this);
  SmsRule._copy(SmsRule other)
      : id = other.id,
        version = other.version,
        priority = other.priority,
        name = other.name,
        enabled = other.enabled,
        income = other.income,
        categoryId = other.categoryId,
        conditions = [for (final c in other.conditions) Map.of(c)];

  String? get problem {
    if (name.trim().isEmpty) return 'Enter a name.';
    if (categoryId == null) return 'Choose a category.';
    if (conditions.isEmpty) return 'Add at least one condition.';
    for (final condition in conditions) {
      final text = _conditionProblem(condition);
      if (text != null) return text;
    }
    return null;
  }
}

final _amount = RegExp(r'^(0|[1-9]\d{0,17})(\.\d{1,2})?$');
final _clock = RegExp(r'^([01]\d|2[0-3]):[0-5]\d$');

String? _conditionProblem(Json c) {
  switch (c['type']) {
    case 'contact':
      return c['contact_id'] == null ? 'Choose a contact.' : null;
    case 'provider':
      return (c['provider'] as String).trim().isEmpty
          ? 'Enter the provider.'
          : null;
    case 'amount':
      final low = c['minimum'] as String?, high = c['maximum'] as String?;
      if (low == null && high == null)
        return 'Enter the lowest or the highest amount.';
      if ([low, high].any((v) => v != null && !_amount.hasMatch(v)))
        return 'Use digits only for amounts, such as 2000 or 12.50.';
      return low != null && high != null && _minor(low) > _minor(high)
          ? 'The lowest amount is above the highest.'
          : null;
    case 'weekday':
      return (c['days'] as List).isEmpty ? 'Choose at least one day.' : null;
    case 'local_time':
      if (!_clock.hasMatch(c['start']) || !_clock.hasMatch(c['end']))
        return 'Write times as 24-hour clock times, such as 11:30.';
      return c['start'] == c['end']
          ? 'The start and end times must differ.'
          : null;
  }
  return null;
}

BigInt _minor(String value) {
  final parts = value.split('.');
  return BigInt.parse(
      parts.first + (parts.length > 1 ? parts[1] : '').padRight(2, '0'));
}

/// Names for the records that rules refer to.
class RuleNames {
  final List<ServerWallet> wallets;
  final List<ServerCategory> categories;
  final List<SmsContact> contacts;
  const RuleNames(this.wallets, this.categories, this.contacts);

  String category(String? id) =>
      categories.where((c) => c.id == id).firstOrNull?.name ??
      'Deleted category';
  String wallet(String? id) =>
      wallets.where((w) => w.id == id).firstOrNull?.name ?? 'Deleted wallet';
  SmsContact? contact(String? id) =>
      contacts.where((c) => c.id == id).firstOrNull;

  String condition(Json c) {
    switch (c['type']) {
      case 'contact':
        return 'Contact is ${contact(c['contact_id'])?.name ?? 'deleted'}';
      case 'wallet':
        return 'Wallet is ${wallet(c['wallet_id'])}';
      case 'provider':
        return 'Provider is ${c['provider']}';
      case 'direction':
        return c['direction'] == 'income' ? 'Money in' : 'Money out';
      case 'currency':
        return 'Currency is ${c['currency']}';
      case 'amount':
        final low = c['minimum'], high = c['maximum'];
        return low == null
            ? 'Amount up to $high ${c['currency']}'
            : high == null
                ? 'Amount from $low ${c['currency']}'
                : 'Amount from $low to $high ${c['currency']}';
      case 'weekday':
        return 'Day is ${(c['days'] as List).map((d) => weekdays[d]).join(', ')}';
      case 'local_time':
        return 'Time from ${c['start']} until ${c['end']} (${c['timezone']})';
    }
    return '${c['type']}';
  }

  /// Warnings about rules that compete with [rule]. These explain the order.
  /// The server makes the actual decision.
  List<String> warnings(SmsRule rule, List<SmsRule> all) {
    if (!rule.enabled) return const [];
    final fixed = rule.conditions
        .where((c) => c['type'] == 'contact')
        .map((c) => contact(c['contact_id']))
        .where((c) => c?.category(rule.income) != null)
        .firstOrNull;
    return [
      if (!categories.any((c) => c.id == rule.categoryId))
        'Its category was deleted, so this rule is never used.',
      if (fixed != null)
        'Never used: ${fixed.name} always goes to '
            '${category(fixed.category(rule.income))}.',
      for (final other in all)
        if (other.id != rule.id && other.enabled && _overlap(rule, other))
          if (other.priority == rule.priority)
            'Same position as “${other.name}”. A payment that fits both goes to review.'
          else if (other.priority < rule.priority)
            '“${other.name}” wins when both fit.',
    ];
  }

  bool _overlap(SmsRule a, SmsRule b) =>
      a.income == b.income &&
      !a.conditions.any((x) => b.conditions.any((y) => _disjoint(x, y)));

  String? _currency(Json c) => c['type'] == 'wallet'
      ? wallets.where((w) => w.id == c['wallet_id']).firstOrNull?.currency
      : c['currency'];

  // True only when no payment can satisfy both conditions.
  bool _disjoint(Json a, Json b) {
    final first = _currency(a), second = _currency(b);
    if (first != null && second != null && first != second) return true;
    if (a['type'] != b['type']) return false;
    switch (a['type']) {
      case 'contact':
        return a['contact_id'] != b['contact_id'];
      case 'wallet':
        return a['wallet_id'] != b['wallet_id'];
      case 'provider':
        String key(Json c) => (c['provider'] as String).trim().toLowerCase();
        return key(a) != key(b);
      case 'amount':
        bool above(Json x, Json y) =>
            x['minimum'] != null &&
            y['maximum'] != null &&
            _minor(x['minimum']) > _minor(y['maximum']);
        return above(a, b) || above(b, a);
      case 'weekday':
        return !(a['days'] as List).any((b['days'] as List).contains);
      case 'local_time':
        // A window contains its start, so two windows meet only if one holds
        // the start of the other.
        bool holds(Json window, String time) {
          final String start = window['start'], end = window['end'];
          final from = time.compareTo(start) >= 0, to = time.compareTo(end) < 0;
          return start.compareTo(end) < 0 ? from && to : from || to;
        }
        return a['timezone'] == b['timezone'] &&
            !holds(a, b['start']) &&
            !holds(b, a['start']);
    }
    return false;
  }
}

typedef Json = Map<String, dynamic>;

T field<T>(Json object, String key) {
  final value = object[key];
  if (value is! T) throw FormatException('Invalid field $key');
  return value;
}

String _id(Json object, String key) {
  final value = field<String>(object, key);
  if (value.isEmpty || value.length > 128)
    throw FormatException('Invalid $key');
  return value;
}

// The server leaves out a link that is not set.
String? _link(Json object, String key) =>
    object[key] == null ? null : _id(object, key);

List<String> _links(Json object, String key) =>
    field<List>(object, key).cast<String>().toList();

DateTime _instant(Json object, String key) {
  final value = field<String>(object, key);
  if (!RegExp(r'(Z|[+-]\d\d:\d\d)$').hasMatch(value))
    throw const FormatException('Missing time zone');
  return DateTime.parse(value).toUtc();
}

DateTime? _instantOrNull(Json object, String key) =>
    object[key] == null ? null : _instant(object, key);

String revision(Json object, String key, {bool allowZero = false}) {
  final value = field<String>(object, key);
  if (!RegExp(r'^(0|[1-9][0-9]{0,18})$').hasMatch(value) ||
      (!allowZero && value == '0')) throw FormatException('Invalid $key');
  return value;
}

class ServerIdentity {
  final String id, email, timezone;
  ServerIdentity.fromJson(Json json)
      : id = _id(json, 'id'),
        email = field<String>(json, 'email'),
        timezone = field<String>(json, 'timezone');

  String get cacheKey => 'cashew.hosted.v1.' + Uri.encodeComponent(id);
}

const currencies = ['RWF', 'USD', 'KES'];

String _currency(Json json) {
  final code = field<String>(json, 'currency');
  if (!currencies.contains(code))
    throw const FormatException('Unknown currency');
  return code;
}

class Money {
  final String decimal, currency;
  Money(this.decimal, this.currency) {
    final pattern = currency == 'RWF'
        ? r'^-?(0|[1-9]\d{0,17})$'
        : r'^-?(0|[1-9]\d{0,17})(\.\d{1,2})?$';
    if (!currencies.contains(currency) || !RegExp(pattern).hasMatch(decimal)) {
      throw const FormatException('Invalid money');
    }
  }
  BigInt get minor {
    final parts = decimal.split('.');
    final fraction = currency == 'RWF'
        ? ''
        : (parts.length == 2 ? parts[1] : '').padRight(2, '0');
    return BigInt.parse(parts[0] + fraction);
  }

  static String display(BigInt minor, String currency) {
    final scale = currency == 'RWF' ? 0 : 2;
    final digits = minor.abs().toString().padLeft(scale + 1, '0');
    final split = digits.length - scale;
    final whole = digits
        .substring(0, split)
        .replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');
    return (minor.isNegative ? '−' : '') +
        whole +
        (scale == 0 ? '' : '.' + digits.substring(split)) +
        ' ' +
        currency;
  }
}

enum RecordKind {
  wallet('wallet'),
  category('category'),
  transaction('transaction'),
  smsImport('sms_import'),
  objective('objective'),
  budget('budget'),
  categoryLimit('category_limit'),
  associatedTitle('associated_title'),
  recurrence('recurrence'),
  scannerDraft('scanner_draft'),
  setting('setting');

  final String wire;
  const RecordKind(this.wire);
  static RecordKind parse(Object? wire) =>
      values.firstWhere((kind) => kind.wire == wire,
          orElse: () => throw const FormatException('Unknown entity'));
}

abstract class ServerRecord {
  final String id, version;
  // Kept whole, so a field this version does not know survives in the cache.
  final Json _json;
  ServerRecord(Json json)
      : id = _id(json, 'id'),
        version = revision(json, 'version'),
        _json = json;
  RecordKind get kind;
  Json toJson() => {..._json};
  static ServerRecord read(RecordKind kind, Json json) {
    switch (kind) {
      case RecordKind.wallet:
        return ServerWallet(json);
      case RecordKind.category:
        return ServerCategory(json);
      case RecordKind.transaction:
        return ServerTransaction(json);
      case RecordKind.smsImport:
        return SmsImport(json);
      case RecordKind.objective:
        return ServerObjective(json);
      case RecordKind.budget:
        return ServerBudget(json);
      case RecordKind.categoryLimit:
        return ServerCategoryLimit(json);
      case RecordKind.associatedTitle:
        return ServerAssociatedTitle(json);
      case RecordKind.recurrence:
        return ServerRecurrence(json);
      case RecordKind.scannerDraft:
        return ServerScannerDraft(json);
      case RecordKind.setting:
        return ServerSetting(json);
    }
  }
}

class ServerWallet extends ServerRecord {
  final String name, currency;
  ServerWallet(Json json)
      : name = field<String>(json, 'name'),
        currency = _currency(json),
        super(json);
  @override
  RecordKind get kind => RecordKind.wallet;
}

class ServerCategory extends ServerRecord {
  final String name;
  final bool income;
  final String? parentId;
  ServerCategory(Json json)
      : name = field<String>(json, 'name'),
        income = field<bool>(json, 'income'),
        parentId = _link(json, 'parent_category_id'),
        super(json);

  // Balance corrections and transfers. They change a wallet's balance but are
  // neither spending nor income.
  static const reserved = {'0', '0-income'};
  bool get isReserved => reserved.contains(id);
  @override
  RecordKind get kind => RecordKind.category;
}

class ServerTransaction extends ServerRecord {
  final String title, note, walletId, categoryId, source, timestamp;
  final DateTime occurredAt;
  final bool income, paid, needsReview, skipped;
  final Money amount;
  final Money? fee;
  final String? subcategoryId, objectiveId, objectiveLoanId, budgetId;
  final String? debtKind; // credit or debt
  final String? transferId, transferSide, recurrenceId;
  final DateTime? originalDueAt;
  ServerTransaction(Json json)
      : title = field<String>(json, 'title'),
        note = field<String>(json, 'note'),
        walletId = _id(json, 'wallet_id'),
        categoryId = _id(json, 'category_id'),
        source = field<String>(json, 'source'),
        timestamp = field<String>(json, 'occurred_at'),
        occurredAt = _instant(json, 'occurred_at'),
        income = field<bool>(json, 'income'),
        paid = field<bool>(json, 'paid'),
        needsReview = field<bool>(json, 'needs_review'),
        skipped = field<bool?>(json, 'skipped') ?? false,
        subcategoryId = _link(json, 'subcategory_id'),
        objectiveId = _link(json, 'objective_id'),
        objectiveLoanId = _link(json, 'objective_loan_id'),
        budgetId = _link(json, 'budget_id'),
        debtKind = _link(json, 'kind'),
        transferId = _link(json, 'transfer_id'),
        transferSide = _link(json, 'transfer_side'),
        recurrenceId = _link(json, 'recurrence_id'),
        originalDueAt = _instantOrNull(json, 'original_due_at'),
        amount = Money(field<String>(json, 'amount'), _currency(json)),
        fee = json.containsKey('fee') && json['fee'] == null
            ? null
            : Money(field<String>(json, 'fee'), _currency(json)),
        super(json) {
    if (!['manual', 'sms'].contains(source) ||
        amount.minor == BigInt.zero ||
        amount.minor.isNegative == income ||
        fee?.minor.isNegative == true ||
        (transferId == null) != (transferSide == null) ||
        (recurrenceId != null && originalDueAt == null))
      throw const FormatException('Invalid transaction');
  }

  // Paid entries only, without corrections and transfers.
  bool get countsInTotals =>
      paid && !ServerCategory.reserved.contains(categoryId);

  @override
  RecordKind get kind => RecordKind.transaction;
}

// Where an automated transaction came from. It has the transaction's ID and is
// stored beside it, so transaction records keep their existing shape.
class SmsImport extends ServerRecord {
  final String receiptId, sender, strategy;
  final String? template, contactId, ruleId;
  final int? ruleVersion;
  final String receivedAt;
  SmsImport(Json json)
      : receiptId = _id(json, 'receipt_id'),
        sender = field<String>(json, 'sender'),
        strategy = field<String>(json, 'strategy'),
        template = field<String?>(json, 'template'),
        contactId = field<String?>(json, 'contact_id'),
        ruleId = field<String?>(json, 'rule_id'),
        ruleVersion = field<int?>(json, 'rule_version'),
        receivedAt = field<String>(json, 'received_at'),
        super(json);
  @override
  RecordKind get kind => RecordKind.smsImport;
}

class ServerObjective extends ServerRecord {
  final String name, type, walletId; // type: goal, loan or savings
  final bool income, archived;
  final Money target;
  final DateTime? endAt;
  ServerObjective(Json json)
      : name = field<String>(json, 'name'),
        type = field<String>(json, 'type'),
        walletId = _id(json, 'wallet_id'),
        income = field<bool>(json, 'income'),
        archived = field<bool>(json, 'archived'),
        target = Money(field<String>(json, 'target_amount'), _currency(json)),
        endAt = _instantOrNull(json, 'end_at'),
        super(json);
  @override
  RecordKind get kind => RecordKind.objective;
}

class ServerBudget extends ServerRecord {
  final String name, walletId;
  final bool income, archived, addedTransactionsOnly, absoluteLimit;
  final Money amount;
  final DateTime startAt, endAt;
  final String? periodUnit;
  final int? periodLength;
  final List<String> walletIds, categoryIds, excludedCategoryIds;
  // May still name a transaction that was deleted later.
  final List<String> excludedTransactionIds;
  ServerBudget(Json json)
      : name = field<String>(json, 'name'),
        walletId = _id(json, 'wallet_id'),
        income = field<bool>(json, 'income'),
        archived = field<bool>(json, 'archived'),
        addedTransactionsOnly = field<bool>(json, 'added_transactions_only'),
        absoluteLimit = field<bool>(json, 'absolute_limit'),
        amount = Money(field<String>(json, 'amount'), _currency(json)),
        startAt = _instant(json, 'start_at'),
        endAt = _instant(json, 'end_at'),
        periodUnit = field<String?>(json, 'period_unit'),
        periodLength = field<int?>(json, 'period_length'),
        walletIds = _links(json, 'wallet_ids'),
        categoryIds = _links(json, 'category_ids'),
        excludedCategoryIds = _links(json, 'excluded_category_ids'),
        excludedTransactionIds = _links(json, 'excluded_transaction_ids'),
        super(json);
  @override
  RecordKind get kind => RecordKind.budget;
}

class ServerCategoryLimit extends ServerRecord {
  final String budgetId, categoryId, walletId;
  final bool income;
  final Money amount;
  ServerCategoryLimit(Json json)
      : budgetId = _id(json, 'budget_id'),
        categoryId = _id(json, 'category_id'),
        walletId = _id(json, 'wallet_id'),
        income = field<bool>(json, 'income'),
        amount = Money(field<String>(json, 'amount'), _currency(json)),
        super(json);
  @override
  RecordKind get kind => RecordKind.categoryLimit;
}

class ServerAssociatedTitle extends ServerRecord {
  final String title, categoryId;
  final bool exactMatch;
  ServerAssociatedTitle(Json json)
      : title = field<String>(json, 'title'),
        categoryId = _id(json, 'category_id'),
        exactMatch = field<bool>(json, 'exact_match'),
        super(json);
  @override
  RecordKind get kind => RecordKind.associatedTitle;
}

// A schedule. The server alone creates its transactions.
class ServerRecurrence extends ServerRecord {
  final String title, walletId, categoryId, type; // repetitive or subscription
  final String? subcategoryId, objectiveId;
  final bool income, active;
  final Money amount;
  final String periodUnit;
  final int periodLength;
  final DateTime startsAt, nextAt;
  final DateTime? endsAt;
  ServerRecurrence(Json json)
      : title = field<String>(json, 'title'),
        walletId = _id(json, 'wallet_id'),
        categoryId = _id(json, 'category_id'),
        type = field<String>(json, 'kind'),
        subcategoryId = _link(json, 'subcategory_id'),
        objectiveId = _link(json, 'objective_id'),
        income = field<bool>(json, 'income'),
        active = field<bool>(json, 'active'),
        amount = Money(field<String>(json, 'amount'), _currency(json)),
        periodUnit = field<String>(json, 'period_unit'),
        periodLength = field<int>(json, 'period_length'),
        startsAt = _instant(json, 'starts_at'),
        nextAt = _instant(json, 'next_at'),
        endsAt = _instantOrNull(json, 'ends_at'),
        super(json);
  @override
  RecordKind get kind => RecordKind.recurrence;
}

// An old email scanner, kept as a disabled draft.
class ServerScannerDraft extends ServerRecord {
  final String name, walletId, categoryId;
  final bool income;
  ServerScannerDraft(Json json)
      : name = field<String>(json, 'name'),
        walletId = _id(json, 'wallet_id'),
        categoryId = _id(json, 'category_id'),
        income = field<bool>(json, 'income'),
        super(json);
  @override
  RecordKind get kind => RecordKind.scannerDraft;
}

// The ID is the preference name.
class ServerSetting extends ServerRecord {
  final Object value;
  ServerSetting(Json json)
      : value = field<Object>(json, 'value'),
        super(json);
  @override
  RecordKind get kind => RecordKind.setting;
}

class BudgetSnapshot {
  final String cursor;
  // Parents come before the records that name them.
  final List<ServerRecord> records;
  BudgetSnapshot(this.cursor, this.records);

  static const _lists = {
    'wallets': RecordKind.wallet,
    'categories': RecordKind.category,
    'objectives': RecordKind.objective,
    'budgets': RecordKind.budget,
    'category_limits': RecordKind.categoryLimit,
    'associated_titles': RecordKind.associatedTitle,
    'recurrences': RecordKind.recurrence,
    'scanner_drafts': RecordKind.scannerDraft,
    'transactions': RecordKind.transaction,
    'sms_imports': RecordKind.smsImport,
    'settings': RecordKind.setting,
  };
  // Every server has these four. A missing later list has no records.
  static const _required = {
    'wallets',
    'categories',
    'transactions',
    'sms_imports'
  };
  factory BudgetSnapshot.fromJson(Json json) =>
      BudgetSnapshot(revision(json, 'cursor', allowZero: true), [
        for (final MapEntry(key: name, value: kind) in _lists.entries)
          if (_required.contains(name) || json.containsKey(name))
            for (final row in field<List>(json, name).cast<Json>())
              ServerRecord.read(kind, row),
      ]);

  List<T> _all<T>() => records.whereType<T>().toList();
  late final wallets = _all<ServerWallet>();
  late final categories = _all<ServerCategory>();
  late final objectives = _all<ServerObjective>();
  late final budgets = _all<ServerBudget>();
  late final categoryLimits = _all<ServerCategoryLimit>();
  late final associatedTitles = _all<ServerAssociatedTitle>();
  late final recurrences = _all<ServerRecurrence>();
  late final scannerDrafts = _all<ServerScannerDraft>();
  // Newest first.
  late final transactions = _all<ServerTransaction>()
    ..sort((a, b) {
      final byTime = b.occurredAt.compareTo(a.occurredAt);
      return byTime == 0 ? a.id.compareTo(b.id) : byTime;
    });
  // By transaction ID.
  late final imports = {for (final r in _all<SmsImport>()) r.id: r};
  late final settings = {for (final r in _all<ServerSetting>()) r.id: r.value};

  // Throws when a record names a parent that is missing or does not agree with
  // it, so an incomplete download never replaces a good one.
  void validate() {
    final walletCurrency = {for (final w in wallets) w.id: w.currency};
    final direction = {for (final c in categories) c.id: c.income};
    final objectiveIds = {for (final o in objectives) o.id};
    final budgetIds = {for (final b in budgets) b.id};
    final transactionIds = {for (final t in transactions) t.id};
    void check(ServerRecord r, bool valid) {
      if (!valid) throw FormatException('Invalid ${r.kind.wire} reference');
    }

    bool optional(Set<String> ids, String? id) =>
        id == null || ids.contains(id);
    bool matches(String? category, bool income) =>
        category == null || direction[category] == income;
    for (final r in records) {
      switch (r) {
        case ServerCategory():
          check(r, matches(r.parentId, r.income));
        case ServerTransaction():
          check(
              r,
              walletCurrency[r.walletId] == r.amount.currency &&
                  direction[r.categoryId] == r.income &&
                  matches(r.subcategoryId, r.income) &&
                  optional(objectiveIds, r.objectiveId) &&
                  optional(objectiveIds, r.objectiveLoanId) &&
                  optional(budgetIds, r.budgetId));
        case SmsImport():
          check(r, transactionIds.contains(r.id));
        case ServerObjective():
          check(r, walletCurrency[r.walletId] == r.target.currency);
        case ServerBudget():
          check(
              r,
              [r.walletId, ...r.walletIds]
                      .every((id) => walletCurrency[id] == r.amount.currency) &&
                  [...r.categoryIds, ...r.excludedCategoryIds]
                      .every((id) => direction[id] == r.income));
        case ServerCategoryLimit():
          check(
              r,
              budgetIds.contains(r.budgetId) &&
                  direction[r.categoryId] == r.income &&
                  walletCurrency[r.walletId] == r.amount.currency);
        case ServerAssociatedTitle():
          check(r, direction.containsKey(r.categoryId));
        case ServerRecurrence():
          check(
              r,
              walletCurrency[r.walletId] == r.amount.currency &&
                  direction[r.categoryId] == r.income &&
                  matches(r.subcategoryId, r.income) &&
                  optional(objectiveIds, r.objectiveId));
        case ServerScannerDraft():
          check(
              r,
              walletCurrency.containsKey(r.walletId) &&
                  direction[r.categoryId] == r.income);
        default:
      }
    }
  }
}

class BudgetChange {
  final RecordKind kind;
  final String id, version;
  final ServerRecord? record;
  BudgetChange._(this.kind, this.id, this.version, this.record);
  factory BudgetChange.fromJson(Json json) {
    final kind = RecordKind.parse(json['entity']);
    final id = _id(json, 'id'), version = revision(json, 'version');
    if (json['op'] == 'delete' && !json.containsKey('record'))
      return BudgetChange._(kind, id, version, null);
    if (json['op'] != 'upsert') throw const FormatException('Unknown change');
    final record = ServerRecord.read(kind, field<Json>(json, 'record'));
    if (record.id != id || record.version != version)
      throw const FormatException('Change mismatch');
    return BudgetChange._(kind, id, version, record);
  }
}

class ChangePage {
  final String cursor;
  final bool hasMore;
  final List<BudgetChange> changes;
  ChangePage.fromJson(Json json)
      : cursor = revision(json, 'cursor', allowZero: true),
        hasMore = field<bool>(json, 'has_more'),
        changes = field<List>(json, 'changes')
            .cast<Json>()
            .map(BudgetChange.fromJson)
            .toList();
}

// A phone credential. The token itself is never part of this record.
class SmsDevice {
  final String id, name, source, walletId, status;
  final DateTime expiresAt;
  final String? lastReceiptState;
  final DateTime? lastReceiptAt, lastSeenAt;
  final int? pendingCount;
  SmsDevice._(
      this.id,
      this.name,
      this.source,
      this.walletId,
      this.status,
      this.expiresAt,
      this.lastReceiptState,
      this.lastReceiptAt,
      this.lastSeenAt,
      this.pendingCount);
  factory SmsDevice.fromJson(Json json) {
    final last = field<Json?>(json, 'last_receipt');
    final seen = field<String?>(json, 'last_used_at');
    return SmsDevice._(
        _id(json, 'id'),
        field<String>(json, 'name'),
        field<String>(json, 'source'),
        _id(json, 'wallet_id'),
        field<String>(json, 'status'),
        DateTime.parse(field<String>(json, 'expires_at')),
        last == null ? null : field<String>(last, 'state'),
        last == null
            ? null
            : DateTime.parse(field<String>(last, 'received_at')),
        seen == null ? null : DateTime.parse(seen),
        field<int?>(json, 'pending_count'));
  }
  bool get active => status == 'active';
}

// Returned once by the server. Show the token, then drop this object.
class IssuedDevice {
  final String token, submitUrl;
  IssuedDevice.fromJson(Json json)
      : token = field<String>(json, 'token'),
        submitUrl = field<String>(json, 'submit_url');
}

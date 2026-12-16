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

enum RecordKind { wallet, category, transaction }

abstract class ServerRecord {
  final String id, version;
  ServerRecord(Json json)
      : id = _id(json, 'id'),
        version = revision(json, 'version');
  RecordKind get kind;
  Json toJson();
  static ServerRecord read(RecordKind kind, Json json) {
    switch (kind) {
      case RecordKind.wallet:
        return ServerWallet(json);
      case RecordKind.category:
        return ServerCategory(json);
      case RecordKind.transaction:
        return ServerTransaction(json);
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
  @override
  Json toJson() =>
      {'id': id, 'version': version, 'name': name, 'currency': currency};
}

class ServerCategory extends ServerRecord {
  final String name;
  final bool income;
  ServerCategory(Json json)
      : name = field<String>(json, 'name'),
        income = field<bool>(json, 'income'),
        super(json);
  @override
  RecordKind get kind => RecordKind.category;
  @override
  Json toJson() =>
      {'id': id, 'version': version, 'name': name, 'income': income};
}

class ServerTransaction extends ServerRecord {
  final String title, note, walletId, categoryId, source, timestamp;
  final bool income, paid, needsReview;
  final Money amount;
  final Money? fee;
  ServerTransaction(Json json)
      : title = field<String>(json, 'title'),
        note = field<String>(json, 'note'),
        walletId = _id(json, 'wallet_id'),
        categoryId = _id(json, 'category_id'),
        source = field<String>(json, 'source'),
        timestamp = field<String>(json, 'occurred_at'),
        income = field<bool>(json, 'income'),
        paid = field<bool>(json, 'paid'),
        needsReview = field<bool>(json, 'needs_review'),
        amount = Money(field<String>(json, 'amount'), _currency(json)),
        fee = json.containsKey('fee') && json['fee'] == null
            ? null
            : Money(field<String>(json, 'fee'), _currency(json)),
        super(json) {
    if (!['manual', 'sms'].contains(source) ||
        !occurredAt.isUtc ||
        amount.minor == BigInt.zero ||
        amount.minor.isNegative == income ||
        fee?.minor.isNegative == true)
      throw const FormatException('Invalid transaction');
  }
  DateTime get occurredAt {
    if (!RegExp(r'(Z|[+-]\d\d:\d\d)$').hasMatch(timestamp))
      throw const FormatException('Missing time zone');
    return DateTime.parse(timestamp).toUtc();
  }

  @override
  RecordKind get kind => RecordKind.transaction;
  @override
  Json toJson() => {
        'id': id,
        'version': version,
        'title': title,
        'note': note,
        'wallet_id': walletId,
        'category_id': categoryId,
        'source': source,
        'occurred_at': timestamp,
        'income': income,
        'paid': paid,
        'needs_review': needsReview,
        'amount': amount.decimal,
        'currency': amount.currency,
        'fee': fee?.decimal,
      };
}

class BudgetSnapshot {
  final String cursor;
  final List<ServerWallet> wallets;
  final List<ServerCategory> categories;
  final List<ServerTransaction> transactions;
  BudgetSnapshot(this.cursor, this.wallets, this.categories, this.transactions);
  factory BudgetSnapshot.fromJson(Json json) => BudgetSnapshot(
        revision(json, 'cursor', allowZero: true),
        field<List>(json, 'wallets')
            .cast<Json>()
            .map(ServerWallet.new)
            .toList(),
        field<List>(json, 'categories')
            .cast<Json>()
            .map(ServerCategory.new)
            .toList(),
        field<List>(json, 'transactions')
            .cast<Json>()
            .map(ServerTransaction.new)
            .toList(),
      );
}

class BudgetChange {
  final RecordKind kind;
  final String id, version;
  final ServerRecord? record;
  BudgetChange._(this.kind, this.id, this.version, this.record);
  factory BudgetChange.fromJson(Json json) {
    final kind = RecordKind.values.firstWhere((e) => e.name == json['entity'],
        orElse: () => throw const FormatException('Unknown entity'));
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
  final DateTime? lastReceiptAt;
  SmsDevice._(this.id, this.name, this.source, this.walletId, this.status,
      this.expiresAt, this.lastReceiptState, this.lastReceiptAt);
  factory SmsDevice.fromJson(Json json) {
    final last = field<Json?>(json, 'last_receipt');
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
            : DateTime.parse(field<String>(last, 'received_at')));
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

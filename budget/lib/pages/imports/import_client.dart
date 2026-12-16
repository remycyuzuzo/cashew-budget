import 'dart:convert';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'backup.dart';

class ImportIssue {
  final bool blocks;
  final String table, id, code;
  ImportIssue(Json json)
      : blocks = json['level'] == 'error',
        table = field<String>(json, 'table'),
        id = field<String>(json, 'source_id'),
        code = field<String>(json, 'code');
}

class ImportReport {
  final bool ready;
  final int errors, warnings;

  /// At most 200, errors first.
  final List<ImportIssue> issues;

  /// Per table: expected, received, excluded, skipped and imported.
  final Map<String, Json> tables;

  /// Paid and upcoming amounts after conversion, by wallet ID.
  final Map<String, ({String paid, String upcoming})> balances;
  ImportReport(Json json)
      : ready = field<bool>(json, 'ready'),
        errors = field<int>(json, 'errors'),
        warnings = field<int>(json, 'warnings'),
        issues = field<List>(json, 'issues')
            .cast<Json>()
            .map(ImportIssue.new)
            .toList(),
        tables = field<Json>(json, 'tables').cast<String, Json>(),
        balances = {
          for (final b in field<List>(json, 'balances').cast<Json>())
            field<String>(b, 'wallet_id'): (
              paid: field<String>(field<Json>(b, 'paid'), 'target'),
              upcoming: field<String>(field<Json>(b, 'upcoming'), 'target')
            )
        };
}

class ImportState {
  final String id;
  final bool committed;
  final Map<String, int> expected, received;
  final ImportReport? report;
  final String? committedAt;
  ImportState(Json json)
      : id = field<String>(json, 'id'),
        committed = json['status'] == 'committed',
        committedAt = field<String?>(json, 'committed_at'),
        expected = field<Json>(json, 'expected').cast<String, int>(),
        received = field<Json>(json, 'received').cast<String, int>(),
        report = json['report'] == null
            ? null
            : ImportReport(json['report'] as Json);

  double get progress {
    int sum(Map<String, int> counts) => counts.values.fold(0, (a, b) => a + b);
    final all = sum(expected);
    return all == 0 ? 1 : sum(received) / all;
  }
}

class ImportClient {
  final BudgetApi api;
  final String owner;
  ImportClient(this.api, this.owner);

  // The server refuses a request over 32 KB.
  static const _maxBytes = 30000, _maxRows = 500;

  Future<ImportState> _post(String path, Json body) async => ImportState(
      await api.send('POST', '/api/v1/imports$path', owner: owner, body: body)
          as Json);

  /// Starts an import, or finds the one already started from the same file.
  Future<ImportState> start(Backup backup) => _post('', {
        'source_schema': backupSchema,
        'source_fingerprint': backup.fingerprint,
        'counts': backup.counts,
      });
  Future<ImportState> validate(String id) => _post('/$id/validate', {});
  Future<ImportState> activate(String id) => _post('/$id/activate', {});
  Future<ImportState> exclude(String id, String table, List<String> ids) =>
      _post('/$id/exclude', {'table': table, 'source_ids': ids});
  Future<void> discard(String id) async {
    try {
      await api.send('DELETE', '/api/v1/imports/$id', owner: owner, body: {});
    } on ApiFailure catch (e) {
      if (e.status != 404) rethrow; // Already discarded.
    }
  }

  /// Sends the rows the server does not have yet. Rows go in a fixed order, so
  /// what it has is always the start of each table. Stop listening to pause.
  Stream<ImportState> upload(Backup backup, ImportState state) async* {
    for (final MapEntry(key: table, value: rows) in backup.rows.entries) {
      var from = state.received[table] ?? 0;
      while (from < rows.length) {
        var to = from, bytes = 0;
        while (to < rows.length && to - from < _maxRows) {
          bytes += utf8.encode(jsonEncode(rows[to])).length + 1;
          if (to > from && bytes > _maxBytes) break;
          to++;
        }
        yield await _stage(state.id, table, rows.sublist(from, to));
        from = to;
      }
    }
  }

  // Splits a refused part until the row at fault can be named.
  Future<ImportState> _stage(String id, String table, List<Json> rows) async {
    try {
      return await _post('/$id/rows', {'table': table, 'rows': rows});
    } on ApiFailure catch (e) {
      if (e.status != 413 && e.status != 422) rethrow;
      if (rows.length == 1)
        throw BackupProblem('The server cannot accept the entry with ID '
            '"${rows.single[backupKeys[table]]}" in "$table". Correct it in '
            'the old app and export a new backup.');
      final half = rows.length ~/ 2;
      await _stage(id, table, rows.sublist(0, half));
      return _stage(id, table, rows.sublist(half));
    }
  }
}

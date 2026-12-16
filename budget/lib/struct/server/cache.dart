import 'dart:convert';
import 'package:drift/drift.dart';
import 'models.dart';

// A dedicated Drift database retains exact decimal strings and server revisions.
// It has no legacy startup hooks, cloud listeners or automatic writes.
class HostedCache extends GeneratedDatabase {
  final String owner;
  HostedCache(this.owner, QueryExecutor executor) : super(executor);
  @override
  int get schemaVersion => 2;
  @override
  Iterable<TableInfo<Table, dynamic>> get allTables => const [];
  @override
  MigrationStrategy get migration => MigrationStrategy(onCreate: (_) async {
        await customStatement(
            'CREATE TABLE meta(owner TEXT PRIMARY KEY, cursor TEXT NOT NULL)');
        await customStatement(
            'CREATE TABLE records(kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind,id))');
      }, onUpgrade: (_, __, ___) async {
        // Version 1 dropped fields it did not know. Download everything again.
        await customStatement('DELETE FROM records');
        await customStatement('DELETE FROM meta');
      });

  Future<String?> cursor() async {
    final row =
        await customSelect('SELECT owner,cursor FROM meta').getSingleOrNull();
    if (row == null) return null;
    if (row.read<String>('owner') != owner)
      throw StateError('Wrong account cache');
    return row.read<String>('cursor');
  }

  Future<void> _put(ServerRecord r) => customStatement(
      'INSERT OR REPLACE INTO records(kind,id,body) VALUES (?,?,?)',
      [r.kind.wire, r.id, jsonEncode(r.toJson())]);

  Future<void> replace(BudgetSnapshot data) => transaction(() async {
        await cursor();
        await customStatement('DELETE FROM records');
        final seen = <(RecordKind, String)>{};
        for (final r in data.records) {
          if (!seen.add((r.kind, r.id)))
            throw const FormatException('Duplicate snapshot record');
          await _put(r);
        }
        await customStatement(
            'INSERT OR REPLACE INTO meta(owner,cursor) VALUES (?,?)',
            [owner, data.cursor]);
        await snapshot(); // Validate references before committing.
      });

  Future<void> apply(String after, ChangePage page) => transaction(() async {
        if (await cursor() != after) throw StateError('Sync cursor changed');
        if (BigInt.parse(after) + BigInt.from(page.changes.length) !=
                BigInt.parse(page.cursor) ||
            (page.hasMore && page.changes.isEmpty))
          throw const FormatException('Invalid change cursor');
        for (final change in page.changes) {
          final record = change.record;
          if (record == null) {
            await customStatement('DELETE FROM records WHERE kind=? AND id=?',
                [change.kind.wire, change.id]);
            if (change.kind == RecordKind.transaction)
              await customStatement('DELETE FROM records WHERE kind=? AND id=?',
                  [RecordKind.smsImport.wire, change.id]);
          } else {
            await _put(record);
          }
        }
        await customStatement(
            'UPDATE meta SET cursor=? WHERE owner=?', [page.cursor, owner]);
        if (page.changes.isNotEmpty) await snapshot();
      });

  Future<BudgetSnapshot> snapshot() async {
    final current = await cursor();
    if (current == null) throw StateError('Budget has not been downloaded');
    final rows =
        await customSelect('SELECT kind,body FROM records ORDER BY id').get();
    return BudgetSnapshot(current, [
      for (final row in rows)
        ServerRecord.read(RecordKind.parse(row.read<String>('kind')),
            jsonDecode(row.read<String>('body')) as Json)
    ])
      ..validate();
  }
}

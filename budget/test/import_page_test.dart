import 'dart:convert';
import 'dart:ffi' show DynamicLibrary;
import 'dart:io';
import 'dart:typed_data';
import 'package:budget/pages/imports/backup.dart';
import 'package:budget/pages/imports/import_client.dart';
import 'package:budget/pages/imports/import_page.dart';
import 'package:budget/struct/server/client.dart';
import 'package:budget/struct/server/models.dart';
import 'package:sqlite3/sqlite3.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqlite3/open.dart' as sqlite;

const entries = 300;

/// A synthetic backup with the tables that the old app recorded for version 46.
void writeBackup(File file) {
  final db = sqlite3.open(file.path);
  final schema =
      jsonDecode(File('drift_schemas/drift_schema_v46.json').readAsStringSync())
          as Json;
  const types = {'string': 'TEXT', 'double': 'REAL'};
  const defaults = {
    'Constant(false)': '0',
    'Constant(true)': '1',
    'Constant(2)': '2',
    'Constant(0)': '0',
    'Constant("0")': "'0'"
  };
  for (final Json table in (schema['entities'] as List).map((e) => e['data'])) {
    final columns = [
      for (final Json c in table['columns'])
        '"${c['name']}" ${types[c['moor_type']] ?? 'INTEGER'} '
            '${c['nullable'] ? '' : 'NOT NULL '}DEFAULT '
            '${defaults['${c['default_dart']}'.replaceFirst('const ', '')] ?? 'NULL'}'
    ];
    db.execute('CREATE TABLE ${table['name']} (${columns.join(', ')})');
  }
  db.execute('PRAGMA user_version = 46');
  const at = 1796112000;
  void add(String table, Json row) => db.execute(
      'INSERT INTO $table (${row.keys.map((k) => '"$k"').join(',')}) '
      'VALUES (${row.values.map((_) => '?').join(',')})',
      row.values.toList());
  for (final (id, currency) in [('0', 'rwf'), ('card', 'usd'), ('old', 'eur')])
    add('wallets', {
      'wallet_pk': id,
      'name': 'Wallet $id',
      'date_created': at,
      'order': 0,
      'currency': currency
    });
  for (final (id, income) in [('food', 0), ('salary', 1)])
    add('categories', {
      'category_pk': id,
      'name': id,
      'date_created': at,
      'order': 0,
      'income': income
    });
  void entry(String id, String wallet, double amount, int paid,
          [String note = '']) =>
      add('transactions', {
        'transaction_pk': id,
        'name': 'Entry $id',
        'amount': amount,
        'note': note,
        'category_fk': amount < 0 ? 'food' : 'salary',
        'wallet_fk': wallet,
        'date_created': at,
        'income': amount < 0 ? 0 : 1,
        'paid': paid
      });
  db.execute('BEGIN');
  for (var i = 0; i < entries; i++)
    entry('t${'$i'.padLeft(3, '0')}', '0', -10, 1, 'é' * 60);
  entry('pay', '0', 10000, 1);
  entry('later', '0', -500, 0);
  entry('book', 'card', -12.5, 1,
      'Receipt https://drive.example.invalid/file/1 ');
  entry('euro', 'old', -5, 1);
  add('objectives', {
    'objective_pk': 'trip',
    'name': 'Trip',
    'amount': 90000.0,
    'order': 0,
    'date_created': at
  });
  add('budgets', {
    'budget_pk': 'month',
    'name': 'Monthly',
    'amount': 50000.0,
    'start_date': at,
    'end_date': at + 2592000,
    'wallet_fks': '["0"]',
    'category_fks': '["food"]',
    'period_length': 1,
    'reoccurrence': 3,
    'date_created': at,
    'order': 0
  });
  add('category_budget_limits', {
    'category_limit_pk': 'limit',
    'category_fk': 'food',
    'budget_fk': 'month',
    'amount': 20000.0
  });
  add('associated_titles', {
    'associated_title_pk': 'title',
    'category_fk': 'food',
    'title': 'Sample Shop',
    'date_created': at,
    'order': 0
  });
  add('scanner_templates', {
    'scanner_template_pk': 'scanner',
    'date_created': at,
    'template_name': 'Bank mail',
    'contains': 'Paid',
    'title_transaction_before': 'to',
    'title_transaction_after': '.',
    'amount_transaction_before': 'Paid',
    'amount_transaction_after': 'to',
    'default_category_fk': 'food'
  });
  add('delete_logs', {
    'delete_log_pk': 'gone',
    'entry_pk': 'old-entry',
    'type': 4,
    'date_time_modified': at
  });
  add('app_settings', {
    'settings_pk': 0,
    'settings_j_s_o_n': jsonEncode({
      'theme': 'dark',
      'currentUserEmail': 'synthetic-secret',
      'padding': 'x' * 40000
    }),
    'date_updated': at
  });
  db.execute('COMMIT');
  db.dispose();
}

/// Keeps what it receives. The reports were recorded from the real server.
class FakeServer {
  final reports =
      jsonDecode(File('test/fixtures/import_reports.json').readAsStringSync())
          as Json;
  final staged = <String, Set<String>>{};
  final requests = <(String, Json)>[];
  final excluded = <String>{};
  Json? expected;
  String status = 'staged';
  bool reported = false;
  int? failAfter;
  bool Function(Json row) refuses = (_) => false;

  Json get state => {
        'id': '00000000-0000-4000-8000-000000000001',
        'status': status,
        'source_schema': 46,
        'expected': expected,
        'received': {
          for (final t in backupKeys.keys) t: staged[t]?.length ?? 0
        },
        'report': !reported
            ? null
            : reports[['blocked', 'step', 'ready'][excluded.length]],
        'committed_at': status == 'committed' ? '2026-12-16T10:00:00Z' : null,
      };

  late final api = BudgetApi(MockClient((r) async {
    expect(r.bodyBytes.length, lessThanOrEqualTo(32768));
    if (failAfter != null && (failAfter = failAfter! - 1) < 0)
      throw http.ClientException('offline');
    final body = jsonDecode(utf8.decode(r.bodyBytes)) as Json;
    final step = r.method == 'DELETE' ? 'discard' : r.url.pathSegments.last;
    requests.add((step, body));
    switch (step) {
      case 'imports':
        expected ??= body['counts'] as Json;
      case 'rows':
        final rows = (body['rows'] as List).cast<Json>();
        if (rows.any(refuses))
          return http.Response('{"error":"invalid_input"}', 422);
        (staged[body['table']] ??= {})
            .addAll(rows.map((row) => '${row[backupKeys[body['table']]]}'));
        reported = false;
      case 'exclude':
        excluded.addAll((body['source_ids'] as List).cast<String>());
      case 'validate':
        reported = true;
        status = excluded.length == 2 ? 'validated' : 'staged';
      case 'activate':
        status = 'committed';
      case 'discard':
        staged.clear();
        excluded.clear();
        expected = null;
        reported = false;
        return http.Response('{"success":true}', 200);
    }
    return http.Response(jsonEncode(state), 200);
  }), Uri.parse('https://example.invalid'));
}

void main() {
  if (Platform.isWindows) {
    sqlite.open.overrideFor(sqlite.OperatingSystem.windows,
        () => DynamicLibrary.open('winsqlite3.dll'));
  }
  late Directory folder;
  late File file;
  late Backup backup;
  late List<int> original;
  setUpAll(() async {
    folder = Directory.systemTemp.createTempSync('cashew-backup-');
    file = File('${folder.path}/backup.sql');
    writeBackup(file);
    original = file.readAsBytesSync();
    backup = await readBackup('backup.sql', file.readAsBytesSync());
  });
  tearDownAll(() => folder.deleteSync(recursive: true));

  test('reads a backup without changing it or keeping secrets', () async {
    expect(file.readAsBytesSync(), original);
    expect(folder.listSync(), hasLength(1));
    expect(backup.counts['transactions'], entries + 4);
    expect([for (final w in backup.wallets) (w.id, w.paid, w.upcoming)],
        [('0', 7000.0, -500.0), ('card', -12.5, 0.0), ('old', -5.0, 0.0)]);
    expect(backup.linked.single['transaction_pk'], 'book');
    expect(jsonDecode(backup.rows['app_settings']!.single['settings_json']),
        {'theme': 'dark'});
    expect(backup.settingsLeftOut, 2);
    expect(jsonEncode(backup.rows), isNot(contains('synthetic-secret')));

    final older = [...original]..[63] = 45;
    for (final (bytes, reason) in [
      (utf8.encode('date,amount\n' * 20), 'not a Cashew backup'),
      (older, 'older Cashew'),
      (original.sublist(0, 5000), 'could not be read'),
    ])
      await expectLater(
          readBackup('x', Uint8List.fromList(bytes)),
          throwsA(isA<BackupProblem>()
              .having((e) => e.message, 'message', contains(reason))));
  });

  test('resumes after a lost connection without sending rows twice', () async {
    final server = FakeServer()..failAfter = 12;
    final client = ImportClient(server.api, 'owner');
    Future<ImportState> send() async {
      var state = await client.start(backup);
      await for (final next in client.upload(backup, state)) state = next;
      return state;
    }

    await expectLater(send(), throwsA(isA<ApiFailure>()));
    expect(server.staged['transactions'], isNotEmpty);
    server.failAfter = null;
    expect((await send()).progress, 1);
    final sent = [
      for (final (step, body) in server.requests)
        if (step == 'rows') ...body['rows'] as List
    ];
    expect(sent.length, backup.counts.values.fold<int>(0, (a, b) => a + b));
  });

  test('names the one row that the server refuses', () async {
    final server = FakeServer()..refuses = (r) => r['transaction_pk'] == 't123';
    final client = ImportClient(server.api, 'owner');
    await expectLater(
        client.upload(backup, await client.start(backup)).drain<void>(),
        throwsA(isA<BackupProblem>()
            .having((e) => e.message, 'message', contains('"t123"'))));
    // Everything before it arrived, so a resume still starts at the right row.
    expect(server.staged['transactions'], contains('t122'));
    expect(server.staged['transactions'], isNot(contains('t124')));
  });

  Future<void> open(WidgetTester tester, FakeServer server,
      {Future<void> Function()? onExpired}) async {
    tester.view.physicalSize = const Size(800, 4000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(
        home: ImportPage(
            api: server.api,
            identity: ServerIdentity.fromJson({
              'id': 'owner',
              'name': 'Synthetic',
              'email': 'a@b.invalid',
              'timezone': 'Africa/Kigali'
            }),
            onExpired: onExpired ?? () async {},
            pick: () async => backup)));
    await tester.tap(find.text('Choose backup file'));
    await tester.pumpAndSettle();
  }

  Future<void> tap(WidgetTester tester, String text) async {
    await tester.tap(find.text(text).last);
    await tester.pumpAndSettle();
  }

  testWidgets('checks, leaves out, compares and adds only when asked',
      (tester) async {
    final server = FakeServer();
    await open(tester, server);
    expect(server.requests, isEmpty, reason: 'Choosing a file sends nothing');
    expect(find.text('EUR'), findsOneWidget);
    expect(find.textContaining('1 entry with links'), findsOneWidget);
    expect(find.textContaining('The other 2 stay'), findsOneWidget);

    await tap(tester, 'Upload and check');
    expect(find.text('Add to budget'), findsNothing);
    expect(find.textContaining('do not support'), findsOneWidget);
    expect(find.text('Balances in RWF'), findsOneWidget);
    expect(
        find.text('Paid: 7000 in the backup, 7000 after import\n'
            'Upcoming: -500 in the backup, -500 after import'),
        findsOneWidget);
    expect(find.text('Paid: -12.50 in the backup, -12.50 after import'),
        findsOneWidget);

    // Leaving out the wallet shows that its entry now has no wallet.
    await tap(tester, 'Leave out 1');
    expect(find.text('Add to budget'), findsNothing);
    await tap(tester, 'Leave out 1');
    expect(server.excluded, {'old', 'euro'});
    expect(find.text('Paid: -5.00 in the backup, nothing after import'),
        findsOneWidget);
    await tap(tester, 'Add to budget');
    expect(find.textContaining('1 wallet differs'), findsOneWidget);
    await tap(tester, 'Cancel');
    expect(server.status, 'validated');
    await tap(tester, 'Add to budget');
    await tap(tester, 'Add to budget');
    expect(server.status, 'committed');
    expect(find.text('This backup is in your hosted budget.'), findsOneWidget);
  });

  testWidgets('a failed upload can be resumed or discarded', (tester) async {
    final server = FakeServer()..failAfter = 4;
    await open(tester, server);
    await tap(tester, 'Upload and check');
    expect(find.textContaining('Could not reach the server'), findsOneWidget);
    server.failAfter = null;
    await tap(tester, 'Resume');
    expect(find.textContaining('Some problems must be solved'), findsOneWidget);
    await tap(tester, 'Discard upload');
    await tap(tester, 'Discard');
    expect(server.staged, isEmpty);
    expect(find.text('Choose backup file'), findsOneWidget);
    expect(server.requests.where((r) => r.$1 == 'activate'), isEmpty);
  });
}

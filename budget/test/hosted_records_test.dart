import 'dart:convert';
import 'dart:ffi' hide Size;
import 'dart:io';
import 'package:budget/pages/hosted/hosted_app.dart';
import 'package:budget/struct/server/cache.dart';
import 'package:budget/struct/server/client.dart';
import 'package:budget/struct/server/models.dart';
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqlite3/open.dart' as sqlite;

typedef Write = ({String method, String path, Json body});

// A synthetic budget recorded from the server, with every record type.
Json budget() => jsonDecode(
        File('test/fixtures/sync_feed.json').readAsStringSync())['bootstrap']
    as Json;

void main() {
  if (Platform.isWindows)
    sqlite.open.overrideFor(sqlite.OperatingSystem.windows,
        () => DynamicLibrary.open('winsqlite3.dll'));
  late List<Write> writes;
  late int pulls, failures;

  Future<void> open(WidgetTester tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    writes = [];
    pulls = failures = 0;
    final client = MockClient((r) async {
      http.Response ok(Object body) =>
          http.Response.bytes(utf8.encode(jsonEncode(body)), 200);
      if (r.method != 'GET') {
        writes.add((
          method: r.method,
          path: r.url.path,
          body: jsonDecode(r.body) as Json
        ));
        if (failures > 0) {
          failures--;
          throw http.ClientException('offline');
        }
        return ok({'changes': []});
      }
      if (r.url.path.endsWith('/me'))
        return ok({
          'id': 'owner',
          'email': 'owner@example.invalid',
          'timezone': 'Africa/Kigali'
        });
      if (r.url.path.endsWith('/bootstrap')) return ok(budget());
      if (r.url.path.endsWith('/changes')) {
        pulls++;
        return ok(
            {'cursor': budget()['cursor'], 'has_more': false, 'changes': []});
      }
      return ok([]);
    });
    await tester.pumpWidget(HostedApp(
        api: BudgetApi(client, Uri.parse('http://localhost')),
        cacheFactory: (owner) => HostedCache(owner.id, NativeDatabase.memory()),
        forget: (_) {}));
    await tester.pumpAndSettle();
  }

  Future<void> tap(WidgetTester tester, Finder target) async {
    await tester.tap(target);
    await tester.pumpAndSettle();
  }

  Future<void> more(WidgetTester tester, String item) async {
    await tap(tester, find.byTooltip('More'));
    await tap(tester, find.text(item));
  }

  testWidgets('a transfer is created once and edited as a pair',
      (tester) async {
    await open(tester);
    await more(tester, 'Move money');
    await tap(tester, find.text('Save'));
    expect(writes, isEmpty, reason: 'the other wallet and amount are missing');
    await tap(tester, find.byType(DropdownButtonFormField<String>).last);
    final wallets = (budget()['wallets'] as List).cast<Json>();
    final from = wallets.firstWhere((w) => w['currency'] == 'RWF');
    final to = wallets.lastWhere((w) => w['currency'] == 'RWF');
    expect(find.textContaining('(USD)'), findsNothing);
    await tap(tester, find.text('${to['name']} (RWF)').last);
    await tester.enterText(find.widgetWithText(TextFormField, 'Amount'), '250');
    failures = 1;
    await tap(tester, find.text('Save'));
    expect(find.textContaining('unconfirmed'), findsOneWidget);
    await tap(tester, find.text('Retry same change'));
    expect(find.text('Move money'), findsNothing);
    expect(writes, hasLength(2));
    expect(writes.last.body, writes.first.body);
    expect(writes.last.path, '/api/v1/transfers');
    expect(writes.last.body['record'], containsPair('amount', '250'));
    expect(
        writes.last.body['record'], containsPair('from_wallet_id', from['id']));
    expect(writes.last.body['record'], containsPair('to_wallet_id', to['id']));

    // Either side opens the pair, and deleting it names the transfer.
    await tap(tester, find.text('Transferred Balance').last);
    expect(find.text('Edit transfer'), findsOneWidget);
    await tap(tester, find.text('Delete'));
    await tap(tester, find.widgetWithText(FilledButton, 'Delete'));
    final side = (budget()['transactions'] as List)
        .cast<Json>()
        .firstWhere((t) => t['transfer_id'] != null);
    expect(writes.last.method, 'DELETE');
    expect(writes.last.path, '/api/v1/transfers/${side['transfer_id']}');
    expect(writes.last.body['expected_version'], side['version']);
  });

  testWidgets('a balance correction sends the real balance', (tester) async {
    await open(tester);
    await more(tester, 'Correct a balance');
    final field = find.widgetWithText(TextFormField, 'Real balance');
    await tester.enterText(field, 'abc');
    await tap(tester, find.text('Save'));
    expect(find.textContaining('Enter an amount in'), findsOneWidget);
    await tester.enterText(field, '-40');
    final before = pulls;
    await tap(tester, find.text('Save'));
    expect(writes.single.path, '/api/v1/corrections');
    expect(writes.single.body['record'], containsPair('balance', '-40'));
    expect(writes.single.body.containsKey('expected_version'), isFalse);
    expect(pulls, greaterThan(before), reason: 'the budget is read again');
  });

  testWidgets('imported plans can be stopped and deleted, and limits are said',
      (tester) async {
    await open(tester);
    await more(tester, 'Budgets, goals and schedules');
    expect(find.textContaining('does not show progress'), findsOneWidget);
    expect(find.textContaining('20000% · Food'), findsOneWidget);
    final schedule = (budget()['recurrences'] as List).single as Json;
    await tap(tester, find.byTooltip('Use schedule ${schedule['title']}'));
    expect(writes.last.method, 'PATCH');
    expect(writes.last.path, '/api/v1/recurrences/${schedule['id']}');
    expect(writes.last.body['record'], {'active': !schedule['active']});
    final plan = (budget()['budgets'] as List).single as Json;
    await tap(tester, find.byTooltip('Delete ${plan['name']}'));
    await tap(tester, find.text('Cancel'));
    expect(writes, hasLength(1));
    await tap(tester, find.byTooltip('Delete ${plan['name']}'));
    await tap(tester, find.widgetWithText(FilledButton, 'Delete'));
    expect(writes.last.method, 'DELETE');
    expect(writes.last.path, '/api/v1/budgets/${plan['id']}');
  });

  testWidgets('a scheduled entry is skipped and keeps its subcategory',
      (tester) async {
    await open(tester);
    await tap(tester, find.text('Rent').first);
    expect(find.text('Groceries › Lunch'), findsOneWidget);
    await tap(tester, find.text('Skip this one'));
    await tap(tester, find.text('Save'));
    final record = writes.single.body['record'] as Json;
    expect(record['skipped'], isTrue);
    expect(record['paid'], isFalse);
    final rent = (budget()['transactions'] as List)
        .cast<Json>()
        .firstWhere((t) => t['title'] == 'Rent');
    expect(record['category_id'], rent['category_id']);
    expect(record['subcategory_id'], rent['subcategory_id']);
  });

  testWidgets('the import opens from the menu and refreshes when it closes',
      (tester) async {
    await open(tester);
    await more(tester, 'Import a backup');
    expect(find.text('Import a Cashew backup'), findsOneWidget);
    final before = pulls;
    await tap(tester, find.byTooltip('Back'));
    expect(pulls, greaterThan(before));
  });
}

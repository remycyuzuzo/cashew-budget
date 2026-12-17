import 'dart:convert';
import 'dart:ffi' hide Size;
import 'dart:io';
import 'package:budget/pages/hosted/plans_page.dart';
import 'package:budget/struct/server/cache.dart';
import 'package:budget/struct/server/client.dart';
import 'package:budget/struct/server/models.dart';
import 'package:budget/struct/server/repository.dart';
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqlite3/open.dart' as sqlite;

// A synthetic budget recorded from the server, with every record type.
Json budget() => jsonDecode(
        File('test/fixtures/sync_feed.json').readAsStringSync())['bootstrap']
    as Json;
Json only(String list) => (budget()[list] as List).first as Json;

void main() {
  if (Platform.isWindows)
    sqlite.open.overrideFor(sqlite.OperatingSystem.windows,
        () => DynamicLibrary.open('winsqlite3.dll'));

  late List<(String, String, Json)> writes;
  late HostedRepository repository;
  late Json served;

  Future<void> open(WidgetTester tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    writes = [];
    final client = MockClient((r) async {
      http.Response ok(Object body) =>
          http.Response.bytes(utf8.encode(jsonEncode(body)), 200);
      if (r.method != 'GET') {
        writes.add((
          r.method,
          r.url.path.replaceFirst('/api/v1/', ''),
          jsonDecode(r.body) as Json
        ));
        return ok({'changes': []});
      }
      if (r.url.path.endsWith('/bootstrap')) return ok(served);
      return ok({'cursor': served['cursor'], 'has_more': false, 'changes': []});
    });
    repository = HostedRepository(
        ServerIdentity.fromJson({
          'id': 'owner',
          'email': 'owner@example.invalid',
          'timezone': 'Africa/Kigali'
        }),
        BudgetApi(client, Uri.parse('http://localhost')),
        HostedCache('owner', NativeDatabase.memory()));
    await tester.pumpWidget(MaterialApp(
        home: PlansPage(
            repository: repository,
            initial: BudgetSnapshot.fromJson(served),
            onExpired: () async {})));
    await tester.pumpAndSettle();
  }

  setUp(() => served = budget());

  Future<void> tap(WidgetTester tester, Finder target) async {
    await tester.ensureVisible(target);
    await tester.tap(target);
    await tester.pumpAndSettle();
  }

  Future<void> choose(WidgetTester tester, String label, String value) async {
    await tap(
        tester,
        find.ancestor(
            of: find.text(label),
            matching:
                find.byWidgetPredicate((w) => w is DropdownButtonFormField)));
    await tap(tester, find.text(value).last);
  }

  Future<void> type(WidgetTester tester, String label, String value) async {
    await tester.enterText(find.widgetWithText(TextFormField, label), value);
    await tester.pump();
  }

  testWidgets('new plans send what the server accepts', (tester) async {
    await open(tester);

    await tap(tester, find.text('Add to budgets'));
    await tap(tester, find.text('Save'));
    expect(find.text('Enter a name'), findsOneWidget);
    expect(writes, isEmpty);
    await type(tester, 'Name', 'Transport');
    await type(tester, 'Amount', '40000');
    await tap(tester, find.widgetWithText(FilterChip, 'Groceries'));
    // Subcategories and the reserved category are not offered.
    expect(find.widgetWithText(FilterChip, 'Balance Correction'), findsNothing);
    expect(find.widgetWithText(FilterChip, 'Card'), findsNothing,
        reason: 'another currency');
    await tap(tester, find.text('Save'));

    await tap(tester, find.text('Add to category limits'));
    expect(find.text('Share of the budget'), findsOneWidget);
    await choose(tester, 'Category', 'Uncategorized');
    await type(tester, 'Share of the budget', '25');
    await tap(tester, find.text('Save'));

    await tap(tester, find.text('Add to goals and loans'));
    await choose(tester, 'Type', 'Loan');
    await choose(tester, 'Direction', 'I borrowed money');
    await type(tester, 'Name', 'Family loan');
    await tap(tester, find.text('Save'));

    await tap(tester, find.text('Add to saved titles'));
    await type(tester, 'Title', 'Corner shop');
    await choose(tester, 'Category', 'Groceries');
    await tap(tester, find.text('Save'));

    await tap(tester, find.text('Add to scheduled payments'));
    await type(tester, 'Title', 'Internet');
    await type(tester, 'Amount', '15000');
    await choose(tester, 'Category', 'Groceries › Lunch');
    await type(tester, 'Every', '2');
    await choose(tester, 'Repeats', 'Weeks');
    await tap(tester, find.text('Save'));

    expect([
      for (final w in writes) '${w.$1} ${w.$2}'
    ], [
      'POST budgets',
      'POST category-limits',
      'POST objectives',
      'POST associated-titles',
      'POST recurrences'
    ]);
    final [
      plan,
      limit,
      loan,
      title,
      schedule
    ] = [for (final w in writes) w.$3['record'] as Json];
    final groceries = only('transactions')['category_id'];
    final start = DateTime.parse(plan['start_at']).toLocal();
    expect(start.day, 1);
    expect(DateTime.parse(plan['end_at']).toLocal(),
        DateTime(start.year, start.month + 1, 0));
    expect(plan['category_ids'], [groceries]);
    expect(plan['absolute_limit'], isTrue);
    expect(limit, {
      'budget_id': only('budgets')['id'],
      'category_id': 'uncategorized',
      'wallet_id': only('budgets')['wallet_id'],
      'amount': '25'
    });
    expect(loan['target_amount'], '0');
    expect(loan['income'], isFalse);
    expect(title['category_id'], groceries);
    expect(schedule['amount'], '-15000');
    expect(schedule['category_id'], groceries);
    expect(schedule['subcategory_id'], isNotNull);
    expect(schedule['period_unit'], 'week');
    expect(schedule['period_length'], 2);
    final dump = Platform.environment['PLAN_WRITES'];
    if (dump != null)
      File(dump).writeAsStringSync(jsonEncode([
        for (final w in writes) [w.$1, w.$2, w.$3['record']]
      ]));
    await repository.close();
  });

  testWidgets('edits send only what changed', (tester) async {
    await open(tester);
    // Nothing changed, so nothing is sent.
    await tap(tester, find.text('Bike'));
    await tap(tester, find.text('Save'));
    expect(writes, isEmpty);

    await tap(tester, find.text('Bike'));
    await type(tester, 'Target', '95000');
    await tap(tester, find.text('Save'));
    expect(writes.last.$1, 'PATCH');
    expect(writes.last.$2, 'objectives/${only('objectives')['id']}');
    expect(writes.last.$3['expected_version'], '1');
    expect(writes.last.$3['record'], {'target_amount': '95000'});

    // The period is unchanged, so the stored end date stays.
    await tap(tester, find.widgetWithText(ListTile, 'Food').first);
    await type(tester, 'Amount', '61000');
    await tap(tester, find.text('Save'));
    expect(writes.last.$2, 'budgets/${only('budgets')['id']}');
    expect(writes.last.$3['record'], {'amount': '61000'});

    await tap(tester, find.text('Rent'));
    await type(tester, 'Amount', '900');
    await tap(tester, find.text('Save'));
    expect(writes.last.$3['record'], {'amount': '-900'});
    await repository.close();
  });

  testWidgets('an empty budget says what to add first', (tester) async {
    served = {
      ...budget(),
      for (final list in [
        'budgets',
        'category_limits',
        'associated_titles',
        'recurrences',
        'objectives',
        'transactions',
        'sms_imports',
        'scanner_drafts',
        'wallets'
      ])
        list: []
    };
    await open(tester);
    expect(find.text('Add a budget first'), findsOneWidget);
    expect(find.text('Add a wallet first'), findsNWidgets(3));
    await repository.close();
  });
}

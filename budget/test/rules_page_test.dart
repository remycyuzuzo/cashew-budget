import 'dart:convert';
import 'dart:io';
import 'package:budget/pages/automations/rule_draft.dart';
import 'package:budget/pages/automations/rules_page.dart';
import 'package:budget/struct/server/client.dart';
import 'package:budget/struct/server/models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

Json read(String name) =>
    jsonDecode(File('../contracts/examples/$name').readAsStringSync()) as Json;

final wallets = [
  ServerWallet(
      {'id': 'rwf', 'version': '1', 'name': 'Mobile', 'currency': 'RWF'}),
  ServerWallet({'id': 'usd', 'version': '1', 'name': 'Card', 'currency': 'USD'})
];
final categories = [
  for (final name in ['Groceries', 'Dining', 'Books'])
    ServerCategory({
      'id': name.toLowerCase(),
      'version': '1',
      'name': name,
      'income': false
    })
];

const message = 'TxId:R1*S*Your payment of 2,500 RWF to Green Market 777 was '
    'completed at 2026-12-10 12:00:00. Fee 0 RWF.*EN#';

// Decides only [message], with the conditions this test uses. The real rules
// are covered by backend/tests/rules-database.test.ts.
Json decide(List rules, List contacts) {
  final contact = contacts
      .where((c) => (c['aliases'] as List)
          .any((a) => a['verified'] && a['value'] == 'Green Market 777'))
      .firstOrNull;
  (bool, String?) check(Json c) => switch (c['type']) {
        'contact' => (c['contact_id'] == contact?['id'], contact?['id']),
        'amount' => (
            num.parse(c['minimum'] ?? '0') <= 2500 &&
                2500 <= num.parse(c['maximum'] ?? '9999999'),
            '2500 RWF'
          ),
        _ => (
            '12:00'.compareTo(c['start']) >= 0 &&
                '12:00'.compareTo(c['end']) < 0,
            '12:00'
          ),
      };
  final matches = rules.where((r) =>
      r['enabled'] && (r['conditions'] as List).every((c) => check(c).$1));
  final winner = matches.isEmpty
      ? null
      : matches.reduce((a, b) => b['priority'] < a['priority'] ? b : a) as Json;
  final mapped = contact?['expense_category_id'];
  final category = mapped ?? winner?['target_category_id'] ?? 'uncategorized';
  return {
    'status': 'matched',
    'extractions': <Json>[],
    'warnings': <String>[],
    'proposed_transaction': {
      'title': 'Green Market 777',
      'amount': '-2500',
      'currency': 'RWF',
      'fee': '0',
      'occurred_at': '2026-12-10T10:00:00Z',
    },
    'matched_reason': {
      'category_id': category,
      'needs_review': false,
      'strategy': mapped != null
          ? 'contact'
          : winner != null
              ? 'rule'
              : 'fallback',
      if (mapped != null) 'contact_id': contact!['id'],
      if (mapped == null && winner != null) ...{
        'rule_id': winner['rule_id'],
        'rule_version': winner['version'],
      },
      'condition_results': [
        if (mapped == null && winner != null)
          for (final (index, c) in (winner['conditions'] as List).indexed)
            {'condition_index': index, 'matched': true, 'observed': check(c).$2}
      ],
    },
  };
}

void main() {
  SmsRule rule(String id, List<Json> conditions,
          {int priority = 10, bool enabled = true, bool income = false}) =>
      SmsRule.fromJson({
        'rule_id': id,
        'version': 1,
        'name': id,
        'enabled': enabled,
        'priority': priority,
        'conditions': conditions,
        'target_category_id': 'books',
        'direction': income ? 'income' : 'expense',
      });
  Json time(String start, String end) => {
        'type': 'local_time',
        'start': start,
        'end': end,
        'timezone': 'Africa/Kigali'
      };
  Json amount(String? low, String? high, [String currency = 'RWF']) =>
      {'type': 'amount', 'currency': currency, 'minimum': low, 'maximum': high};

  test('a saved contract rule survives editing unchanged', () {
    for (final Json json in read('automation.json')['rules'])
      expect(SmsRule.fromJson(json).copy().toDefinition(), json);
  });

  test('warns only about rules that one payment can satisfy', () {
    final names = RuleNames(wallets, categories, const []);
    bool overlap(Json a, Json b) {
      final rules = [
        rule('first', [a]),
        rule('second', [b], priority: 20)
      ];
      expect(names.warnings(rules.first, rules), isEmpty);
      return names.warnings(rules.last, rules).isNotEmpty;
    }

    expect(overlap(time('11:30', '14:00'), time('14:00', '15:00')), isFalse);
    expect(overlap(time('11:30', '14:00'), time('13:59', '15:00')), isTrue);
    expect(overlap(time('22:00', '02:00'), time('01:00', '03:00')), isTrue);
    expect(overlap(time('22:00', '02:00'), time('02:00', '22:00')), isFalse);
    expect(overlap(amount('2000', '8000'), amount('8000', null)), isTrue);
    expect(overlap(amount('2000', '8000'), amount('8000.01', null)), isFalse);
    expect(overlap(amount('1', null), amount('1', null, 'USD')), isFalse);
    expect(overlap(amount('1', null), {'type': 'wallet', 'wallet_id': 'usd'}),
        isFalse);
    expect(overlap(amount('1', null), time('11:30', '14:00')), isTrue);

    final same = [
      rule('a', [amount('1', null)]),
      rule('b', [amount('1', null)])
    ];
    expect(names.warnings(same.last, same).single, contains('goes to review'));
    final off = [
      rule('a', [amount('1', null)], enabled: false),
      same.last
    ];
    expect(names.warnings(off.last, off), isEmpty);
    final income = [
      rule('a', [amount('1', null)], income: true),
      same.last
    ];
    expect(names.warnings(income.last, income), isEmpty);
  });

  testWidgets('a contact rule competes with a time and amount rule',
      (tester) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final rules = <Json>[], contacts = <Json>[];
    var expired = false;
    final client = MockClient((r) async {
      http.Response reply(Object body, [int status = 200]) =>
          http.Response.bytes(utf8.encode(jsonEncode(body)), status);
      if (expired) return reply({'error': 'unauthorized'}, 401);
      final [kind, ...rest] = r.url.pathSegments.skip(2).toList();
      final Json body = r.body.isEmpty ? {} : jsonDecode(r.body);
      final rows = kind == 'rules' ? rules : contacts;
      final key = kind == 'rules' ? 'rule_id' : 'id';
      if (r.method == 'GET') return reply(rows);
      if (rest.isEmpty) {
        rows.add({
          key: '$kind-${rows.length}',
          'version': 1,
          if (kind == 'rules') 'priority': (rules.length + 1) * 10,
          ...body
        });
        return reply(rows.last, 201);
      }
      if (rest.single == 'simulate')
        return reply(decide(body['rules'], contacts));
      if (rest.single == 'order') {
        final ids = body['rule_ids'] as List;
        for (final rule in rules)
          rule['priority'] = (ids.indexOf(rule['rule_id']) + 1) * 10;
        rules.sort((a, b) => a['priority'] - b['priority']);
        return reply(rules);
      }
      final row = rows.firstWhere((row) => row[key] == rest.single);
      expect(body.remove('expected_version'), row['version']);
      if (r.method == 'DELETE') {
        if (kind == 'contacts') return reply({'error': 'in_use'}, 409);
        rows.remove(row);
      } else {
        row
          ..addAll(body)
          ..['version'] += 1;
      }
      return reply(row);
    });
    addTearDown(client.close);
    var sessionEnded = 0;
    await tester.pumpWidget(MaterialApp(
        home: RulesPage(
            api: BudgetApi(client, Uri.parse('http://localhost')),
            identity: ServerIdentity.fromJson(read('payment.json')['identity']),
            wallets: wallets,
            categories: categories,
            onExpired: () async => sessionEnded++)));
    await tester.pumpAndSettle();

    Future<void> press(Finder target) async {
      await tester.ensureVisible(target);
      await tester.pumpAndSettle();
      await tester.tap(target);
      await tester.pumpAndSettle(const Duration(milliseconds: 500));
    }

    Future<void> type(String label, String value) async {
      final target = find.widgetWithText(TextFormField, label);
      await tester.ensureVisible(target);
      await tester.enterText(target, value);
      await tester.pumpAndSettle(const Duration(milliseconds: 500));
    }

    Future<void> choose(String label, String value) async {
      await press(find.ancestor(
          of: find.text(label),
          matching: find.byWidgetPredicate(
              (w) => w is DropdownButtonFormField<String?>)));
      await press(find.text(value).last);
    }

    Future<void> option(String name, String action) async {
      await press(find.byTooltip('Options for $name'));
      await press(find.text(action));
    }

    Future<void> condition(String name) async {
      await press(find.text('Add condition'));
      await press(find.widgetWithText(PopupMenuItem<String>, name));
    }

    // An identifier counts only after the user has checked it.
    await press(find.text('Contact'));
    await type('Contact name', 'Green Market');
    await press(find.text('Save contact'));
    expect(find.text('Complete or remove each identifier.'), findsOneWidget);
    await type('Provider', 'momo');
    await type('Name or number in the message', 'Green Market 777');
    await press(find.text('Save contact'));
    expect(find.textContaining('Not recognized yet'), findsOneWidget);
    await option('Green Market', 'Edit');
    await press(find.byType(CheckboxListTile));
    await press(find.text('Save contact'));
    expect(find.textContaining('Green Market 777 (momo)'), findsOneWidget);

    await press(find.text('Rule'));
    await type('Rule name', 'Market');
    await choose('Category to use', 'Groceries');
    await press(find.text('Save rule'));
    expect(find.text('Add at least one condition.'), findsOneWidget);
    await condition('Contact');
    await press(find.text('Save rule'));

    await press(find.text('Rule'));
    await type('Rule name', 'Lunch');
    await choose('Category to use', 'Dining');
    await condition('Amount');
    await type('Lowest', '2000');
    await type('Highest', '1000');
    await condition('Time of day');
    await type('From', '11:30');
    await type('Until', '14:00');
    await press(find.text('Save rule'));
    expect(
        find.text('The lowest amount is above the highest.'), findsOneWidget);
    await type('Highest', '8000');
    expect(find.text('“Market” wins when both fit.'), findsOneWidget);
    await press(find.text('Save rule'));
    expect(rules.last['conditions'], [
      amount('2000', '8000'),
      {
        ...time('11:30', '14:00'),
        'timezone': read('payment.json')['identity']['timezone']
      },
    ]);

    await type('Test sender', 'MoMo');
    await type('Test message', message);
    expect(find.textContaining('→ Groceries\nThe rule “Market” fits:'),
        findsOneWidget);
    expect(find.textContaining('Contact is Green Market: Green Market'),
        findsOneWidget);

    // A rule that is turned off never wins.
    await press(find.byTooltip('Use Market'));
    expect(find.text('Turned off'), findsOneWidget);
    expect(find.textContaining('→ Dining\nThe rule “Lunch” fits:'),
        findsOneWidget);
    expect(find.textContaining('Amount from 2000 to 8000 RWF: 2500 RWF'),
        findsOneWidget);
    await press(find.byType(Switch).first);
    expect(find.textContaining('The rule “Market” fits:'), findsOneWidget);

    // Dragging a rule to the top makes it win.
    final handle = find.byIcon(Icons.drag_handle).last;
    await tester.ensureVisible(handle);
    await tester.pumpAndSettle();
    final drag = await tester.startGesture(tester.getCenter(handle));
    await tester.pump(const Duration(milliseconds: 200));
    for (var step = 0; step < 10; step++) {
      await drag.moveBy(const Offset(0, -20));
      await tester.pump(const Duration(milliseconds: 50));
    }
    await drag.up();
    await tester.pumpAndSettle(const Duration(milliseconds: 500));
    expect([for (final rule in rules) rule['name']], ['Lunch', 'Market']);
    expect(find.textContaining('The rule “Lunch” fits:'), findsOneWidget);
    expect(find.text('“Lunch” wins when both fit.'), findsOneWidget);
    // The menu does the same without a pointer.
    await option('Lunch', 'Move down');
    expect([for (final rule in rules) rule['name']], ['Market', 'Lunch']);
    await option('Lunch', 'Move up');
    expect([for (final rule in rules) rule['name']], ['Lunch', 'Market']);

    // An unsaved edit changes the test result, but not the saved rule.
    await option('Lunch', 'Edit');
    await type('Highest', '2400');
    expect(find.textContaining('The rule “Market” fits:'), findsOneWidget);
    await press(find.byTooltip('Back'));
    await press(find.text('Discard'));
    expect(rules.first['conditions'].first['maximum'], '8000');

    // A category on the contact itself comes before every rule.
    await option('Green Market', 'Edit');
    await choose('Category when you pay them', 'Books');
    await press(find.text('Save contact'));
    expect(
        find.textContaining(
            '→ Books\nGreen Market always uses this category, before any rule.'),
        findsOneWidget);
    expect(find.text('Never used: Green Market always goes to Books.'),
        findsOneWidget);

    await option('Green Market', 'Delete');
    await press(find.widgetWithText(FilledButton, 'Delete'));
    expect(find.text('Not deleted: a rule still uses this contact.'),
        findsOneWidget);
    await option('Market', 'Delete');
    await press(find.widgetWithText(FilledButton, 'Delete'));
    expect(rules.single['name'], 'Lunch');

    expired = true;
    await press(find.byTooltip('Refresh rules'));
    expect(sessionEnded, 1);
  });
}

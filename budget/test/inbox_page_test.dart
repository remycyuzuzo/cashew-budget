import 'dart:convert';
import 'dart:ffi' hide Size;
import 'dart:io';
import 'package:budget/pages/automations/follow_up.dart';
import 'package:budget/pages/automations/inbox_page.dart';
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

void main() {
  if (Platform.isWindows)
    sqlite.open.overrideFor(sqlite.OperatingSystem.windows,
        () => DynamicLibrary.open('winsqlite3.dll'));
  final fixtures =
      jsonDecode(File('../contracts/examples/payment.json').readAsStringSync())
          as Json;

  test('a rule starts from the payment before its fee', () {
    String principal(String amount, String? fee, String code, bool income) =>
        LearnedPayment(
                title: 't',
                walletId: 'w',
                categoryId: 'c',
                income: income,
                amount: Money(amount, code),
                fee: fee == null ? null : Money(fee, code))
            .principal;
    expect(principal('-5050', '50', 'RWF', false), '5000');
    expect(principal('12.75', '0.25', 'USD', false), '12.50');
    expect(principal('0.05', null, 'USD', false), '0.05');
    expect(principal('100', '5', 'KES', true), '100.00');
  });

  testWidgets('settles messages and categories, and teaches only on request',
      (tester) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    Json matched(String title, {String template = 'built-in-momo'}) => {
          'status': 'matched',
          'template_id': template,
          'template_version': 1,
          'extractions': [
            {
              'field': 'title',
              'raw': title,
              'normalized': title,
              'span': {'start': 0, 'end': title.length, 'unit': 'utf8_byte'}
            }
          ],
          'warnings': <String>[],
          'proposed_transaction': {
            'wallet_id': '0',
            'category_id': 'uncategorized',
            'title': title,
            'amount': '-5050',
            'currency': 'RWF',
            'income': false,
            'paid': true,
            'occurred_at': '2026-12-10T10:00:00Z',
            'fee': '50',
            'needs_review': true,
          },
          'matched_reason': {
            'strategy': 'fallback',
            'category_id': 'uncategorized',
            'needs_review': true,
            'condition_results': <Json>[]
          },
        };
    const unread = {
      'status': 'review',
      'template_id': null,
      'template_version': null,
      'extractions': <Json>[],
      'warnings': <String>[],
      'review_reason': 'no_template',
      'missing_fields': <String>[],
    };
    final previews = <String, Json?>{
      'unread': unread,
      'readable': matched('Green Market 777'),
      'copy': matched('Copy Shop'),
      'twin': unread,
      'expired': null,
    };
    final receipts = [
      for (final id in previews.keys)
        {...fixtures['unresolved_receipt'] as Json, 'id': id}
    ];
    final account = jsonDecode(jsonEncode(fixtures['bootstrap'])) as Json;
    (account['categories'] as List).add(
        {'id': 'dining', 'version': '1', 'name': 'Dining', 'income': false});
    final reviews = <String, Json>{}, patches = <Json>[];
    final taught = <String, List<Json>>{'contacts': [], 'rules': []};
    var expired = false;
    final client = MockClient((r) async {
      http.Response reply(Object body, [int status = 200]) =>
          http.Response.bytes(utf8.encode(jsonEncode(body)), status);
      if (expired) return reply({'error': 'unauthorized'}, 401);
      final [kind, ...rest] = r.url.pathSegments.skip(2).toList();
      final Json body = r.body.isEmpty ? {} : jsonDecode(r.body);
      if (kind == 'changes') return reply({'error': 'invalid_cursor'}, 410);
      if (kind == 'bootstrap') return reply(account);
      if (kind == 'templates') return reply([]);
      if (kind == 'transactions') {
        patches.add(body);
        final row = account['transactions'][0] as Json;
        row
          ..addAll(body['record'])
          ..['version'] = '2'
          ..['needs_review'] = false;
        return reply({
          'entity': 'transaction',
          'op': 'upsert',
          'id': row['id'],
          'version': '2',
          'record': row
        });
      }
      if (kind != 'receipts') {
        if (r.method == 'POST') taught[kind]!.add(body);
        return reply(r.method == 'POST' ? body : []);
      }
      if (rest.isEmpty) return reply(receipts);
      final id = rest.first;
      if (r.method == 'GET')
        return reply({
          ...receipts.firstWhere((row) => row['id'] == id),
          'sender': 'MoMo',
          'wallet_id': '0',
          'message': id == 'expired' ? null : 'Synthetic message $id',
          'message_expires_at': null,
          'preview': previews[id],
        });
      if (body['action'] == 'retry_preview') return reply(matched('Twin Shop'));
      reviews[id] = body;
      receipts.removeWhere((row) => row['id'] == id);
      return reply({
        'receipt_id': id,
        'state': switch (body['action']) {
          'reject' => 'rejected',
          'correct' => 'posted',
          _ => 'duplicate',
        },
        'transaction_id': null
      });
    });
    final identity = ServerIdentity.fromJson(fixtures['identity']);
    final repository = HostedRepository(
        identity,
        BudgetApi(client, Uri.parse('http://localhost')),
        HostedCache(identity.id, NativeDatabase.memory()));
    addTearDown(client.close);
    var sessionEnded = 0;
    await tester.pumpWidget(MaterialApp(
        home: InboxPage(
            repository: repository,
            initial: BudgetSnapshot.fromJson(account),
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
      await tester.pumpAndSettle();
    }

    Future<void> category(String name) async {
      await press(find.ancestor(
          of: find.text('Category'),
          matching: find
              .byWidgetPredicate((w) => w is DropdownButtonFormField<String>)));
      await press(find.text(name).last);
    }

    // Each settled message leaves, so the next one is always first.
    Future<void> openFirst() =>
        press(find.textContaining('Message received').first);

    // A message that no format reads needs every detail, and teaches nothing.
    await openFirst();
    expect(find.textContaining('no format fits'), findsOneWidget);
    await press(find.text('Save this payment only'));
    expect(find.text('Enter a title'), findsOneWidget);
    expect(reviews, isEmpty);
    await type('Title', 'Corner Shop');
    await type('Total', '2000');
    await category('Dining');
    await press(find.text('Save this payment only'));
    expect(reviews['unread'], {
      'action': 'correct',
      'corrections': {
        'wallet_id': '0',
        'category_id': 'dining',
        'title': 'Corner Shop',
        'occurred_at': '2026-12-10T15:20:00.000Z',
        'amount': '-2000',
        'currency': 'RWF',
        'income': false,
        'fee': null,
      }
    });
    expect(find.text('Review inbox'), findsOneWidget);

    // Only the changed category is sent. Leaving the contact form saves nothing.
    await openFirst();
    expect(find.text('Includes a fee of 50'), findsOneWidget);
    await category('Dining');
    await press(find.text('Save and set up this contact'));
    expect(reviews['readable'], {
      'action': 'correct',
      'corrections': {'category_id': 'dining'}
    });
    expect(find.text('Add contact'), findsOneWidget);
    expect(find.widgetWithText(TextFormField, 'momo'), findsOneWidget);
    expect(find.widgetWithText(TextFormField, 'Green Market 777'),
        findsNWidgets(2));
    expect(tester.widget<CheckboxListTile>(find.byType(CheckboxListTile)).value,
        isFalse);
    await press(find.byTooltip('Back'));
    expect(taught, {'contacts': <Json>[], 'rules': <Json>[]});

    // An unchanged message is approved. The server knew its reference already.
    await openFirst();
    await press(find.text('Save this payment only'));
    expect(reviews['copy'], {'action': 'approve'});
    expect(
        find.text('Already recorded, so nothing was added.'), findsOneWidget);
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();

    // Trying a format fills the form. The user can still pick the original.
    await openFirst();
    await press(find.text('Try a format'));
    await press(find.text('Built-in MoMo format'));
    expect(find.widgetWithText(TextFormField, 'Twin Shop'), findsOneWidget);
    await press(find.text('Already recorded'));
    await press(find.textContaining('Sample Shop 1234567'));
    expect(reviews['twin'], {
      'action': 'mark_duplicate',
      'duplicate_of_receipt_id': '00000000-0000-4000-8000-000000000001'
    });

    // A message without stored text can still be removed, after a question.
    await openFirst();
    expect(find.textContaining('no longer stored'), findsOneWidget);
    expect(find.text('Try a format'), findsNothing);
    await press(find.text('Dismiss'));
    await press(find.text('Cancel'));
    expect(reviews, isNot(contains('expired')));
    await press(find.text('Not a payment'));
    await press(find.text('Remove'));
    expect(reviews['expired'], {'action': 'reject', 'reason': 'not_payment'});
    expect(find.text('None.'), findsOneWidget);

    // A saved payment gets its category, then a rule the user confirms.
    await press(find.text('Sample Shop 1234567'));
    await category('Dining');
    await press(find.text('Save and create a rule'));
    expect(patches.single['expected_version'], '1');
    expect(patches.single['record']['category_id'], 'dining');
    expect(patches.single['record']['amount'], '-1000');
    expect(taught['rules'], isEmpty);
    await press(find.text('Save rule'));
    expect(taught['rules']!.single, {
      'name': 'Sample Shop 1234567',
      'enabled': true,
      'conditions': [
        {
          'type': 'amount',
          'currency': 'RWF',
          'minimum': '1000',
          'maximum': '1000'
        }
      ],
      'target_category_id': 'dining',
      'direction': 'expense',
    });
    expect(taught['contacts'], isEmpty);
    expect(find.text('None.'), findsNWidgets(2));

    expired = true;
    await press(find.byTooltip('Refresh inbox'));
    expect(sessionEnded, 1);
    // The database belongs to this test's fake clock, so close it here.
    await repository.close();
  });
}

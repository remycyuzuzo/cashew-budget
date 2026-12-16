import 'dart:convert';
import 'dart:ffi' hide Size;
import 'dart:io';
import 'package:budget/pages/hosted/hosted_app.dart';
import 'package:budget/pages/hosted/record_editor.dart';
import 'package:budget/struct/server/cache.dart';
import 'package:budget/struct/server/client.dart';
import 'package:budget/struct/server/models.dart';
import 'package:budget/struct/server/repository.dart';
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqlite3/open.dart' as sqlite;

void main() {
  if (Platform.isWindows)
    sqlite.open.overrideFor(sqlite.OperatingSystem.windows,
        () => DynamicLibrary.open('winsqlite3.dll'));
  final fixtures = jsonDecode(File(Platform.environment['CASHEW_FIXTURE'] ??
          '../contracts/examples/payment.json')
      .readAsStringSync()) as Json;
  testWidgets(
      'an unconfirmed expense keeps the draft and retries the exact operation',
      (tester) async {
    final requests = <Json>[];
    final identity = ServerIdentity.fromJson(fixtures['identity']);
    final cache = HostedCache(identity.id, NativeDatabase.memory());
    final client = MockClient((request) async {
      expect(request.method, 'POST');
      expect(request.url.path, '/api/v1/transactions');
      expect(request.headers['X-Cashew-Account'], identity.id);
      final body = jsonDecode(request.body) as Json;
      requests.add(body);
      if (requests.length == 1) throw http.ClientException('lost response');
      return http.Response(
          jsonEncode({
            'id': 'manual',
            'op': 'upsert',
            'entity': 'transaction',
            'version': '1',
            'record': {
              ...body['record'],
              'id': 'manual',
              'version': '1',
              'source': 'manual',
              'needs_review': false,
              'fee': null
            }
          }),
          201);
    });
    final repository = HostedRepository(
        identity, BudgetApi(client, Uri.parse('http://localhost')), cache);
    addTearDown(repository.close);
    addTearDown(client.close);
    await tester.pumpWidget(MaterialApp(
        home: Builder(
            builder: (context) => TextButton(
                onPressed: () => Navigator.push(
                    context,
                    MaterialPageRoute(
                        builder: (_) => RecordEditor(
                            kind: RecordKind.transaction,
                            existing: null,
                            initial:
                                BudgetSnapshot.fromJson(fixtures['bootstrap']),
                            repository: repository,
                            onExpired: () async =>
                                fail('Session should remain open')))),
                child: const Text('New expense')))));
    await tester.tap(find.text('New expense'));
    await tester.pumpAndSettle();
    final fields = find.byType(TextFormField);
    await tester.enterText(fields.at(0), 'QA groceries');
    await tester.enterText(fields.at(1), '1000');
    await tester.ensureVisible(fields.at(2));
    await tester.enterText(fields.at(2), 'Keep this note');
    await tester.ensureVisible(find.text('Save'));
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(find.text('Keep this note'), findsOneWidget);
    await tester.ensureVisible(find.text('Retry same change'));
    await tester.tap(find.text('Retry same change'));
    await tester.pumpAndSettle();
    expect(find.text('New expense'), findsOneWidget);
    expect(requests.length, 2);
    expect(requests[1], requests[0]);
    expect(requests[0]['operation_id'], isNotEmpty);
    expect(requests[0]['record']['amount'], '-1000');
    expect(requests[0]['record']['note'], 'Keep this note');
  });
  testWidgets('an uncategorized SMS counts once and a category resolves it',
      (tester) async {
    await tester.binding.setSurfaceSize(const Size(800, 1400));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final identity = fixtures['identity'] as Json;
    final automated = fixtures['transaction'] as Json;
    final patches = <Json>[];
    final client = MockClient((r) async {
      if (RegExp(r'/(templates|rules|contacts|receipts)$')
          .hasMatch(r.url.path)) {
        // Opening a contact form must not save anything by itself.
        expect(r.method, 'GET');
        return http.Response('[]', 200);
      }
      Json body = {'cursor': '3', 'has_more': false, 'changes': []};
      if (r.url.path.endsWith('/me')) body = identity;
      if (r.url.path.endsWith('/bootstrap'))
        body = {
          ...fixtures['bootstrap'] as Json,
          'categories': [
            ...fixtures['bootstrap']['categories'],
            {'id': 'food', 'version': '1', 'name': 'Food', 'income': false},
            {
              'id': '0',
              'version': '1',
              'name': 'Balance Correction',
              'income': false
            }
          ],
          'transactions': [
            automated,
            {
              ...automated,
              'id': 'manual',
              'title': 'Typed by hand',
              'amount': '-500',
              'source': 'manual',
              'needs_review': false,
              'fee': null
            },
            {
              ...automated,
              'id': 'correction',
              'title': 'Corrected balance',
              'category_id': '0',
              'source': 'manual',
              'needs_review': false,
              'paid': false,
              'fee': null
            }
          ]
        };
      Json change() => {
            'op': 'upsert',
            'entity': 'transaction',
            'id': 'tx-one',
            'version': '2',
            'record': {
              ...automated,
              ...patches.single['record'] as Json,
              'version': '2',
              'needs_review': false
            }
          };
      if (r.method == 'PATCH') {
        expect(r.url.path, '/api/v1/transactions/tx-one');
        patches.add(jsonDecode(r.body) as Json);
        body = change();
      } else if (r.url.path.endsWith('/changes') && patches.isNotEmpty) {
        body = {
          'cursor': '4',
          'has_more': false,
          'changes': [change()]
        };
      }
      return http.Response(jsonEncode(body), 200);
    });
    await tester.pumpWidget(HostedApp(
        api: BudgetApi(client, Uri.parse('http://localhost')),
        cacheFactory: (owner) => HostedCache(owner.id, NativeDatabase.memory()),
        forget: (_) {}));
    await tester.pumpAndSettle();
    expect(find.text('−1,500 RWF'), findsOneWidget);
    expect(
        find.textContaining('Automated · SMS · Needs review'), findsOneWidget);
    await tester.tap(find.text('Automated'));
    await tester.pumpAndSettle();
    expect(find.text('Typed by hand'), findsNothing);
    await tester.tap(find.text('Needs review (1)'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sample Shop 1234567'));
    await tester.pumpAndSettle();
    expect(find.textContaining('From MoMo'), findsOneWidget);
    expect(find.textContaining('Fee 0 RWF'), findsOneWidget);
    expect(find.textContaining('No rule matched'), findsOneWidget);
    await tester.tap(find.text('Uncategorized'));
    await tester.pumpAndSettle();
    expect(find.text('Balance Correction'), findsNothing);
    await tester.tap(find.text('Food').last);
    await tester.pumpAndSettle();
    expect(find.text('Save this payment only'), findsOneWidget);
    await tester.tap(find.text('Save and set up this contact'));
    await tester.pumpAndSettle();
    expect(find.text('Add contact'), findsOneWidget);
    expect(find.widgetWithText(TextFormField, 'momo'), findsOneWidget);
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    expect(patches.single['record']['category_id'], 'food');
    expect(patches.single['record']['amount'], '-1000');
    expect(find.text('Needs review (0)'), findsOneWidget);
    expect(find.text('Nothing here.'), findsOneWidget);
    await tester.tap(find.text('All'));
    await tester.pumpAndSettle();
    expect(find.text('−1,500 RWF'), findsOneWidget);
    expect(find.textContaining('Food · '), findsOneWidget);
    expect(find.textContaining('Automated · SMS'), findsOneWidget);
    expect(find.textContaining('Needs review ·'), findsNothing);
    // Only an entry that already uses the reserved category shows it.
    await tester.tap(find.text('Corrected balance'));
    await tester.pumpAndSettle();
    expect(find.text('Balance Correction'), findsOneWidget);
  });
  testWidgets(
      'cold start, offline retry, login, expiry, different account and logout',
      (tester) async {
    bool offline = true;
    String? account;
    final forgotten = <String>[];
    final opened = <String>[];
    final calls = <String>[];
    final client = MockClient((r) async {
      calls.add(r.method + ' ' + r.url.path);
      if (offline) throw http.ClientException('offline');
      final body = r.body.isEmpty ? {} : jsonDecode(r.body);
      http.Response ok(dynamic result) =>
          http.Response(jsonEncode(result), 200);
      if (r.url.path.endsWith('/sign-in/email')) {
        account = body['email'];
        return ok({'success': true});
      }
      if (account == null ||
          (r.headers['X-Cashew-Account'] ?? account) != account) {
        return http.Response('{"error":"unauthorized"}', 401);
      }
      if (r.url.path.endsWith('/sign-out')) {
        account = null;
        return ok({});
      }
      if (r.url.path.endsWith('/me'))
        return ok(
            {'id': account, 'email': account, 'timezone': 'Africa/Kigali'});
      if (r.url.path.endsWith('/receipts'))
        return ok([
          // Only the first can be settled. The second is still processing.
          fixtures['unresolved_receipt'],
          {...fixtures['unresolved_receipt'], 'state': 'processing'}
        ]);
      if (RegExp(r'/(devices|templates|rules|contacts)$').hasMatch(r.url.path))
        return ok([]);
      if (r.url.path.endsWith('/changes'))
        return ok({'cursor': '3', 'has_more': false, 'changes': []});
      if (r.url.path.endsWith('/bootstrap'))
        return ok({
          ...fixtures['bootstrap'] as Json,
          if (account == 'b@example.invalid') ...{
            'transactions': [],
            'sms_imports': []
          }
        });
      throw StateError('Unexpected request');
    });
    await tester.pumpWidget(HostedApp(
        api: BudgetApi(client, Uri.parse('http://localhost')),
        cacheFactory: (owner) {
          opened.add(owner.id);
          return HostedCache(owner.id, NativeDatabase.memory());
        },
        forget: (owner) => forgotten.add(owner.id)));
    await tester.pumpAndSettle();
    expect(find.text('Open local budget'), findsNothing);
    expect(opened, isEmpty);
    expect(find.textContaining('Could not reach'), findsOneWidget);
    offline = false;
    await tester.tap(find.text('Check existing session'));
    await tester.pumpAndSettle();
    Future<void> login(String email) async {
      await tester.enterText(find.byType(TextFormField).first, email);
      await tester.enterText(
          find.byType(TextFormField).last, 'fixture-only-password');
      await tester.tap(find.text('Sign in'));
      await tester.pumpAndSettle();
    }

    await login('a@example.invalid');
    expect(find.text('Sample Shop 1234567'), findsOneWidget);
    expect(find.text('−1,000 RWF'), findsWidgets);
    // One message and one payment without a category wait for review.
    expect(find.byTooltip('Review inbox (2)'), findsOneWidget);
    for (final label in ['SMS devices', 'Message formats', 'Category rules'])
      expect(find.byTooltip(label), findsOneWidget);
    // The keyboard reaches and opens the inbox.
    bool focused() {
      final at = FocusManager.instance.primaryFocus?.context;
      return at?.findAncestorWidgetOfExactType<IconButton>()?.tooltip ==
          'Review inbox (2)';
    }

    for (var step = 0; step < 10 && !focused(); step++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    expect(focused(), isTrue);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('Not saved: it needs your review'), findsOneWidget);
    expect(find.text('Waiting to be processed'), findsOneWidget);
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('SMS devices'));
    await tester.pumpAndSettle();
    expect(calls.last, 'GET /api/v1/devices');
    expect(find.text('No devices yet.'), findsOneWidget);
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Message formats'));
    await tester.pumpAndSettle();
    expect(calls.last, 'GET /api/v1/templates');
    expect(find.textContaining('No formats yet.'), findsOneWidget);
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Category rules'));
    await tester.pumpAndSettle();
    expect(calls, contains('GET /api/v1/rules'));
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    // A phone has no room for every icon, so they share one menu.
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('SMS automation, 2 to review'));
    await tester.pumpAndSettle();
    expect(find.text('Category rules'), findsOneWidget);
    await tester.tap(find.text('Review inbox (2)'));
    await tester.pumpAndSettle();
    expect(calls, contains('GET /api/v1/receipts'));
    expect(find.text('Payments without a category'), findsOneWidget);
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    tester.view.reset();
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Refresh budget'));
    await tester.pumpAndSettle();
    expect(calls.reversed.take(2), contains('GET /api/v1/changes'));
    account = 'b@example.invalid';
    await tester.tap(find.byTooltip('Refresh budget'));
    await tester.pumpAndSettle();
    expect(find.text('Sample Shop 1234567'), findsNothing);
    expect(find.text('Sign in'), findsOneWidget);
    await login('b@example.invalid');
    expect(find.text('No transactions yet.'), findsOneWidget);
    await tester.tap(find.byTooltip('Sign out'));
    await tester.pumpAndSettle();
    expect(forgotten, ['a@example.invalid', 'b@example.invalid']);
    expect(find.text('Sign in'), findsOneWidget);
    expect(calls.where((c) => c.endsWith('/bootstrap')).length, 2);
  });
}

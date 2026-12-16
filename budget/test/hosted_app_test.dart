import 'dart:convert';
import 'dart:ffi';
import 'dart:io';
import 'package:budget/pages/hosted/hosted_app.dart';
import 'package:budget/pages/hosted/record_editor.dart';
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
    await tester.tap(find.byTooltip('Refresh budget'));
    await tester.pumpAndSettle();
    expect(calls.last, 'GET /api/v1/changes');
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

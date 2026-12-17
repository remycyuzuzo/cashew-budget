import 'dart:convert';
import 'dart:io';
import 'package:budget/pages/automations/devices_page.dart';
import 'package:budget/struct/server/client.dart';
import 'package:budget/struct/server/models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

void main() {
  test('last contact, pending count and the stale threshold', () {
    final now = DateTime.utc(2026, 12, 10, 12);
    SmsDevice device(Duration? age, {int? pending, String status = 'active'}) =>
        SmsDevice.fromJson({
          'id': 'device', 'name': 'Phone', 'source': 'MoMo', 'wallet_id': '0',
          'status': status, 'expires_at': '2027-03-10T15:00:00.000Z',
          'last_receipt': null, 'pending_count': pending,
          'last_used_at': age == null ? null : now.subtract(age).toIso8601String(),
        });
    String? label(Duration? age, [int? pending]) =>
        deviceSeenLabel(device(age, pending: pending), now);
    expect(label(null), isNull);
    expect(label(const Duration(seconds: 59), 0),
        'Last seen just now · 0 pending');
    expect(label(const Duration(minutes: 1)), 'Last seen 1 minute ago');
    expect(label(const Duration(hours: 23), 3),
        'Last seen 23 hours ago · 3 pending');
    expect(label(const Duration(days: 2), 1), 'Last seen 2 days ago · 1 pending');
    expect(deviceIsStale(device(null), now), isFalse);
    expect(deviceIsStale(device(deviceStaleAfter), now), isFalse);
    const late = Duration(hours: 24, seconds: 1);
    expect(deviceIsStale(device(late), now), isTrue);
    expect(deviceIsStale(device(late, status: 'revoked'), now), isFalse);
  });

  final fixtures = jsonDecode(File(Platform.environment['CASHEW_FIXTURE'] ??
          '../contracts/examples/payment.json')
      .readAsStringSync()) as Json;
  testWidgets('create with a fresh login, show the token once, then revoke',
      (tester) async {
    final issued = fixtures['issued_device'] as Json;
    final token = issued['token'] as String;
    final rows = <Json>[];
    var fresh = false, dropResponse = false, expired = false;
    final drafts = <Json>[];
    final client = MockClient((r) async {
      final path = r.method + ' ' + r.url.path;
      if (expired) return http.Response('{"error":"unauthorized"}', 401);
      if (path == 'POST /api/auth/sign-in/email') {
        fresh = (jsonDecode(r.body) as Json)['password'] == 'fixture-password';
        return http.Response(
            fresh ? '{"success":true}' : '{"error":"unauthorized"}',
            fresh ? 200 : 401);
      }
      expect(r.headers['X-Cashew-Account'], fixtures['identity']['id']);
      if (path == 'POST /api/v1/devices') {
        if (!fresh) return http.Response('{"error":"unauthorized"}', 401);
        drafts.add(jsonDecode(r.body) as Json);
        rows.add({...issued['device'] as Json, 'id': 'device-${rows.length}'});
        if (dropResponse) throw http.ClientException('lost response');
        return http.Response(jsonEncode(issued), 201);
      }
      if (r.method == 'DELETE') {
        final row = rows.firstWhere((d) => r.url.path.endsWith(d['id']));
        row['status'] = 'revoked';
        return http.Response(jsonEncode(row), 200);
      }
      expect(path, 'GET /api/v1/devices');
      return http.Response(jsonEncode(rows), 200);
    });
    addTearDown(client.close);
    var sessionEnded = 0;
    await tester.pumpWidget(MaterialApp(
        home: DevicesPage(
            api: BudgetApi(client, Uri.parse('http://localhost')),
            identity: ServerIdentity.fromJson(fixtures['identity']),
            wallets: [ServerWallet(fixtures['wallet'])],
            onExpired: () async => sessionEnded++)));
    await tester.pumpAndSettle();
    expect(find.text('No devices yet.'), findsOneWidget);

    Future<void> press(Finder target) async {
      await tester.ensureVisible(target);
      await tester.tap(target);
      await tester.pumpAndSettle();
    }

    Future<void> fill() async {
      await press(find.text('Device'));
      await tester.enterText(find.byType(TextFormField).at(0), 'My iPhone');
      await tester.enterText(find.byType(TextFormField).at(1), 'MoMo');
      await press(find.text('Create device'));
    }

    await fill();
    expect(find.textContaining('confirm your password'), findsOneWidget);
    await tester.enterText(find.byType(TextFormField).last, 'wrong');
    await press(find.text('Create device'));
    expect(find.text('Check your password.'), findsOneWidget);
    await tester.enterText(find.byType(TextFormField).last, 'fixture-password');
    await press(find.text('Create device'));
    expect(drafts.single, {
      'name': 'My iPhone',
      'source': 'MoMo',
      'wallet_id': '0',
      'expires_in_days': 90
    });
    expect(find.text(token), findsOneWidget);
    expect(find.text(issued['submit_url']), findsOneWidget);

    await press(find.text('I have saved it'));
    expect(find.text('Fictional iPhone'), findsOneWidget);
    expect(find.textContaining('No messages received yet'), findsOneWidget);
    rows.single['last_receipt'] = {
      'state': 'needs_review',
      'received_at': '2026-12-10T15:20:00.000Z'
    };
    final seen = DateTime.now().toUtc();
    rows.single
      ..['last_used_at'] = seen.toIso8601String()
      ..['pending_count'] = 2;
    await press(find.byTooltip('Refresh devices'));
    expect(find.textContaining('needs review'), findsOneWidget);
    expect(find.textContaining('2 pending'), findsOneWidget);
    expect(find.textContaining('No contact'), findsNothing);
    rows.single['last_used_at'] =
        seen.subtract(const Duration(days: 3)).toIso8601String();
    await press(find.byTooltip('Refresh devices'));
    expect(find.textContaining('Last seen 3 days ago'), findsOneWidget);
    expect(find.textContaining('No contact for over 24 hours'), findsOneWidget);
    expect(find.textContaining('csh_sms_', skipOffstage: false), findsNothing);

    // The token of an unconfirmed device is lost, so the user must revoke it.
    dropResponse = true;
    await fill();
    expect(find.textContaining('revoke any new device'), findsOneWidget);
    await press(find.byTooltip('Back'));
    expect(find.text('Fictional iPhone'), findsNWidgets(2));
    for (var left = 2; left > 0; left--) {
      expect(find.text('Revoke'), findsNWidgets(left));
      await press(find.text('Revoke').first);
      await press(find.widgetWithText(FilledButton, 'Revoke'));
    }
    expect(find.text('Revoke'), findsNothing);
    expect(find.textContaining('Revoked'), findsNWidgets(2));

    expired = true;
    await press(find.byTooltip('Refresh devices'));
    expect(sessionEnded, 1);
  });
}

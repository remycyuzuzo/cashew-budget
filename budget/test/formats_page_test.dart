import 'dart:convert';
import 'dart:io';
import 'package:budget/pages/automations/format_draft.dart';
import 'package:budget/pages/automations/formats_page.dart';
import 'package:budget/struct/server/client.dart';
import 'package:budget/struct/server/models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

Json read(String name) =>
    jsonDecode(File('../contracts/examples/$name').readAsStringSync()) as Json;

// The server's bounded text search, without its value checks. The real engine
// is covered by backend/tests/template.test.ts.
(int, int)? locate(String text, Json anchor) {
  var start = 0;
  final after = anchor['after'] as String?,
      before = anchor['before'] as String?;
  if (after != null) {
    var at = -1;
    for (var n = 0; n < (anchor['occurrence'] as int); n++) {
      at = text.indexOf(after, at + 1);
      if (at < 0) return null;
    }
    start = at + after.length;
  }
  var end = before == null ? text.length : text.indexOf(before, start);
  if (end < 0) return null;
  while (start < end && text[start].trim().isEmpty) start++;
  while (end > start && text[end - 1].trim().isEmpty) end--;
  return start < end ? (start, end) : null;
}

Json evaluate(Json template, String message) {
  Json unmatched(String status, String reason, List<String> missing) => {
        'status': status,
        'review_reason': reason,
        'missing_fields': missing,
        'extractions': <Json>[],
        'warnings': <String>[],
      };
  final text = message.toLowerCase();
  if ((template['excluded_phrases'] as List)
      .any((p) => text.contains((p as String).toLowerCase())))
    return unmatched('rejected', 'non_payment', []);
  final found = <String, String>{}, extractions = <Json>[];
  for (final Json anchor in template['fields']) {
    final span = locate(message, anchor);
    if (span == null) continue;
    final raw = message.substring(span.$1, span.$2);
    found[anchor['field']] = raw;
    final start = utf8.encode(message.substring(0, span.$1)).length;
    extractions.add({
      'field': anchor['field'],
      'raw': raw,
      'normalized': raw,
      'span': {
        'start': start,
        'end': start + utf8.encode(raw).length,
        'unit': 'utf8_byte'
      }
    });
  }
  if (!found.containsKey('principal') || !found.containsKey('title'))
    return unmatched('review', 'missing_required_field', [
      for (final name in ['principal', 'title'])
        if (!found.containsKey(name)) name
    ]);
  String digits(String raw) => raw.replaceAll(RegExp(r'[^\d.]'), '');
  final fee = found['fee'] == null ? null : digits(found['fee']!);
  final amount = digits(found['principal']!);
  return {
    'status': 'matched',
    'extractions': extractions,
    'warnings': [if (!found.containsKey('fee')) 'fee_missing'],
    'proposed_transaction': {
      'title': found['title'],
      'amount': fee == null
          ? '-$amount'
          : '-${(num.parse(amount) + num.parse(fee)).toStringAsFixed(2)}',
      'currency': 'KES',
      'fee': fee,
      'occurred_at': '2026-12-13T05:15:00Z',
    },
  };
}

void main() {
  final contract = read('automation.json');

  test('learns wording that finds every contract value again', () {
    for (final Json simulation in contract['simulations']) {
      final message = simulation['request']['message'] as String;
      final preview = FormatPreview.fromJson(message, simulation['result']);
      for (final Json item in simulation['result']['extractions']) {
        final span = preview.spans[item['field']]!;
        expect(message.substring(span.start, span.end), item['raw']);
        final anchor =
            inferAnchor(item['field'], message, span.start, span.end)!;
        expect(locate(message, anchor.toJson(item['field'])),
            (span.start, span.end),
            reason: '${item['field']} in "$message"');
        for (final wording in [anchor.after, anchor.before])
          expect(wording ?? '', isNot(matches(r'\d')));
      }
    }
  });

  test('repeats, message edges and unusable selections', () {
    FieldAnchor? infer(String name, String message, String value) {
      final start = message.lastIndexOf(value);
      return inferAnchor(name, message, start, start + value.length);
    }

    expect(infer('title', 'A • 12 • Shop • end', 'Shop')!.occurrence, 2);
    final whole = infer('principal', 'KES 12 paid to Shop', 'KES 12')!;
    expect([whole.after, whole.before], [null, ' paid ']);
    expect(infer('title', 'Paid to Shop', 'Shop')!.before, isNull);
    expect(infer('title', 'Shop', 'Shop'), isNull);
    expect(infer('title', 'Paid to Shop', ' '), isNull);
    // "a" also appears inside the title, so nothing marks where it ends.
    expect(infer('title', 'to Cara12', 'Cara'), isNull);
    expect(infer('fee', 'fee KES 5 9', 'KES 5')!.before, isNull);
  });

  test('lists money beside a currency and recognizes the balance', () {
    final found = moneyCandidates(
        'Paid KSh 2,500 to Shop 77. Fee 10kes. New balance: KES 9 000.50',
        ['KES', 'KSH']);
    expect([for (final m in found) (m.text, m.balance)],
        [('KSh 2,500', false), ('10kes', false), ('KES 9 000.50', true)]);
  });

  test('a saved contract version survives editing unchanged', () {
    for (final Json version in contract['templates']) {
      final draft = FormatDraft.fromVersion('Saved', {
        ...version,
        'examples': [
          {'expected': 'payment', 'message': 'm', 'amount': '-12.50'}
        ]
      });
      final original = {...version}
        ..remove('template_id')
        ..remove('version')
        ..remove('immutable');
      expect(draft.definition(), original);
      expect(draft.examples.single.toJson(false)['amount'], '-12.50');
    }
  });

  testWidgets('two formats by highlighting, with a visible failed case',
      (tester) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final rows = <Json>[];
    var expired = false;
    final client = MockClient((r) async {
      http.Response reply(Object body, [int status = 200]) =>
          http.Response.bytes(utf8.encode(jsonEncode(body)), status);
      if (expired) return reply({'error': 'unauthorized'}, 401);
      final path = r.url.path.replaceFirst('/api/v1/templates', '');
      final body = r.body.isEmpty ? <String, dynamic>{} : jsonDecode(r.body);
      if (r.method == 'GET') return reply(rows);
      if (path == '/preview')
        return reply(evaluate(body['template'], body['message']));
      Json version(int number) => {
            'template_id': 'id',
            'version': number,
            'immutable': true,
            ...body['definition'] as Json,
            'examples': body['examples'],
          };
      if (path == '') {
        rows.add({
          'id': 'format-${rows.length}',
          'name': body['name'],
          'enabled': true,
          'active_version': null,
          'versions': [version(1)],
        });
        return reply(rows.last, 201);
      }
      final row = rows.firstWhere((row) => path.startsWith('/${row['id']}'));
      final versions = row['versions'] as List;
      if (path.endsWith('/versions')) {
        versions.add(version(versions.length + 1));
      } else if (path.endsWith('/publish')) {
        expect(body['expected_active_version'], row['active_version']);
        final chosen = versions[body['version'] - 1] as Json;
        final failed = [
          for (final Json e in chosen['examples'])
            if ((evaluate(chosen, e['message'])['proposed_transaction']
                    ?['amount']) !=
                e['amount'])
              0
        ];
        if (failed.isNotEmpty)
          return reply({'error': 'examples_failed', 'failed': failed}, 409);
        row['active_version'] = body['version'];
      } else {
        row.addAll(body);
      }
      return reply(row);
    });
    addTearDown(client.close);
    var sessionEnded = 0;
    await tester.pumpWidget(MaterialApp(
        home: FormatsPage(
            api: BudgetApi(client, Uri.parse('http://localhost')),
            identity: ServerIdentity.fromJson(read('payment.json')['identity']),
            wallets: [
              ServerWallet({
                'id': 'kes',
                'version': '1',
                'name': 'Mobile',
                'currency': 'KES'
              })
            ],
            categories: [
              ServerCategory({
                'id': 'food',
                'version': '1',
                'name': 'Food',
                'income': false
              })
            ],
            onExpired: () async => sessionEnded++)));
    await tester.pumpAndSettle();
    expect(find.textContaining('No formats yet'), findsOneWidget);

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

    Future<void> addExample(String message, {bool payment = true}) async {
      await press(find.text('Add example'));
      await tester.enterText(find.byType(TextField).last, message);
      if (!payment) await press(find.text('This is a completed payment'));
      await press(find.widgetWithText(FilledButton, 'Add'));
    }

    Future<void> highlight(String message, String value, String label) async {
      final target = find.byWidgetPredicate(
          (w) => w is SelectableText && w.textSpan?.toPlainText() == message);
      final start = message.indexOf(value);
      tester.widget<SelectableText>(target).onSelectionChanged!(
          TextSelection(baseOffset: start + value.length, extentOffset: start),
          SelectionChangedCause.longPress);
      await tester.pump();
      await press(find.widgetWithText(ActionChip, label));
    }

    Future<void> publish(int version) async {
      await press(find.text('Publish version $version'));
      await press(find.widgetWithText(FilledButton, 'Publish'));
    }

    await press(find.text('Format'));
    await type('Format name', 'Kenya payments');
    await type('Provider', 'Kenya Mobile');
    await type('Message sender', 'KMONEY');
    const paid = 'Ref KES42: Paid KSh 2,500 to Café ☕ Nairobi on '
        '2026-12-13 08:15:00. New balance KES 9,000.';
    await addExample(paid);
    await press(find.text('Save draft'));
    expect(find.text('Use digits only, such as 2500 or 12.50'), findsOneWidget);
    await highlight(paid, 'KSh 2,500', 'Amount');
    await highlight(paid, 'Café ☕ Nairobi', 'Title');
    await type('Expected total for example 1', '2500');
    expect(find.textContaining('-2500 KES · Café ☕ Nairobi\n'), findsOneWidget);
    expect(find.text('KSh 2,500: Amount'), findsOneWidget);
    expect(find.text('KES 9,000: Balance, not used'), findsOneWidget);
    expect(find.byIcon(Icons.check_circle), findsOneWidget);

    // Move one boundary and compare the two results.
    await press(find.byTooltip('Edit title wording'));
    await tester.enterText(
        find.widgetWithText(TextFormField, 'Text after it'), ' ☕');
    await press(find.text('Apply'));
    expect(find.textContaining(RegExp(r'^-2500 KES · Café\n')), findsOneWidget);
    expect(
        find.textContaining('Before this change: -2500 KES · Café ☕ Nairobi\n'),
        findsOneWidget);

    // A failed payment still matches, so it must stay visible and block use.
    const cancelled =
        'Ref KES43: Paid KSh 90 to Shop ☕ on 2026-12-13. Cancelled';
    await addExample(cancelled, payment: false);
    expect(find.byIcon(Icons.error), findsOneWidget);
    expect(find.textContaining('1 example fails'), findsOneWidget);
    await press(find.text('Save draft'));
    expect(find.textContaining('Draft, not used yet'), findsOneWidget);
    await publish(1);
    expect(find.textContaining('a saved example fails'), findsOneWidget);
    expect(rows.single['active_version'], isNull);

    await press(find.text('Edit'));
    expect(find.byIcon(Icons.error), findsOneWidget);
    await highlight(cancelled, 'Cancelled', 'Wording to ignore');
    expect(find.byIcon(Icons.error), findsNothing);
    expect(
        find.text('Ignored: it contains wording to ignore.'), findsOneWidget);
    await press(find.text('Save draft'));
    await publish(2);
    expect(find.textContaining('In use: version 2'), findsOneWidget);

    await press(find.text('Format'));
    await type('Format name', 'Card');
    await type('Provider', 'Sample Card');
    await type('Message sender', 'CARD');
    const card = 'CARD OK • USD 12.50 spent at Niño Books • fee USD 0.25';
    await addExample(card);
    await highlight(card, 'USD 12.50', 'Amount');
    await highlight(card, 'Niño Books', 'Title');
    await highlight(card, 'USD 0.25', 'Fee');
    await type('Expected total for example 1', '12.5');
    expect(find.byIcon(Icons.error), findsOneWidget);
    await type('Expected total for example 1', '12.75');
    expect(find.text('USD 0.25: Fee'), findsOneWidget);
    expect(find.byIcon(Icons.check_circle), findsOneWidget);
    await press(find.text('Save draft'));
    expect(rows.last['versions'].single['examples'].single['amount'], '-12.75');
    expect(rows.last['versions'].single['wallet_id'], 'kes');
    await publish(1);
    expect(rows.last['active_version'], 1);

    // Leaving with unsaved changes asks first.
    await press(find.text('Edit').last);
    await type('Provider', 'Other');
    await press(find.byTooltip('Back'));
    await press(find.text('Discard'));
    expect(rows.last['versions'], hasLength(1));

    expired = true;
    await press(find.byTooltip('Refresh formats'));
    expect(sessionEnded, 1);
  });
}

import 'dart:convert';
import 'dart:io';
import 'dart:ffi';
import 'package:budget/struct/server/cache.dart';
import 'package:budget/struct/server/client.dart';
import 'package:budget/struct/server/models.dart';
import 'package:budget/struct/server/repository.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqlite3/open.dart' as sqlite;

void main() {
  if (Platform.isWindows) {
    sqlite.open.overrideFor(sqlite.OperatingSystem.windows,
        () => DynamicLibrary.open('winsqlite3.dll'));
  }
  final fixtures = jsonDecode(File(Platform.environment['CASHEW_FIXTURE'] ??
          '../contracts/examples/payment.json')
      .readAsStringSync()) as Json;
  final owner = ServerIdentity.fromJson(fixtures['identity']);
  test('fixture preserves exact money, fee, timestamp, IDs and large revisions',
      () {
    final row = ServerTransaction(fixtures['transaction']);
    expect(row.toJson(), fixtures['transaction']);
    expect(row.occurredAt, DateTime.utc(2026, 12, 10, 15, 19, 31));
    expect(ServerTransaction({...row.toJson(), 'fee': null}).fee, isNull);
    expect(Money('-9007199254740993.01', 'USD').minor.toString(),
        '-900719925474099301');
    expect(Money.display(BigInt.from(-120050), 'USD'), '−1,200.50 USD');
    for (final patch in [
      {'amount': '-1000.11'},
      {'currency': 'ZZZ'},
      {'income': true}
    ]) {
      expect(() => ServerTransaction({...row.toJson(), ...patch}),
          throwsFormatException);
    }
  });
  test(
      'two owners have separate caches and an interrupted response cannot replace a budget',
      () async {
    final a = HostedCache(owner.id, NativeDatabase.memory());
    final other = ServerIdentity.fromJson(
        {...fixtures['identity'] as Json, 'id': 'acct-b'});
    final b = HostedCache(other.id, NativeDatabase.memory());
    addTearDown(a.close);
    addTearDown(b.close);
    expect(owner.cacheKey, isNot(other.cacheKey));
    var down = true;
    final mock = MockClient((r) async {
      expect(r.headers['X-Cashew-Account'], owner.id);
      if (down) throw http.ClientException('offline');
      return http.Response(
          jsonEncode(fixtures[
              r.url.path.endsWith('bootstrap') ? 'bootstrap' : 'changes']),
          200);
    });
    final api = BudgetApi(mock, Uri.parse('https://example.invalid'));
    final repo = HostedRepository(owner, api, a);
    expect(() => HostedRepository(other, api, a), throwsStateError);
    await expectLater(repo.refresh(), throwsA(isA<ApiFailure>()));
    expect(await a.cursor(), isNull);
    down = false;
    expect((await repo.refresh()).transactions.single.id, 'tx-one');
    down = true;
    await expectLater(repo.refresh(), throwsA(isA<ApiFailure>()));
    expect((await a.snapshot()).cursor, '3');
    down = false;
    expect((await repo.refresh()).transactions, isEmpty);
    expect(await a.cursor(), '4');
    expect(await b.cursor(), isNull);
  });
  test('replayed pages keep import links, corrections and manual records',
      () async {
    final cache = HostedCache(owner.id, NativeDatabase.memory());
    addTearDown(cache.close);
    final automated = fixtures['transaction'] as Json;
    final origin = (fixtures['bootstrap']['sms_imports'] as List).single;
    final manual = {
      ...automated,
      'id': 'manual',
      'source': 'manual',
      'needs_review': false,
      'fee': null
    };
    Json upsert(String entity, Json record) => {
          'op': 'upsert',
          'entity': entity,
          'id': record['id'],
          'version': record['version'],
          'record': record
        };
    ChangePage page(String cursor, List<Json> changes) => ChangePage.fromJson(
        {'cursor': cursor, 'has_more': false, 'changes': changes});
    await cache.replace(BudgetSnapshot.fromJson({
      ...fixtures['bootstrap'] as Json,
      'transactions': [manual],
      'sms_imports': []
    }));
    await cache.apply(
        '3',
        page('5',
            [upsert('transaction', automated), upsert('sms_import', origin)]));
    await cache.apply(
        '5',
        page('7', [
          upsert('category',
              {'id': 'food', 'version': '1', 'name': 'Food', 'income': false}),
          upsert('transaction', {
            ...automated,
            'version': '2',
            'category_id': 'food',
            'needs_review': false
          }),
        ]));
    final data = await cache.snapshot();
    expect(data.imports['tx-one']!.toJson(), origin);
    final rows = {for (final t in data.transactions) t.id: t};
    expect(rows['tx-one']!.categoryId, 'food');
    expect(rows['tx-one']!.source, 'sms');
    expect(rows['manual']!.toJson(), manual);

    await expectLater(
        cache.apply(
            '7',
            page('8', [
              upsert('sms_import', {...origin, 'id': 'missing'})
            ])),
        throwsFormatException);
    await cache.apply(
        '7',
        page('8', [
          {
            'op': 'delete',
            'entity': 'transaction',
            'id': 'tx-one',
            'version': '3'
          }
        ]));
    final after = await cache.snapshot();
    expect(after.imports, isEmpty);
    expect(after.transactions.single.id, 'manual');
  });
  test('invalid page rolls back both rows and cursor, even after reopening',
      () async {
    final scratch = Directory.systemTemp.createTempSync('cashew-sync-');
    final file = File('${scratch.path}/hosted.sqlite');
    var cache = HostedCache(owner.id, NativeDatabase(file));
    try {
      final snapshot = BudgetSnapshot.fromJson(fixtures['bootstrap']);
      await cache.replace(snapshot);
      final bad = ChangePage.fromJson({
        'cursor': '5',
        'has_more': false,
        'changes': [
          ...fixtures['changes']['changes'] as List,
          {
            'op': 'upsert',
            'entity': 'transaction',
            'id': 'new',
            'version': '1',
            'record': {
              ...fixtures['transaction'] as Json,
              'id': 'new',
              'wallet_id': 'bad'
            }
          },
        ]
      });
      await expectLater(cache.apply('3', bad), throwsFormatException);
      await cache.close();
      cache = HostedCache(owner.id, NativeDatabase(file));
      expect((await cache.snapshot()).transactions.single.id, 'tx-one');
      expect(await cache.cursor(), '3');
      final good = ChangePage.fromJson(fixtures['changes']);
      await cache.apply('3', good);
      await expectLater(cache.apply('3', good), throwsStateError);
      expect((await cache.snapshot()).transactions, isEmpty);
    } finally {
      await cache.close();
      scratch.deleteSync(recursive: true);
    }
  });
  test(
      'expired cursor bootstraps again, session changes propagate as unauthorized',
      () async {
    final cache = HostedCache(owner.id, NativeDatabase.memory());
    addTearDown(cache.close);
    await cache.replace(BudgetSnapshot.fromJson(fixtures['bootstrap']));
    var expiredSession = false;
    final calls = <String>[];
    final mock = MockClient((r) async {
      calls.add(r.url.path);
      if (expiredSession) return http.Response('{"error":"unauthorized"}', 401);
      if (r.url.path.endsWith('changes'))
        return http.Response('{"error":"invalid_cursor"}', 410);
      return http.Response(jsonEncode(fixtures['bootstrap']), 200);
    });
    final repo = HostedRepository(
        owner, BudgetApi(mock, Uri.parse('https://example.invalid')), cache);
    expect((await repo.refresh()).cursor, '3');
    expect(calls, ['/api/v1/changes', '/api/v1/bootstrap']);
    expiredSession = true;
    await expectLater(
        repo.refresh(),
        throwsA(
            isA<ApiFailure>().having((e) => e.sessionEnded, 'expired', true)));
  });
}

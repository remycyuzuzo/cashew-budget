import 'cache.dart';
import 'client.dart';
import 'models.dart';

class HostedRepository {
  final ServerIdentity identity;
  final BudgetApi api;
  final HostedCache cache;
  Future<BudgetSnapshot>? _pulling;
  HostedRepository(this.identity, this.api, this.cache) {
    if (cache.owner != identity.id)
      throw StateError('Cache belongs to another account');
  }
  Future<BudgetSnapshot> refresh() =>
      _pulling ??= _pull().whenComplete(() => _pulling = null);
  Future<BudgetSnapshot> _pull() async {
    var cursor = await cache.cursor();
    if (cursor != null) {
      try {
        while (true) {
          final page = await api.changes(identity.id, cursor!);
          await cache.apply(cursor, page);
          if (!page.hasMore) return cache.snapshot();
          cursor = page.cursor;
        }
      } on ApiFailure catch (e) {
        if (e.status != 410) rethrow;
      } on FormatException {
        // A change this version cannot read or place. The failed page was not
        // saved, and a full download leaves out what is unknown.
      }
    }
    final data = await api.bootstrap(identity.id);
    await cache.replace(data);
    return cache.snapshot();
  }

  // Wait out a pull started before the mutation, then pull again. Never use
  // the operation replay response as the latest revision of a record.
  Future<void> write(RecordKind kind, String method, String operation,
      {String? id, String? version, Json? record}) async {
    await api.write(identity.id, kind, method, operation,
        id: id, version: version, record: record);
  }

  Future<BudgetSnapshot> afterWrite() async {
    try {
      await _pulling;
    } on ApiFailure {/* Retry a fresh pull after the commit. */}
    return refresh();
  }

  Future<void> close() async {
    try {
      await _pulling;
    } catch (_) {/* Release even after an interrupted request. */}
    await cache.close();
  }
}

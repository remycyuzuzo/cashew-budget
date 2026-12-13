import 'dart:convert';
import 'dart:html' as html;
import 'dart:typed_data';
import 'package:drift/web.dart';
import 'cache.dart';
import 'models.dart';

// sessionStorage isolates tabs while allowing a reload to reuse its cursor.
// On quota or privacy restrictions, keep serving the live SQLite connection.
class _TabStorage implements DriftWebStorage {
  final String key;
  _TabStorage(this.key);
  @override
  Future<void> open() async {}
  @override
  Future<void> close() async {}
  @override
  Future<Uint8List?> restore() async {
    try {
      final value = html.window.sessionStorage[key];
      return value == null ? null : base64Decode(value);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> store(Uint8List data) async {
    try {
      html.window.sessionStorage[key] = base64Encode(data);
    } catch (_) {
      _remove(key);
    }
  }
}

void _remove(String key) {
  try {
    html.window.sessionStorage.remove(key);
  } catch (_) {/* Storage unavailable. */}
}

HostedCache openHostedCache(ServerIdentity identity) => HostedCache(
    identity.id, WebDatabase.withStorage(_TabStorage(identity.cacheKey)));
void forgetHostedCache(ServerIdentity identity) => _remove(identity.cacheKey);

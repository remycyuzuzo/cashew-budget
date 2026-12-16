import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:drift/drift.dart';
import '../../struct/server/models.dart';
import 'backup_file_native.dart' if (dart.library.html) 'backup_file_web.dart';

const backupSchema = 46;

/// The tables that move, with their keys. Parents come first.
const backupKeys = {
  'wallets': 'wallet_pk',
  'categories': 'category_pk',
  'objectives': 'objective_pk',
  'budgets': 'budget_pk',
  'category_budget_limits': 'category_limit_pk',
  'associated_titles': 'associated_title_pk',
  'transactions': 'transaction_pk',
  'app_settings': 'settings_pk',
  'scanner_templates': 'scanner_template_pk',
  'delete_logs': 'delete_log_pk',
};

// The server keeps only these, so the others never leave the browser.
const _movedSettings = {'theme', 'locale', 'firstDayOfWeek'};

/// A backup that cannot be imported, explained for the user.
class BackupProblem implements Exception {
  final String message;
  const BackupProblem(this.message);
}

class BackupWallet {
  final String id, name, currency;

  /// Added up here, to compare with what the server calculates.
  double paid = 0, upcoming = 0;
  BackupWallet(this.id, this.name, this.currency);
}

class Backup {
  final String name;

  /// SHA-256 of the file. The server uses it to resume the same import.
  final String fingerprint;

  /// Rows as SQLite holds them, always in the same order. Preferences are cut
  /// to the ones that move.
  final Map<String, List<Json>> rows;

  /// Preferences that stay in the old app.
  final int settingsLeftOut;
  Backup(this.name, this.fingerprint, this.rows, this.settingsLeftOut);

  Map<String, int> get counts =>
      {for (final e in rows.entries) e.key: e.value.length};

  late final List<BackupWallet> wallets = () {
    final found = {
      for (final w in rows['wallets']!)
        w['wallet_pk'] as String: BackupWallet(w['wallet_pk'], w['name'],
            (w['currency'] as String? ?? '').toUpperCase())
    };
    for (final t in rows['transactions']!) {
      final wallet = found[t['wallet_fk']];
      final amount = (t['amount'] as num).toDouble();
      if (t['paid'] == 1)
        wallet?.paid += amount;
      else
        wallet?.upcoming += amount;
    }
    return found.values.toList();
  }();

  /// Entries with a link in the note. Old attachments are such links.
  late final List<Json> linked = rows['transactions']!
      .where((t) => (t['note'] as String).contains(RegExp('https?://')))
      .toList();

  /// A name the user can recognise for one row.
  String label(String table, String id) {
    final row = _byId.putIfAbsent(table,
        () => {for (final r in rows[table]!) '${r[backupKeys[table]]}': r})[id];
    final name = row?['name'] ?? row?['title'] ?? row?['template_name'];
    return name is String && name.trim().isNotEmpty ? name : id;
  }

  final _byId = <String, Map<String, Json>>{};
}

/// Lets the user choose a file. Returns null if they choose none.
Future<Backup?> pickBackup() async {
  final file = await pickFile();
  return file == null ? null : readBackup(file.$1, file.$2);
}

Future<Backup> readBackup(String name, Uint8List bytes) async {
  if (bytes.length < 100 ||
      ascii.decode(bytes.sublist(0, 15), allowInvalid: true) !=
          'SQLite format 3')
    throw const BackupProblem('This is not a Cashew backup. Choose the .sql or '
        '.sqlite file that Cashew exported.');
  final fingerprint = sha256.convert(bytes).toString();
  try {
    return await withBackupCopy(bytes, (db) async {
      await db.ensureOpen(_Reader());
      var leftOut = 0;
      final rows = <String, List<Json>>{};
      for (final MapEntry(key: table, value: key) in backupKeys.entries) {
        rows[table] = [
          for (final row
              in await db.runSelect('SELECT * FROM $table ORDER BY $key', []))
            {...row}
        ];
      }
      rows['app_settings'] = rows['app_settings']!.map((row) {
        // Drift named the column after the field settingsJSON.
        final all = _settings(row['settings_j_s_o_n']);
        final moved = {
          for (final key in _movedSettings)
            if (all.containsKey(key)) key: all[key]
        };
        leftOut += all.length - moved.length;
        return {
          'settings_pk': row['settings_pk'],
          'settings_json': jsonEncode(moved)
        };
      }).toList();
      return Backup(name, fingerprint, rows, leftOut);
    });
  } on BackupProblem {
    rethrow;
  } catch (_) {
    throw const BackupProblem(
        'This backup could not be read. Export it again from Cashew.');
  }
}

Json _settings(Object? json) {
  try {
    return jsonDecode(json as String) as Json;
  } catch (_) {
    return {};
  }
}

// Reads the version without letting Drift upgrade or write anything.
class _Reader implements QueryExecutorUser {
  @override
  int get schemaVersion => backupSchema;
  @override
  Future<void> beforeOpen(QueryExecutor db, OpeningDetails details) async {
    final version = details.versionBefore ?? 0;
    if (version > backupSchema)
      throw const BackupProblem('This backup comes from a newer Cashew version '
          'than this importer supports.');
    if (version < backupSchema)
      throw const BackupProblem('This backup comes from an older Cashew '
          'version. Open it in the latest Cashew app, then export it again.');
    await db.ensureOpen(this);
    await db.runCustom('PRAGMA query_only = ON');
  }
}

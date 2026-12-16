import 'dart:io';
import 'package:drift/drift.dart';
import 'package:drift/native.dart';

/// Hosted budgets run only in a browser. Tests read files themselves.
Future<(String, Uint8List)?> pickFile() =>
    throw UnsupportedError('Choosing a backup needs a browser');

/// Opens a temporary copy, which is deleted afterwards.
Future<T> withBackupCopy<T>(
    Uint8List bytes, Future<T> Function(QueryExecutor) read) async {
  final folder = await Directory.systemTemp.createTemp('cashew-import-');
  try {
    final file = File('${folder.path}/copy.sqlite');
    await file.writeAsBytes(bytes);
    final db = NativeDatabase(file);
    try {
      return await read(db);
    } finally {
      await db.close();
    }
  } finally {
    await folder.delete(recursive: true);
  }
}

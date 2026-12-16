import 'package:drift/drift.dart';
import 'package:drift/web.dart';
import 'package:file_picker/file_picker.dart';

Future<(String, Uint8List)?> pickFile() async {
  final picked = await FilePicker.platform.pickFiles(withData: true);
  final file = picked?.files.single;
  return file?.bytes == null ? null : (file!.name, file.bytes!);
}

/// Opens a copy in memory. Nothing is ever stored.
Future<T> withBackupCopy<T>(
    Uint8List bytes, Future<T> Function(QueryExecutor) read) async {
  final db = WebDatabase.withStorage(_Copy(bytes));
  try {
    return await read(db);
  } finally {
    await db.close();
  }
}

class _Copy implements DriftWebStorage {
  final Uint8List bytes;
  _Copy(this.bytes);
  @override
  Future<void> open() async {}
  @override
  Future<void> close() async {}
  @override
  Future<Uint8List?> restore() async => bytes;
  @override
  Future<void> store(Uint8List data) async {}
}

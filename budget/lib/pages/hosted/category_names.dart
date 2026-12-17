import '../../struct/server/models.dart';

/// A category's name, after its parent's when it has one.
String categoryPath(List<ServerCategory> all, ServerCategory c) {
  final parent = all.where((p) => p.id == c.parentId).firstOrNull;
  return parent == null ? c.name : '${parent.name} › ${c.name}';
}

/// The main category and subcategory that records store for one choice.
(String, String?) categoryParts(List<ServerCategory> all, String id) {
  final parent = all.where((c) => c.id == id).firstOrNull?.parentId;
  return parent == null ? (id, null) : (parent, id);
}

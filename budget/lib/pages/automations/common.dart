import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';

/// What to say when a save did not return a result.
String saveFailure(Object e) =>
    e is ApiFailure && e.status >= 400 && e.status < 500
        ? e.message
        : 'The result is unconfirmed. Go back and check the list before '
            'saving again.';

String localMoment(BuildContext context, String time) {
  final local = DateTime.parse(time).toLocal();
  final dates = MaterialLocalizations.of(context);
  return '${dates.formatCompactDate(local)} '
      '${dates.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
}

extension CategoryChoice on ServerCategory {
  /// Whether a payment can be filed under this category by itself. A
  /// subcategory also needs its parent.
  bool get isMain => !isReserved && parentId == null;
}

/// A problem that a screen reader announces as soon as it appears.
class ErrorNote extends StatelessWidget {
  final String message;
  const ErrorNote(this.message, {super.key});

  @override
  Widget build(BuildContext context) => Semantics(
      liveRegion: true,
      child: Text(message,
          style: TextStyle(color: Theme.of(context).colorScheme.error)));
}

Future<bool> confirm(BuildContext context,
        {required String title,
        required String action,
        String? content}) async =>
    await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
                title: Text(title),
                content: content == null ? null : Text(content),
                actions: [
                  TextButton(
                      onPressed: () => Navigator.pop(ctx, false),
                      child: const Text('Cancel')),
                  FilledButton(
                      onPressed: () => Navigator.pop(ctx, true),
                      child: Text(action)),
                ])) ??
    false;

/// A dropdown that stays valid when its options or value change.
class ChoiceField<T> extends StatelessWidget {
  final String label;
  final T? value;
  final Map<T, String> options;

  /// Null disables the field.
  final ValueChanged<T>? onChanged;
  const ChoiceField(
      {super.key,
      required this.label,
      required this.value,
      required this.options,
      required this.onChanged});

  @override
  Widget build(BuildContext context) => DropdownButtonFormField<T>(
      key: ValueKey((label, value, options.keys.join(' '))),
      initialValue: options.containsKey(value) ? value : null,
      isExpanded: true,
      decoration: InputDecoration(labelText: label),
      items: [
        for (final e in options.entries)
          DropdownMenuItem(
              value: e.key,
              child: Text(e.value, overflow: TextOverflow.ellipsis))
      ],
      onChanged: onChanged == null ? null : (v) => onChanged!(v as T),
      validator: (v) => v == null ? 'Required' : null);
}

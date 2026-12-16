import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'common.dart';
import 'rule_draft.dart';

class ContactEditor extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final List<ServerCategory> categories;

  /// A copy that this screen may change.
  final SmsContact contact;
  final Future<void> Function() onExpired;
  const ContactEditor(
      {super.key,
      required this.api,
      required this.identity,
      required this.categories,
      required this.contact,
      required this.onExpired});
  @override
  State<ContactEditor> createState() => _ContactEditorState();
}

class _ContactEditorState extends State<ContactEditor> {
  late final SmsContact contact = widget.contact;
  bool changed = false, saving = false;
  String? error;

  void change(VoidCallback action) => setState(() {
        action();
        changed = true;
        error = null;
      });

  Future<void> save() async {
    if (saving) return;
    final problem = contact.problem;
    if (problem != null) {
      setState(() => error = problem);
      return;
    }
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await widget.api.send(contact.id == null ? 'POST' : 'PATCH',
          '/api/v1/contacts${contact.id == null ? '' : '/${Uri.encodeComponent(contact.id!)}'}',
          owner: widget.identity.id, body: contact.toJson());
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(() => error = e is ApiFailure && e.code == 'in_use'
          ? 'One of these identifiers is repeated or belongs to another contact.'
          : saveFailure(e));
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Widget category(String label, bool income, ValueChanged<String?> onChanged) =>
      ChoiceField<String?>(
          label: label,
          value: contact.category(income),
          options: {
            null: 'Let rules decide',
            for (final c in widget.categories)
              if (c.income == income) c.id: c.name
          },
          onChanged: saving ? null : (v) => change(() => onChanged(v)));

  Widget identifier(ContactAlias alias) => Card(
      key: ObjectKey(alias),
      child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 4, 4, 4),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
                child: Column(children: [
              TextFormField(
                  initialValue: alias.provider,
                  enabled: !saving,
                  maxLength: 80,
                  decoration: const InputDecoration(
                      labelText: 'Provider',
                      helperText: 'The provider in your SMS format. '
                          'Use momo for the built-in one.',
                      helperMaxLines: 3,
                      counterText: ''),
                  onChanged: (v) => change(() {
                        alias.provider = v;
                        alias.verified = false;
                      })),
              TextFormField(
                  initialValue: alias.value,
                  enabled: !saving,
                  maxLength: 250,
                  decoration: const InputDecoration(
                      labelText: 'Name or number in the message',
                      helperText: 'The whole name, exactly as it appears',
                      counterText: ''),
                  // A different identifier needs to be checked again.
                  onChanged: (v) => change(() {
                        alias.value = v;
                        alias.verified = false;
                      })),
              CheckboxListTile(
                  value: alias.verified,
                  contentPadding: EdgeInsets.zero,
                  title: const Text('I checked that this is the same contact'),
                  onChanged: saving
                      ? null
                      : (v) => change(() => alias.verified = v == true)),
            ])),
            IconButton(
                tooltip: 'Remove identifier',
                icon: const Icon(Icons.close),
                onPressed: saving
                    ? null
                    : () => change(() => contact.aliases.remove(alias))),
          ])));

  @override
  Widget build(BuildContext context) {
    return PopScope(
        canPop: !changed,
        onPopInvokedWithResult: (didPop, _) async {
          if (didPop || saving) return;
          if (await confirm(context,
                  title: 'Discard your changes?', action: 'Discard') &&
              context.mounted) Navigator.pop(context);
        },
        child: Scaffold(
            appBar: AppBar(
                title:
                    Text(contact.id == null ? 'Add contact' : 'Edit contact')),
            body: Center(
                child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 640),
                    child: SingleChildScrollView(
                        padding: const EdgeInsets.all(20),
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              TextFormField(
                                  initialValue: contact.name,
                                  enabled: !saving,
                                  maxLength: 250,
                                  decoration: const InputDecoration(
                                      labelText: 'Contact name',
                                      counterText: ''),
                                  onChanged: (v) =>
                                      change(() => contact.name = v)),
                              category('Category when you pay them', false,
                                  (v) => contact.expenseCategoryId = v),
                              category('Category when they pay you', true,
                                  (v) => contact.incomeCategoryId = v),
                              const SizedBox(height: 20),
                              const Text(
                                  'A message names this contact only through an '
                                  'identifier that you have checked.'),
                              for (final alias in contact.aliases)
                                identifier(alias),
                              Align(
                                  alignment: Alignment.centerLeft,
                                  child: TextButton.icon(
                                      onPressed: saving ||
                                              contact.aliases.length >= 50
                                          ? null
                                          : () => change(() => contact.aliases
                                              .add(ContactAlias())),
                                      icon: const Icon(Icons.add),
                                      label: const Text('Add identifier'))),
                              if (error != null)
                                Text(error!,
                                    style: TextStyle(
                                        color: Theme.of(context)
                                            .colorScheme
                                            .error)),
                              const SizedBox(height: 12),
                              FilledButton(
                                  onPressed: saving ? null : save,
                                  child: Text(
                                      saving ? 'Saving…' : 'Save contact')),
                            ]))))));
  }
}

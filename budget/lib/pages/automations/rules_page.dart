import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'common.dart';
import 'contact_editor.dart';
import 'rule_draft.dart';
import 'rule_editor.dart';
import 'rule_tester.dart';

class RulesPage extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final List<ServerWallet> wallets;
  final List<ServerCategory> categories;
  final Future<void> Function() onExpired;
  const RulesPage(
      {super.key,
      required this.api,
      required this.identity,
      required this.wallets,
      required this.categories,
      required this.onExpired});
  @override
  State<RulesPage> createState() => _RulesPageState();
}

class _RulesPageState extends State<RulesPage> {
  List<SmsRule>? rules;
  List<Json> contactRows = [];
  late final sample = SampleMessage()
    ..walletId = widget.wallets.firstOrNull?.id;
  bool busy = false;
  String? error;

  RuleNames get names => RuleNames(widget.wallets, widget.categories,
      [for (final row in contactRows) SmsContact.fromJson(row)]);

  @override
  void initState() {
    super.initState();
    run(() async {});
  }

  Future<dynamic> send(String method, String path, [Json? body]) => widget.api
      .send(method, '/api/v1/$path', owner: widget.identity.id, body: body);

  // Run one change, then show what the server now holds.
  Future<void> run(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    String? failure;
    try {
      try {
        await action();
      } on ApiFailure catch (e) {
        if (e.sessionEnded) rethrow;
        failure = e.code == 'in_use'
            ? 'Not deleted: a rule still uses this contact.'
            : e.message;
      }
      final rows =
          await Future.wait([send('GET', 'rules'), send('GET', 'contacts')]);
      if (mounted)
        setState(() {
          rules = [for (final Json row in rows[0]) SmsRule.fromJson(row)];
          contactRows = List<Json>.from(rows[1]);
        });
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      failure = e is ApiFailure ? e.message : 'Could not read the rules.';
    } finally {
      if (mounted)
        setState(() {
          busy = false;
          error = failure;
        });
    }
  }

  Future<void> open(Widget editor) async {
    await Navigator.of(context)
        .push<void>(MaterialPageRoute(builder: (_) => editor));
    // Also refresh after leaving early: an unconfirmed save may have worked.
    if (mounted) await run(() async {});
  }

  Future<void> editRule([SmsRule? rule]) => open(RuleEditor(
      api: widget.api,
      identity: widget.identity,
      names: names,
      rules: rules!,
      rule: rule?.copy() ?? SmsRule.last(rules!),
      sample: sample,
      onExpired: widget.onExpired));

  Future<void> editContact([Json? row]) => open(ContactEditor(
      api: widget.api,
      identity: widget.identity,
      categories: widget.categories,
      contact: row == null ? SmsContact() : SmsContact.fromJson(row),
      onExpired: widget.onExpired));

  Future<void> remove(String path, String name, int version) async {
    final confirmed = await confirm(context,
        title: 'Delete $name?',
        content: 'Saved transactions keep their category.',
        action: 'Delete');
    if (confirmed && mounted)
      await run(() => send('DELETE', path, {'expected_version': version}));
  }

  Future<void> move(int from, int to) {
    final order = [...rules!];
    final rule = order.removeAt(from);
    // [to] counts the rule in its old place.
    order.insert(to > from ? to - 1 : to, rule);
    setState(() => rules = order);
    return run(() => send('POST', 'rules/order', {
          'rule_ids': [for (final rule in order) rule.id]
        }));
  }

  Widget menu(String name, VoidCallback onEdit, VoidCallback onDelete,
          {VoidCallback? onUp, VoidCallback? onDown}) =>
      PopupMenuButton<VoidCallback>(
          tooltip: 'Options for $name',
          enabled: !busy,
          onSelected: (action) => action(),
          itemBuilder: (_) => [
                PopupMenuItem(value: onEdit, child: const Text('Edit')),
                // Dragging needs a pointer, so the keyboard gets these.
                if (onUp != null)
                  PopupMenuItem(value: onUp, child: const Text('Move up')),
                if (onDown != null)
                  PopupMenuItem(value: onDown, child: const Text('Move down')),
                PopupMenuItem(value: onDelete, child: const Text('Delete')),
              ]);

  Widget ruleCard(int index, SmsRule rule, RuleNames names) {
    final warnings = names.warnings(rule, rules!);
    return Card(
        key: ValueKey(rule.id),
        child: Padding(
            padding: const EdgeInsets.all(8),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              ReorderableDragStartListener(
                  index: index,
                  enabled: !busy,
                  child: const Padding(
                      padding: EdgeInsets.all(8),
                      child: Icon(Icons.drag_handle,
                          semanticLabel: 'Drag to change the order'))),
              Expanded(
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                    Text('${index + 1}. ${rule.name} → '
                        '${names.category(rule.categoryId)}'),
                    Text(
                        [
                          rule.income ? 'Money in' : 'Money out',
                          ...rule.conditions.map(names.condition)
                        ].join('\n'),
                        style: Theme.of(context).textTheme.bodySmall),
                    if (!rule.enabled) const Text('Turned off'),
                    for (final warning in warnings)
                      Text(warning,
                          style: TextStyle(
                              color: Theme.of(context).colorScheme.tertiary)),
                  ])),
              Column(children: [
                Tooltip(
                    message: 'Use ${rule.name}',
                    child: Switch(
                        value: rule.enabled,
                        onChanged: busy
                            ? null
                            : (on) => run(() => send(
                                'PATCH',
                                'rules/${rule.id}',
                                (rule.copy()..enabled = on).toJson())))),
                menu(rule.name, () => editRule(rule),
                    () => remove('rules/${rule.id}', rule.name, rule.version),
                    onUp: index == 0 ? null : () => move(index, index - 1),
                    onDown: index == rules!.length - 1
                        ? null
                        : () => move(index, index + 2)),
              ]),
            ])));
  }

  Widget contactCard(Json row, RuleNames names) {
    final contact = SmsContact.fromJson(row);
    final checked = contact.aliases.where((a) => a.verified).length;
    final out = contact.expenseCategoryId, into = contact.incomeCategoryId;
    return Card(
        child: ListTile(
            title: Text(contact.name),
            subtitle: Text([
              if (out != null) 'Money out → ${names.category(out)}',
              if (into != null) 'Money in → ${names.category(into)}',
              if (out == null && into == null) 'Rules decide the category',
              if (checked == 0)
                'Not recognized yet: check an identifier first'
              else
                contact.aliases
                    .where((a) => a.verified)
                    .map((a) => '${a.value} (${a.provider})')
                    .join(', '),
            ].join('\n')),
            trailing: menu(
                contact.name,
                () => editContact(row),
                () => remove('contacts/${Uri.encodeComponent(contact.id!)}',
                    contact.name, contact.version))));
  }

  @override
  Widget build(BuildContext context) {
    final rows = rules, names = this.names;
    final titles = Theme.of(context).textTheme.titleMedium;
    Widget add(String label, VoidCallback action) => TextButton.icon(
        onPressed: busy ? null : action,
        icon: const Icon(Icons.add),
        label: Text(label));
    return Scaffold(
        appBar: AppBar(title: const Text('Category rules'), actions: [
          IconButton(
              tooltip: 'Refresh rules',
              icon: const Icon(Icons.refresh),
              onPressed: busy ? null : () => run(() async {})),
        ]),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 780),
                child: SingleChildScrollView(
                    padding: const EdgeInsets.all(20),
                    child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const Text(
                              'A contact with its own category comes first. '
                              'Otherwise the first rule that fits is used.'),
                          const SizedBox(height: 12),
                          if (busy) const LinearProgressIndicator(),
                          if (error != null) ErrorNote(error!),
                          if (rows != null) ...[
                            Text('Contacts', style: titles),
                            if (contactRows.isEmpty)
                              const Text('No contacts yet.'),
                            for (final row in contactRows)
                              contactCard(row, names),
                            Align(
                                alignment: Alignment.centerLeft,
                                child: add('Contact', editContact)),
                            const SizedBox(height: 12),
                            Text('Rules', style: titles),
                            if (rows.isEmpty) const Text('No rules yet.'),
                            ReorderableListView(
                                shrinkWrap: true,
                                physics: const NeverScrollableScrollPhysics(),
                                buildDefaultDragHandles: false,
                                onReorder: move,
                                children: [
                                  for (final (index, rule) in rows.indexed)
                                    ruleCard(index, rule, names)
                                ]),
                            Align(
                                alignment: Alignment.centerLeft,
                                child: add('Rule', editRule)),
                            const SizedBox(height: 12),
                            RuleTester(
                                api: widget.api,
                                identity: widget.identity,
                                names: names,
                                sample: sample,
                                rules: rows,
                                onExpired: widget.onExpired),
                          ],
                        ])))));
  }
}

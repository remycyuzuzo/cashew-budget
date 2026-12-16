import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'common.dart';
import 'rule_draft.dart';
import 'rule_tester.dart';

const _conditionTypes = {
  'amount': 'Amount',
  'local_time': 'Time of day',
  'weekday': 'Day of the week',
  'contact': 'Contact',
  'wallet': 'Wallet',
  'provider': 'Provider',
  'currency': 'Currency',
};

class RuleEditor extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final RuleNames names;
  final List<SmsRule> rules;

  /// A copy that this screen may change.
  final SmsRule rule;
  final SampleMessage sample;
  final Future<void> Function() onExpired;
  const RuleEditor(
      {super.key,
      required this.api,
      required this.identity,
      required this.names,
      required this.rules,
      required this.rule,
      required this.sample,
      required this.onExpired});
  @override
  State<RuleEditor> createState() => _RuleEditorState();
}

class _RuleEditorState extends State<RuleEditor> {
  late final SmsRule rule = widget.rule;
  bool changed = false, saving = false;
  String? error;

  RuleNames get names => widget.names;
  // The saved rules with this draft in its place.
  List<SmsRule> get competing => [
        for (final other in widget.rules)
          if (other.id == rule.id) rule else other,
        if (rule.id == null) rule,
      ];
  Map<String, String> get categories => {
        for (final c in names.categories)
          if (c.income == rule.income) c.id: c.name
      };

  void change(VoidCallback action) => setState(() {
        action();
        changed = true;
        error = null;
      });

  Json newCondition(String type) => {
        'type': type,
        ...switch (type) {
          'amount' => {
              'currency': names.wallets.firstOrNull?.currency ?? 'RWF',
              'minimum': null,
              'maximum': null
            },
          'local_time' => {
              'start': '',
              'end': '',
              'timezone': widget.identity.timezone
            },
          'weekday' => {'days': <String>[]},
          'contact' => {'contact_id': names.contacts.firstOrNull?.id},
          'wallet' => {'wallet_id': names.wallets.firstOrNull?.id},
          'provider' => {'provider': ''},
          _ => {'currency': names.wallets.firstOrNull?.currency ?? 'RWF'},
        }
      };

  Future<void> save() async {
    if (saving) return;
    final problem = rule.problem;
    if (problem != null) {
      setState(() => error = problem);
      return;
    }
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await widget.api.send(rule.id == null ? 'POST' : 'PATCH',
          '/api/v1/rules${rule.id == null ? '' : '/${rule.id}'}',
          owner: widget.identity.id, body: rule.toJson());
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(() => error = saveFailure(e));
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Widget text(String label, String value, ValueChanged<String> onChanged,
          {String? hint, int? maxLength}) =>
      TextFormField(
          initialValue: value,
          enabled: !saving,
          maxLength: maxLength,
          decoration: InputDecoration(
              labelText: label, hintText: hint, counterText: ''),
          onChanged: (v) => change(() => onChanged(v)));

  Widget pick(Json c, String label, String key, Map<String, String> options) =>
      ChoiceField<String>(
          label: label,
          value: c[key],
          options: options,
          onChanged: saving ? null : (v) => change(() => c[key] = v));

  Widget pair(Widget first, Widget second) => Row(children: [
        Expanded(child: first),
        const SizedBox(width: 12),
        Expanded(child: second),
      ]);

  Widget input(Json c) {
    final money = {for (final code in currencies) code: code};
    String? amount(String v) => v.trim().isEmpty ? null : v.trim();
    switch (c['type']) {
      case 'amount':
        return Column(children: [
          pick(c, 'Amount currency', 'currency', money),
          pair(
              text('Lowest', c['minimum'] ?? '',
                  (v) => c['minimum'] = amount(v)),
              text('Highest', c['maximum'] ?? '',
                  (v) => c['maximum'] = amount(v))),
          const Text('Compared with the payment before its fee.'),
        ]);
      case 'local_time':
        return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          pair(
              text('From', c['start'], (v) => c['start'] = v.trim(),
                  hint: '11:30'),
              text('Until', c['end'], (v) => c['end'] = v.trim(),
                  hint: '14:00')),
          Text('${c['timezone']} time. The end time is not included.'),
        ]);
      case 'weekday':
        final days = c['days'] as List;
        return Wrap(spacing: 8, children: [
          for (final day in weekdays.entries)
            FilterChip(
                label: Text(day.value),
                selected: days.contains(day.key),
                onSelected: saving
                    ? null
                    : (on) => change(() => c['days'] = [
                          for (final key in weekdays.keys)
                            if (key == day.key ? on : days.contains(key)) key
                        ])),
        ]);
      case 'contact':
        return pick(c, 'Contact', 'contact_id',
            {for (final contact in names.contacts) contact.id!: contact.name});
      case 'wallet':
        return pick(c, 'Wallet', 'wallet_id',
            {for (final w in names.wallets) w.id: '${w.name} (${w.currency})'});
      case 'provider':
        return text('Provider', c['provider'], (v) => c['provider'] = v.trim(),
            maxLength: 80);
      case 'currency':
        return pick(c, 'Currency', 'currency', money);
    }
    return Text(names.condition(c));
  }

  @override
  Widget build(BuildContext context) {
    final titles = Theme.of(context).textTheme.titleMedium;
    final unused = {
      for (final e in _conditionTypes.entries)
        if (!rule.conditions.any((c) => c['type'] == e.key) &&
            (e.key != 'contact' || names.contacts.isNotEmpty))
          e.key: e.value
    };
    final problem = rule.problem;
    return PopScope(
        canPop: !changed,
        onPopInvokedWithResult: (didPop, _) async {
          if (didPop || saving) return;
          if (await confirm(context,
                  title: 'Discard your changes?', action: 'Discard') &&
              context.mounted) Navigator.pop(context);
        },
        child: Scaffold(
            appBar:
                AppBar(title: Text(rule.id == null ? 'Add rule' : 'Edit rule')),
            body: Center(
                child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 640),
                    child: SingleChildScrollView(
                        padding: const EdgeInsets.all(20),
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              text('Rule name', rule.name, (v) => rule.name = v,
                                  maxLength: 120),
                              ChoiceField<bool>(
                                  label: 'Applies to',
                                  value: rule.income,
                                  options: const {
                                    false: 'Money out',
                                    true: 'Money in'
                                  },
                                  onChanged: saving
                                      ? null
                                      : (v) => change(() {
                                            rule.income = v;
                                            if (!categories
                                                .containsKey(rule.categoryId))
                                              rule.categoryId = null;
                                          })),
                              ChoiceField<String>(
                                  label: 'Category to use',
                                  value: rule.categoryId,
                                  options: categories,
                                  onChanged: saving
                                      ? null
                                      : (v) =>
                                          change(() => rule.categoryId = v)),
                              SwitchListTile(
                                  contentPadding: EdgeInsets.zero,
                                  title: const Text('Use this rule'),
                                  value: rule.enabled,
                                  onChanged: saving
                                      ? null
                                      : (v) => change(() => rule.enabled = v)),
                              const SizedBox(height: 12),
                              Text('All of these must fit', style: titles),
                              for (final condition in rule.conditions)
                                Card(
                                    key: ObjectKey(condition),
                                    child: Padding(
                                        padding: const EdgeInsets.fromLTRB(
                                            12, 4, 4, 12),
                                        child: Row(
                                            crossAxisAlignment:
                                                CrossAxisAlignment.start,
                                            children: [
                                              Expanded(child: input(condition)),
                                              IconButton(
                                                  tooltip: 'Remove condition',
                                                  icon: const Icon(Icons.close),
                                                  onPressed: saving
                                                      ? null
                                                      : () => change(() => rule
                                                          .conditions
                                                          .remove(condition))),
                                            ]))),
                              if (unused.isNotEmpty)
                                Align(
                                    alignment: Alignment.centerLeft,
                                    child: PopupMenuButton<String>(
                                        enabled: !saving,
                                        onSelected: (type) => change(() => rule
                                            .conditions
                                            .add(newCondition(type))),
                                        itemBuilder: (_) => [
                                              for (final e in unused.entries)
                                                PopupMenuItem(
                                                    value: e.key,
                                                    child: Text(e.value))
                                            ],
                                        child: const Padding(
                                            padding: EdgeInsets.all(12),
                                            child: Text('Add condition')))),
                              // An incomplete rule cannot be compared yet.
                              if (problem == null)
                                for (final warning
                                    in names.warnings(rule, competing))
                                  Text(warning),
                              const SizedBox(height: 12),
                              if (problem == null)
                                RuleTester(
                                    api: widget.api,
                                    identity: widget.identity,
                                    names: names,
                                    sample: widget.sample,
                                    rules: competing,
                                    onExpired: widget.onExpired)
                              else
                                const Text(
                                    'Complete the rule to test it with a message.'),
                              const SizedBox(height: 12),
                              if (error != null)
                                Text(error!,
                                    style: TextStyle(
                                        color: Theme.of(context)
                                            .colorScheme
                                            .error)),
                              FilledButton(
                                  onPressed: saving ? null : save,
                                  child:
                                      Text(saving ? 'Saving…' : 'Save rule')),
                            ]))))));
  }
}

import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import '../automations/common.dart';
import 'ledger_write.dart';
import 'plan_editor.dart';

typedef _Row = ({ServerRecord record, String title, String detail});

/// Schedules, budgets, goals and the other records behind a budget. The page
/// says what the web app cannot do with them yet.
class PlansPage extends StatefulWidget {
  final HostedRepository repository;
  final BudgetSnapshot initial;
  final Future<void> Function() onExpired;
  const PlansPage(
      {super.key,
      required this.repository,
      required this.initial,
      required this.onExpired});
  @override
  State<PlansPage> createState() => _PlansPageState();
}

class _PlansPageState extends State<PlansPage> with LedgerWrite {
  late BudgetSnapshot data = widget.initial;

  @override
  HostedRepository get repository => widget.repository;
  @override
  Future<void> Function() get onExpired => widget.onExpired;

  Future<void> edit(RecordKind kind, [ServerRecord? record]) async {
    final saved = await Navigator.of(context).push<bool>(MaterialPageRoute(
        builder: (_) => PlanEditor(
            kind: kind,
            existing: record,
            data: data,
            repository: repository,
            onExpired: onExpired)));
    // Also after leaving an unconfirmed change.
    if (saved != false && mounted) await reload();
  }

  // The list shows what the server has, also after an unconfirmed change.
  Future<void> change(String method, String path, ServerRecord record,
      [Json? values]) async {
    await write(method, '$path/${Uri.encodeComponent(record.id)}',
        version: record.version, record: values);
    if (mounted) await reload();
  }

  Future<void> reload() async {
    try {
      final latest = await repository.afterWrite();
      if (!mounted) return;
      setState(() {
        data = latest;
        if (uncertain) error = 'Check the list below before trying again.';
      });
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return onExpired();
      setState(() => error ??= 'Could not read the latest list.');
    }
  }

  Future<void> remove(String path, _Row row, String? effect) async {
    if (await confirm(context,
            title: 'Delete “${row.title}”?',
            action: 'Delete',
            content: effect) &&
        mounted) await change('DELETE', path, row.record);
  }

  String money(Money m) => Money.display(m.minor, m.currency);
  String every(int length, String unit) =>
      length == 1 ? 'every $unit' : 'every $length ${unit}s';

  /// Without a kind the records can only be deleted. `missing` says what has
  /// to exist before one can be added.
  Widget section(String name, String path, List<_Row> rows,
          {RecordKind? kind, String? effect, String? missing}) =>
      rows.isEmpty && kind == null
          ? const SizedBox.shrink()
          : ExpansionTile(
              title: Text('$name (${rows.length})'),
              initiallyExpanded: rows.length <= 10,
              children: [
                  if (kind != null)
                    Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                            onPressed: saving || missing != null
                                ? null
                                : () => edit(kind),
                            icon: const Icon(Icons.add),
                            label: Text(
                                missing ?? 'Add to ${name.toLowerCase()}'))),
                  for (final row in rows)
                    ListTile(
                        title: Text(row.title),
                        subtitle: Text(row.detail),
                        onTap: kind == null || saving
                            ? null
                            : () => edit(kind, row.record),
                        trailing:
                            Row(mainAxisSize: MainAxisSize.min, children: [
                          if (row.record case final ServerRecurrence schedule)
                            Tooltip(
                                message: 'Use schedule ${row.title}',
                                child: Switch(
                                    value: schedule.active,
                                    onChanged: saving
                                        ? null
                                        : (on) => change('PATCH', path,
                                            schedule, {'active': on}))),
                          IconButton(
                              tooltip: 'Delete ${row.title}',
                              icon: const Icon(Icons.delete_outline),
                              onPressed: saving
                                  ? null
                                  : () => remove(path, row, effect)),
                        ]))
                ]);

  @override
  Widget build(BuildContext context) {
    final categories = {for (final c in data.categories) c.id: c.name};
    final budgets = {for (final b in data.budgets) b.id: b};
    final noWallet = data.wallets.isEmpty ? 'Add a wallet first' : null;
    final noCategory = data.categories.every((c) => c.isReserved)
        ? 'Add a category first'
        : null;
    // Cashew keeps some limits as a share of their budget.
    String limit(ServerCategoryLimit l) =>
        budgets[l.budgetId]?.absoluteLimit == false
            ? '${l.amount.decimal}%'
            : money(l.amount);
    String day(DateTime time) =>
        MaterialLocalizations.of(context).formatCompactDate(time.toLocal());
    final sections = [
      section(
          'Scheduled payments',
          'recurrences',
          [
            for (final r in data.recurrences)
              (
                record: r,
                title: r.title.isEmpty
                    ? categories[r.categoryId] ?? 'Scheduled payment'
                    : r.title,
                detail: [
                  money(r.amount),
                  every(r.periodLength, r.periodUnit),
                  r.active ? 'next ${day(r.nextAt)}' : 'stopped',
                ].join(' · ')
              )
          ],
          kind: RecordKind.recurrence,
          missing: noWallet ?? noCategory,
          effect: 'Its upcoming unpaid entries are deleted too. Past entries '
              'stay.'),
      section(
          'Budgets',
          'budgets',
          [
            for (final b in data.budgets)
              (
                record: b,
                title: b.name,
                detail: [
                  money(b.amount),
                  if (b.periodUnit case final unit?)
                    every(b.periodLength ?? 1, unit)
                  else
                    '${day(b.startAt)} to ${day(b.endAt)}',
                  if (b.archived) 'archived',
                ].join(' · ')
              )
          ],
          kind: RecordKind.budget,
          missing: noWallet,
          effect: 'Its category limits are deleted too.'),
      section(
          'Category limits',
          'category-limits',
          [
            for (final l in data.categoryLimits)
              (
                record: l,
                title: categories[l.categoryId] ?? 'Category',
                detail: '${limit(l)} · ${budgets[l.budgetId]?.name ?? 'Budget'}'
              )
          ],
          kind: RecordKind.categoryLimit,
          missing: data.budgets.isEmpty ? 'Add a budget first' : noCategory),
      section(
          'Goals and loans',
          'objectives',
          [
            for (final o in data.objectives)
              (
                record: o,
                title: o.name,
                detail: [
                  o.type == 'loan' ? 'Loan' : 'Goal',
                  money(o.target),
                  if (o.archived) 'archived',
                ].join(' · ')
              )
          ],
          kind: RecordKind.objective,
          missing: noWallet),
      section(
          'Saved titles',
          'associated-titles',
          [
            for (final t in data.associatedTitles)
              (
                record: t,
                title: t.title,
                detail: categories[t.categoryId] ?? 'Category'
              )
          ],
          kind: RecordKind.associatedTitle,
          missing: noCategory),
      section('Old email scanners (never run)', 'scanner-drafts', [
        for (final s in data.scannerDrafts)
          (
            record: s,
            title: s.name,
            detail: categories[s.categoryId] ?? 'Category'
          )
      ]),
    ];
    return Scaffold(
        appBar: AppBar(title: const Text('Budgets, goals and schedules')),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 700),
                child: ListView(padding: const EdgeInsets.all(16), children: [
                  const Text('The web app does not show progress towards '
                      'budgets and goals yet, or fill in saved titles.'),
                  const SizedBox(height: 12),
                  if (saving) const LinearProgressIndicator(),
                  if (error != null) ErrorNote(error!),
                  ...sections,
                ]))));
  }
}

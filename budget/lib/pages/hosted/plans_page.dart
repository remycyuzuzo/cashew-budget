import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import '../automations/common.dart';
import 'ledger_write.dart';

typedef _Row = ({ServerRecord record, String title, String detail});

/// Schedules, budgets and goals that came from a backup. They can be stopped
/// or deleted here. The page says what the web app cannot do with them yet.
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

  // The list shows what the server has, also after an unconfirmed change.
  Future<void> change(String method, String path, ServerRecord record,
      [Json? values]) async {
    await write(method, '$path/${Uri.encodeComponent(record.id)}',
        version: record.version, record: values);
    if (!mounted) return;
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

  Widget section(String name, String path, List<_Row> rows, {String? effect}) =>
      rows.isEmpty
          ? const SizedBox.shrink()
          : ExpansionTile(
              title: Text('$name (${rows.length})'),
              initiallyExpanded: rows.length <= 10,
              children: [
                  for (final row in rows)
                    ListTile(
                        title: Text(row.title),
                        subtitle: Text(row.detail),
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
    final budgets = {for (final b in data.budgets) b.id: b.name};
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
          effect: 'Its category limits are deleted too.'),
      section('Category limits', 'category-limits', [
        for (final l in data.categoryLimits)
          (
            record: l,
            title: categories[l.categoryId] ?? 'Category',
            detail: '${money(l.amount)} · ${budgets[l.budgetId] ?? 'Budget'}'
          )
      ]),
      section('Goals and loans', 'objectives', [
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
      ]),
      section('Saved titles', 'associated-titles', [
        for (final t in data.associatedTitles)
          (
            record: t,
            title: t.title,
            detail: categories[t.categoryId] ?? 'Category'
          )
      ]),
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
                  const Text('You can stop a scheduled payment or delete any '
                      'of these. The web app cannot add or change them yet, '
                      'or show progress towards budgets and goals.'),
                  const SizedBox(height: 12),
                  if (saving) const LinearProgressIndicator(),
                  if (error != null) ErrorNote(error!),
                  if (sections.every((s) => s is SizedBox))
                    const Text('None. Importing a backup can add them.'),
                  ...sections,
                ]))));
  }
}

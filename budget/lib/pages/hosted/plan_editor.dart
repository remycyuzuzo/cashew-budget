import 'dart:convert';
import 'package:flutter/material.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import '../automations/common.dart';
import 'category_names.dart';
import 'ledger_write.dart';

const planPaths = {
  RecordKind.recurrence: 'recurrences',
  RecordKind.budget: 'budgets',
  RecordKind.categoryLimit: 'category-limits',
  RecordKind.objective: 'objectives',
  RecordKind.associatedTitle: 'associated-titles',
};
const _names = {
  RecordKind.recurrence: 'scheduled payment',
  RecordKind.budget: 'budget',
  RecordKind.categoryLimit: 'category limit',
  RecordKind.objective: 'goal or loan',
  RecordKind.associatedTitle: 'saved title',
};
const _units = {
  'day': 'Days',
  'week': 'Weeks',
  'month': 'Months',
  'year': 'Years',
};

/// Adds or edits a budget, limit, goal, loan, saved title or schedule. The
/// data needs what the kind refers to, such as a budget for a limit.
class PlanEditor extends StatefulWidget {
  final RecordKind kind;
  final ServerRecord? existing;
  final BudgetSnapshot data;
  final HostedRepository repository;
  final Future<void> Function() onExpired;
  const PlanEditor(
      {super.key,
      required this.kind,
      this.existing,
      required this.data,
      required this.repository,
      required this.onExpired});
  @override
  State<PlanEditor> createState() => _PlanEditorState();
}

class _PlanEditorState extends State<PlanEditor> with LedgerWrite {
  final form = GlobalKey<FormState>();
  final name = TextEditingController(),
      note = TextEditingController(),
      amount = TextEditingController(),
      length = TextEditingController(text: '1');
  String? wallet, category, budget, unit = 'month';
  String type = 'goal';
  bool income = false, archived = false, exact = false, subscription = false;
  Set<String> walletIds = {}, categoryIds = {};
  late DateTime start;
  DateTime? end;

  @override
  HostedRepository get repository => widget.repository;
  @override
  Future<void> Function() get onExpired => widget.onExpired;

  RecordKind get kind => widget.kind;
  bool get editing => widget.existing != null;
  bool get isSchedule => kind == RecordKind.recurrence;
  BudgetSnapshot get data => widget.data;

  ServerBudget? get chosenBudget =>
      data.budgets.where((b) => b.id == budget).firstOrNull;

  /// Limits take their wallet, currency and direction from the budget.
  String? get currency => kind == RecordKind.categoryLimit
      ? chosenBudget?.amount.currency
      : data.wallets.where((w) => w.id == wallet).firstOrNull?.currency;

  /// Cashew can store limits as a share of the budget.
  bool get isPercent =>
      kind == RecordKind.categoryLimit && chosenBudget?.absoluteLimit == false;

  @override
  void initState() {
    super.initState();
    final today = DateTime.now();
    start = DateTime(today.year, today.month, isSchedule ? today.day : 1,
        isSchedule ? 12 : 0);
    wallet = data.wallets.firstOrNull?.id;
    budget = data.budgets.firstOrNull?.id;
    income = kind == RecordKind.objective;
    switch (widget.existing) {
      case final ServerRecurrence r:
        name.text = r.title;
        note.text = r.toJson()['note'] as String? ?? '';
        wallet = r.walletId;
        category = r.subcategoryId ?? r.categoryId;
        income = r.income;
        subscription = r.type == 'subscription';
        amount.text = r.amount.decimal.replaceFirst('-', '');
        unit = r.periodUnit;
        length.text = '${r.periodLength}';
        start = r.startsAt.toLocal();
        end = r.endsAt?.toLocal();
      case final ServerBudget b:
        name.text = b.name;
        wallet = b.walletId;
        income = b.income;
        archived = b.archived;
        amount.text = b.amount.decimal;
        unit = b.periodUnit;
        length.text = '${b.periodLength ?? 1}';
        start = b.startAt.toLocal();
        end = b.endAt.toLocal();
        walletIds = {...b.walletIds};
        categoryIds = {...b.categoryIds};
      case final ServerCategoryLimit l:
        budget = l.budgetId;
        category = l.categoryId;
        amount.text = l.amount.decimal;
      case final ServerObjective o:
        name.text = o.name;
        type = o.type;
        wallet = o.walletId;
        income = o.income;
        archived = o.archived;
        amount.text = o.target.decimal;
        end = o.endAt?.toLocal();
      case final ServerAssociatedTitle t:
        name.text = t.title;
        category = t.categoryId;
        exact = t.exactMatch;
    }
  }

  @override
  void dispose() {
    name.dispose();
    note.dispose();
    amount.dispose();
    length.dispose();
    super.dispose();
  }

  /// The categories this record may use. An existing choice always stays.
  Iterable<ServerCategory> get categories => data.categories.where((c) {
        if (c.id == category) return true;
        if (c.isReserved) return false;
        return switch (kind) {
          RecordKind.associatedTitle => true,
          RecordKind.categoryLimit => c.income == chosenBudget?.income &&
              !data.categoryLimits
                  .any((l) => l.budgetId == budget && l.categoryId == c.id),
          _ => c.income == income,
        };
      });

  String at(DateTime time) => time.toUtc().toIso8601String();

  Json record() {
    final text = name.text.trim(), money = amount.text.trim();
    switch (kind) {
      case RecordKind.recurrence:
        final (main, sub) = categoryParts(data.categories, category!);
        return {
          'title': text,
          'note': note.text,
          'wallet_id': wallet,
          'category_id': main,
          'subcategory_id': sub,
          'amount': (income ? '' : '-') + money,
          'currency': currency,
          'income': income,
          'kind': subscription ? 'subscription' : 'repetitive',
          'period_unit': unit,
          'period_length': int.parse(length.text),
          'starts_at': at(start),
          'ends_at': end == null ? null : at(end!),
        };
      case RecordKind.budget:
        final count = int.parse(length.text);
        // A repeating budget ends the day before its next period starts.
        final last = unit == null
            ? end!
            : DateTime(
                start.year + (unit == 'year' ? count : 0),
                start.month + (unit == 'month' ? count : 0),
                start.day -
                    1 +
                    switch (unit) {
                      'day' => count,
                      'week' => 7 * count,
                      _ => 0
                    },
                start.hour,
                start.minute);
        return {
          'name': text,
          'amount': money,
          'currency': currency,
          'wallet_id': wallet,
          'income': income,
          'start_at': at(start),
          'end_at': at(last),
          'period_unit': unit,
          'period_length': unit == null ? null : count,
          'wallet_ids': walletIds.toList()..sort(),
          'category_ids': categoryIds.toList()..sort(),
          if (widget.existing case final ServerBudget b)
            'excluded_category_ids': [
              for (final id in b.excludedCategoryIds)
                if (!categoryIds.contains(id)) id
            ],
          'archived': archived,
          if (!editing) 'absolute_limit': true,
        };
      case RecordKind.categoryLimit:
        return {
          'budget_id': budget,
          'category_id': category,
          'wallet_id': chosenBudget!.walletId,
          'amount': money,
        };
      case RecordKind.objective:
        return {
          'type': type,
          'name': text,
          'target_amount': money.isEmpty ? '0' : money,
          'currency': currency,
          'wallet_id': wallet,
          'income': income,
          'end_at': end == null ? null : at(end!),
          'archived': archived,
        };
      default:
        return {'title': text, 'category_id': category, 'exact_match': exact};
    }
  }

  Future<void> save() async {
    if (!uncertain && !form.currentState!.validate()) return;
    final path = planPaths[kind]!, existing = widget.existing;
    final values = record();
    if (existing != null) {
      // Send only what changed. A repeating budget keeps its stored end date
      // unless its dates changed.
      final old = existing.toJson();
      values.removeWhere((key, value) => key.endsWith('_at') && value != null
          ? old[key] != null &&
              DateTime.parse(value).isAtSameMomentAs(DateTime.parse(old[key]))
          : jsonEncode(old[key]) == jsonEncode(value));
      if (unit != null &&
          !['start_at', 'period_unit', 'period_length'].any(values.containsKey))
        values.remove('end_at');
      // A limit stays with the wallet it was made for.
      if (kind == RecordKind.categoryLimit) values.remove('wallet_id');
      if (values.isEmpty) return Navigator.pop(context, false);
    }
    final done = existing == null
        ? await write('POST', path, record: values)
        : await write('PATCH', '$path/${Uri.encodeComponent(existing.id)}',
            version: existing.version, record: values);
    if (done && mounted) Navigator.pop(context, true);
  }

  // ---- Fields

  bool get canEdit => !saving && !uncertain;

  Widget text(String label, TextEditingController controller,
          {int max = 250, String? missing}) =>
      TextFormField(
          controller: controller,
          enabled: canEdit,
          maxLength: max,
          decoration: InputDecoration(labelText: label),
          validator: (v) =>
              missing != null && (v ?? '').trim().isEmpty ? missing : null);

  Widget money(String label, {bool optional = false}) => TextFormField(
      controller: amount,
      enabled: canEdit,
      keyboardType: const TextInputType.numberWithOptions(decimal: true),
      decoration: InputDecoration(
          labelText: label,
          suffixText: isPercent ? '%' : currency,
          helperText: optional ? 'Leave empty for no fixed total' : null),
      validator: (v) {
        final value = (v ?? '').trim(), code = currency;
        if (optional && value.isEmpty) return null;
        if (code == null) return 'Choose a wallet';
        try {
          final minor = Money(value, code).minor;
          final zero = optional || kind == RecordKind.categoryLimit;
          if (minor > BigInt.zero || (zero && minor == BigInt.zero))
            return null;
        } on FormatException {/* Show the hint. */}
        return isPercent
            ? 'Enter a percentage'
            : 'Enter a positive amount in $code';
      });

  /// The currency is fixed once saved, so only wallets that share it fit.
  Widget walletField(String label) {
    final fixed = editing ? currency : null;
    return ChoiceField<String>(
        label: label,
        value: wallet,
        options: {
          for (final w in data.wallets)
            if (fixed == null || w.currency == fixed)
              w.id: '${w.name} (${w.currency})'
        },
        onChanged: canEdit
            ? (v) => setState(() {
                  wallet = v;
                  walletIds.removeWhere((id) => !sameCurrency(id));
                })
            : null);
  }

  bool sameCurrency(String id) =>
      data.wallets.any((w) => w.id == id && w.currency == currency);

  Widget categoryField() => ChoiceField<String>(
      label: 'Category',
      value: category,
      options: {
        for (final c in categories) c.id: categoryPath(data.categories, c)
      },
      onChanged: canEdit && !(editing && kind == RecordKind.categoryLimit)
          ? (v) => setState(() => category = v)
          : null);

  Widget toggle(String title, bool value, ValueChanged<bool> onChanged,
          {String? hint, bool fixed = false}) =>
      SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(title),
          subtitle: hint == null ? null : Text(hint),
          value: value,
          onChanged: canEdit && !(fixed && editing)
              ? (v) => setState(() => onChanged(v))
              : null);

  Widget dateField(String label, DateTime? value, ValueChanged<DateTime> set,
          {VoidCallback? clear, bool fixed = false}) =>
      ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(label),
          subtitle: Text(value == null
              ? 'None'
              : MaterialLocalizations.of(context).formatMediumDate(value)),
          trailing: clear == null || value == null
              ? const Icon(Icons.edit_calendar)
              : IconButton(
                  tooltip: 'Clear ${label.toLowerCase()}',
                  icon: const Icon(Icons.clear),
                  onPressed: canEdit ? () => setState(clear) : null),
          enabled: canEdit && !(fixed && editing),
          onTap: () async {
            final day = await showDatePicker(
                context: context,
                initialDate: value ?? DateTime.now(),
                firstDate: DateTime(1900),
                lastDate: DateTime(2200, 12, 31));
            if (day != null && mounted) setState(() => set(day));
          });

  Widget period({bool once = false}) {
    final locked = isSchedule && editing;
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (unit != null) ...[
        SizedBox(
            width: 96,
            child: TextFormField(
                controller: length,
                enabled: canEdit && !locked,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: 'Every'),
                validator: (v) {
                  final count = int.tryParse(v ?? '');
                  return count == null || count < 1 || count > 1000
                      ? '1 to 1000'
                      : null;
                })),
        const SizedBox(width: 12),
      ],
      Expanded(
          child: ChoiceField<String>(
              label: 'Repeats',
              value: unit ?? '',
              options: {if (once) '': 'Does not repeat', ..._units},
              onChanged: canEdit && !locked
                  ? (v) => setState(() => unit = v.isEmpty ? null : v)
                  : null)),
    ]);
  }

  Widget chips(String title, Map<String, String> options, Set<String> chosen) =>
      Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const SizedBox(height: 12),
        Text(title),
        Wrap(spacing: 8, children: [
          for (final MapEntry(key: id, value: label) in options.entries)
            FilterChip(
                label: Text(label),
                selected: chosen.contains(id),
                onSelected: canEdit
                    ? (on) =>
                        setState(() => on ? chosen.add(id) : chosen.remove(id))
                    : null),
        ]),
      ]);

  List<Widget> fields() => switch (kind) {
        RecordKind.recurrence => [
            text('Title', name),
            toggle('Income', income, (v) {
              income = v;
              if (!categories.any((c) => c.id == category && c.income == v))
                category = null;
            }, fixed: true),
            walletField('Wallet'),
            money('Amount'),
            categoryField(),
            toggle('Subscription', subscription, (v) => subscription = v),
            period(),
            dateField('First payment', start,
                (d) => start = DateTime(d.year, d.month, d.day, 12),
                fixed: true),
            dateField('Last payment', end,
                (d) => end = DateTime(d.year, d.month, d.day, 23, 59),
                clear: () => end = null),
            text('Note', note, max: 500),
            Text(editing
                ? 'Upcoming unpaid entries change too. To use other dates, '
                    'stop this schedule and add a new one.'
                : 'Each payment is added as unpaid until you mark it paid. A '
                    'first payment in the past also adds the missed ones.'),
          ],
        RecordKind.budget => [
            text('Name', name, missing: 'Enter a name'),
            toggle('Income', income, (v) {
              income = v;
              categoryIds.clear();
            }, hint: 'Counts income instead of spending', fixed: true),
            walletField('Main wallet'),
            money('Amount'),
            period(once: true),
            dateField('Starts', start, (d) => start = d),
            if (unit == null) dateField('Ends', end, (d) => end = d),
            chips(
                'Categories (none selected means all)',
                {
                  for (final c in data.categories)
                    if (c.income == income &&
                        (c.isMain || categoryIds.contains(c.id)))
                      c.id: categoryPath(data.categories, c)
                },
                categoryIds),
            chips(
                'Wallets (none selected means all in this currency)',
                {
                  for (final w in data.wallets)
                    if (sameCurrency(w.id)) w.id: w.name
                },
                walletIds),
            if (editing) toggle('Archived', archived, (v) => archived = v),
          ],
        RecordKind.categoryLimit => [
            ChoiceField<String>(
                label: 'Budget',
                value: budget,
                options: {for (final b in data.budgets) b.id: b.name},
                onChanged: canEdit && !editing
                    ? (v) => setState(() {
                          budget = v;
                          category = null;
                        })
                    : null),
            categoryField(),
            money(isPercent ? 'Share of the budget' : 'Limit'),
          ],
        RecordKind.objective => [
            text('Name', name, missing: 'Enter a name'),
            ChoiceField<String>(
                label: 'Type',
                value: type,
                options: {
                  'goal': 'Goal',
                  'loan': 'Loan',
                  if (type == 'savings') 'savings': 'Savings',
                },
                onChanged: canEdit && !editing
                    ? (v) => setState(() => type = v)
                    : null),
            // Cashew marks saving up and lending as income.
            ChoiceField<bool>(
                label: 'Direction',
                value: income,
                options: type == 'loan'
                    ? const {true: 'I lent money', false: 'I borrowed money'}
                    : const {true: 'Save up', false: 'Spend towards it'},
                onChanged: canEdit && !editing
                    ? (v) => setState(() => income = v)
                    : null),
            walletField('Wallet'),
            money('Target', optional: type == 'loan'),
            dateField('Target date', end, (d) => end = d,
                clear: () => end = null),
            if (editing) toggle('Archived', archived, (v) => archived = v),
          ],
        _ => [
            text('Title', name, missing: 'Enter a title'),
            categoryField(),
            toggle('Exact match', exact, (v) => exact = v,
                hint: 'Off also fits longer titles that contain it'),
          ],
      };

  @override
  Widget build(BuildContext context) => Scaffold(
      appBar:
          AppBar(title: Text('${editing ? 'Edit' : 'Add'} ${_names[kind]}')),
      body: Center(
          child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 540),
              child: Form(
                  key: form,
                  // Validation needs every field, so do not build lazily.
                  child: SingleChildScrollView(
                      padding: const EdgeInsets.all(20),
                      child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            ...fields(),
                            // A hidden field, so the reason shows near Save.
                            if (kind == RecordKind.budget && unit == null)
                              FormField<void>(
                                  validator: (_) =>
                                      end == null || end!.isBefore(start)
                                          ? 'Choose an end date after the start'
                                          : null,
                                  builder: (state) => state.hasError
                                      ? ErrorNote(state.errorText!)
                                      : const SizedBox.shrink()),
                            if (isSchedule && end != null)
                              FormField<void>(
                                  validator: (_) => end!.isBefore(start)
                                      ? 'The last payment is before the first'
                                      : null,
                                  builder: (state) => state.hasError
                                      ? ErrorNote(state.errorText!)
                                      : const SizedBox.shrink()),
                            const SizedBox(height: 16),
                            if (error != null) ErrorNote(error!),
                            FilledButton(
                                onPressed: saving ? null : save,
                                child: Text(uncertain
                                    ? 'Retry same change'
                                    : saving
                                        ? 'Saving…'
                                        : 'Save')),
                          ]))))));
}

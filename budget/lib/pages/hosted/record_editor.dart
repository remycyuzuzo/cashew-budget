import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import '../automations/follow_up.dart';

class RecordEditor extends StatefulWidget {
  final RecordKind kind;
  final ServerRecord? existing;
  final BudgetSnapshot initial;
  final HostedRepository repository;
  final Future<void> Function() onExpired;
  const RecordEditor(
      {super.key,
      required this.kind,
      required this.existing,
      required this.initial,
      required this.repository,
      required this.onExpired});
  @override
  State<RecordEditor> createState() => _RecordEditorState();
}

class _RecordEditorState extends State<RecordEditor> {
  final form = GlobalKey<FormState>();
  final title = TextEditingController(),
      note = TextEditingController(),
      amount = TextEditingController();
  late BudgetSnapshot options;
  late String? wallet, category, version;
  String code = 'RWF', date = '', operation = '', signature = '';
  bool income = false,
      paid = true,
      skipped = false,
      saving = false,
      uncertain = false,
      conflict = false;
  String? error, lastMethod;
  FollowUp followUp = FollowUp.none;
  bool get isEntry => widget.kind == RecordKind.transaction;
  bool get editing => widget.existing != null;

  /// A new category on an SMS payment may also suit later payments.
  bool get canTeach {
    final entry = widget.existing;
    return entry is ServerTransaction &&
        entry.source == 'sms' &&
        entry.categoryId != mainCategory;
  }

  @override
  void initState() {
    super.initState();
    options = widget.initial;
    final r = widget.existing;
    version = r?.version;
    wallet = options.wallets.firstOrNull?.id;
    category = null;
    date = DateTime.now().toUtc().toIso8601String();
    if (r is ServerTransaction) {
      title.text = r.title;
      note.text = r.note;
      amount.text = r.amount.decimal.replaceFirst('-', '');
      income = r.income;
      paid = r.paid;
      skipped = r.skipped;
      date = r.timestamp;
      wallet = r.walletId;
      category = r.subcategoryId ?? r.categoryId;
    } else if (r is ServerWallet) {
      title.text = r.name;
      code = r.currency;
    } else if (r is ServerCategory) {
      title.text = r.name;
      income = r.income;
    }
    chooseCategory();
  }

  // What the SMS said, kept separate from the editable fields.
  String? origin(ServerTransaction entry) {
    final source = widget.initial.imports[entry.id];
    if (entry.source != 'sms') return null;
    final dates = MaterialLocalizations.of(context);
    String moment(DateTime time) {
      final local = time.toLocal();
      return '${dates.formatCompactDate(local)} '
          '${dates.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
    }

    final fee = entry.fee;
    return [
      if (source != null)
        'From ${source.sender}, received ${moment(DateTime.parse(source.receivedAt))}',
      'Payment time ${moment(entry.occurredAt)}',
      fee == null
          ? 'Fee not stated'
          : 'Fee ${Money.display(fee.minor, fee.currency)}'
              '${entry.income ? '' : ', included in the amount'}',
      if (source != null)
        switch (source.strategy) {
          'contact' => 'Category chosen by a contact',
          'rule' => 'Category chosen by a rule',
          'template_default' => 'Category set by the message format',
          'manual' => 'Category chosen by you',
          _ => 'No rule matched this payment',
        },
      if (entry.needsReview) 'Choose a category to finish the review',
    ].join('\n');
  }

  // An existing correction or transfer keeps its reserved category.
  Iterable<ServerCategory> get choices => options.categories
      .where((c) => c.income == income && (!c.isReserved || c.id == category));

  // A subcategory is saved together with its parent.
  String? get parentCategory =>
      options.categories.where((c) => c.id == category).firstOrNull?.parentId;
  String? get mainCategory => parentCategory ?? category;
  String categoryName(ServerCategory c) {
    final parent =
        options.categories.where((p) => p.id == c.parentId).firstOrNull;
    return parent == null ? c.name : '${parent.name} › ${c.name}';
  }

  void chooseCategory() {
    if (!choices.any((c) => c.id == category))
      category = choices.firstOrNull?.id;
  }

  @override
  void dispose() {
    title.dispose();
    note.dispose();
    amount.dispose();
    super.dispose();
  }

  Future<void> setDate() async {
    final original = DateTime.parse(date).toLocal();
    final selected = await showDatePicker(
        context: context,
        initialDate: original,
        firstDate: DateTime(original.year < 1900 ? original.year : 1900),
        lastDate:
            DateTime(original.year > 2200 ? original.year : 2200, 12, 31));
    if (selected != null && mounted)
      setState(() {
        date = DateTime(selected.year, selected.month, selected.day,
                original.hour, original.minute, original.second)
            .toUtc()
            .toIso8601String();
      });
  }

  Json draft() {
    if (widget.kind == RecordKind.wallet)
      return {'name': title.text.trim(), 'currency': code};
    if (widget.kind == RecordKind.category)
      return {'name': title.text.trim(), 'income': income};
    return {
      'wallet_id': wallet,
      'category_id': mainCategory,
      'subcategory_id': parentCategory == null ? null : category,
      'currency': options.wallets.firstWhere((w) => w.id == wallet).currency,
      'amount': (income ? '' : '-') + amount.text.trim(),
      'title': title.text.trim(),
      'note': note.text,
      'occurred_at': date,
      'income': income,
      'paid': paid,
      if (widget.existing case final ServerTransaction entry
          when entry.skipped != skipped)
        'skipped': skipped,
    };
  }

  Future<void> submit(String method) async {
    if (saving) return;
    if (method != 'DELETE' && !form.currentState!.validate()) return;
    if (method == 'DELETE' && !uncertain) {
      final confirmed = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
                  title: Text('Delete this ${widget.kind.name}?'),
                  actions: [
                    TextButton(
                        onPressed: () => Navigator.pop(ctx, false),
                        child: const Text('Cancel')),
                    FilledButton(
                        onPressed: () => Navigator.pop(ctx, true),
                        child: const Text('Delete')),
                  ]));
      if (confirmed != true || !mounted) return;
    }
    final record = method == 'DELETE' ? null : draft();
    final key = jsonEncode([method, version, record]);
    if (key != signature) {
      operation = const Uuid().v4();
      signature = key;
    }
    setState(() {
      saving = true;
      error = null;
      lastMethod = method;
    });
    try {
      await widget.repository.write(widget.kind, method, operation,
          id: widget.existing?.id, version: version, record: record);
      if (method != 'DELETE') await teach();
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) {
        await widget.onExpired();
        return;
      }
      setState(() {
        conflict = e is ApiFailure && e.code == 'version_conflict';
        uncertain = e is! ApiFailure || e.status == 0 || e.status >= 500;
        error = uncertain
            ? 'Delivery is unconfirmed. Retry the same change.'
            : e is ApiFailure
                ? e.message
                : 'Could not save.';
      });
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  // The payment is already saved. This only opens a form for later ones.
  Future<void> teach() async {
    final entry = widget.existing;
    if (!mounted || entry is! ServerTransaction) return;
    final code = options.wallets.firstWhere((w) => w.id == wallet).currency;
    final fee = entry.fee;
    await openFollowUp(
        context,
        followUp,
        LearnedPayment(
            title: entry.title,
            walletId: wallet!,
            categoryId: mainCategory!,
            income: income,
            amount: Money(amount.text.trim(), code),
            fee: fee?.currency == code ? fee : null,
            templateLabel: widget.initial.imports[entry.id]?.template),
        api: widget.repository.api,
        identity: widget.repository.identity,
        wallets: options.wallets,
        categories: options.categories,
        onExpired: widget.onExpired);
  }

  Future<void> review() async {
    setState(() => saving = true);
    try {
      final latest = await widget.repository.refresh();
      final rows = <ServerRecord>[
        ...latest.wallets,
        ...latest.categories,
        ...latest.transactions
      ];
      final remote = rows
          .where((r) => r.kind == widget.kind && r.id == widget.existing?.id)
          .firstOrNull;
      if (!mounted) return;
      if (remote == null) {
        setState(() =>
            error = 'This item was deleted. Return to the budget and refresh.');
        return;
      }
      final current = remote.toJson();
      final target = draft();
      final differences = [
        for (final k in target.keys)
          if (current[k] != target[k])
            '$k\nServer: ${current[k]}\nYour draft: ${target[k]}'
      ];
      final accept = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
                  title: const Text('Review latest version'),
                  content: SingleChildScrollView(
                      child: Text(differences.isEmpty
                          ? 'Your fields match the latest version.'
                          : differences.join('\n\n'))),
                  actions: [
                    TextButton(
                        onPressed: () => Navigator.pop(ctx, false),
                        child: const Text('Cancel')),
                    FilledButton(
                        onPressed: () => Navigator.pop(ctx, true),
                        child: const Text('Keep my draft'))
                  ]));
      if (accept == true && mounted)
        setState(() {
          options = latest;
          version = remote.version;
          conflict = false;
          error = null;
          if (!options.wallets.any((w) => w.id == wallet))
            wallet = options.wallets.firstOrNull?.id;
          chooseCategory();
        });
    } catch (e) {
      if (mounted) {
        if (e is ApiFailure && e.sessionEnded) {
          await widget.onExpired();
        } else {
          setState(() => error = 'Could not load the latest version. Retry.');
        }
      }
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final canEdit = !saving && !uncertain;
    final verb = editing ? 'Edit' : 'Add';
    final entry = widget.existing;
    final details = entry is ServerTransaction ? origin(entry) : null;
    return Scaffold(
        appBar: AppBar(title: Text('$verb ${widget.kind.name}')),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 540),
                child: Form(
                    key: form,
                    child:
                        ListView(padding: const EdgeInsets.all(20), children: [
                      if (details != null)
                        Card(
                            child: ListTile(
                                leading: const Icon(Icons.sms_outlined),
                                title: const Text('Automated · SMS'),
                                subtitle: Text(details))),
                      TextFormField(
                          controller: title,
                          enabled: canEdit,
                          maxLength: 250,
                          decoration: InputDecoration(
                              labelText: isEntry ? 'Title' : 'Name'),
                          validator: (v) => !isEntry && (v ?? '').trim().isEmpty
                              ? 'Enter a name'
                              : null),
                      if (widget.kind == RecordKind.wallet)
                        DropdownButtonFormField<String>(
                            value: code,
                            decoration:
                                const InputDecoration(labelText: 'Currency'),
                            items: [
                              for (final c in currencies)
                                DropdownMenuItem(value: c, child: Text(c))
                            ],
                            onChanged: editing || !canEdit
                                ? null
                                : (s) => setState(() => code = s!)),
                      if (widget.kind != RecordKind.wallet)
                        SwitchListTile(
                            title: const Text('Income'),
                            value: income,
                            onChanged: !canEdit || (editing && !isEntry)
                                ? null
                                : (v) => setState(() {
                                      income = v;
                                      chooseCategory();
                                    })),
                      if (isEntry) ...[
                        DropdownButtonFormField<String>(
                            value: wallet,
                            decoration:
                                const InputDecoration(labelText: 'Wallet'),
                            items: [
                              for (final w in options.wallets)
                                DropdownMenuItem(
                                    value: w.id,
                                    child: Text('${w.name} (${w.currency})'))
                            ],
                            validator: (v) =>
                                v == null ? 'Choose a wallet' : null,
                            onChanged: !canEdit
                                ? null
                                : (v) => setState(() => wallet = v)),
                        TextFormField(
                            controller: amount,
                            enabled: canEdit,
                            decoration:
                                const InputDecoration(labelText: 'Amount'),
                            keyboardType: const TextInputType.numberWithOptions(
                                decimal: true),
                            validator: (v) {
                              final w = options.wallets
                                  .where((w) => w.id == wallet)
                                  .firstOrNull;
                              if (w == null) return 'Choose a wallet';
                              try {
                                if (Money((v ?? '').trim(), w.currency).minor >
                                    BigInt.zero) return null;
                              } on FormatException {/* Show currency hint. */}
                              return 'Enter a positive amount in ${w.currency}';
                            }),
                        DropdownButtonFormField<String>(
                            value: category,
                            decoration:
                                const InputDecoration(labelText: 'Category'),
                            items: [
                              for (final c in choices)
                                DropdownMenuItem(
                                    value: c.id, child: Text(categoryName(c)))
                            ],
                            validator: (v) => v == null
                                ? 'Create a matching category first'
                                : null,
                            onChanged: !canEdit
                                ? null
                                : (v) => setState(() => category = v)),
                        ListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('Date'),
                            trailing: Text(MaterialLocalizations.of(context)
                                .formatCompactDate(
                                    DateTime.parse(date).toLocal())),
                            onTap: canEdit ? setDate : null),
                        TextFormField(
                            controller: note,
                            enabled: canEdit,
                            maxLength: 500,
                            decoration:
                                const InputDecoration(labelText: 'Note')),
                        SwitchListTile(
                            title: const Text('Paid'),
                            value: paid,
                            onChanged: canEdit
                                ? (v) => setState(() {
                                      paid = v;
                                      if (v) skipped = false;
                                    })
                                : null),
                        if (entry is ServerTransaction &&
                            entry.recurrenceId != null)
                          SwitchListTile(
                              title: const Text('Skip this one'),
                              subtitle: const Text(
                                  'The schedule continues with the next date'),
                              value: skipped,
                              onChanged: canEdit && !paid
                                  ? (v) => setState(() => skipped = v)
                                  : null),
                      ],
                      if (error != null)
                        Text(error!,
                            style: TextStyle(
                                color: Theme.of(context).colorScheme.error)),
                      if (conflict)
                        TextButton(
                            onPressed: saving ? null : review,
                            child: const Text('Review server changes')),
                      if (canTeach && !uncertain)
                        SaveChoices(
                            onSave: saving || conflict
                                ? null
                                : (choice) {
                                    followUp = choice;
                                    submit('PATCH');
                                  })
                      else
                        FilledButton(
                            onPressed: saving || conflict
                                ? null
                                : () {
                                    if (uncertain) {
                                      submit(lastMethod!);
                                      return;
                                    }
                                    followUp = FollowUp.none;
                                    submit(editing ? 'PATCH' : 'POST');
                                  },
                            child: Text(uncertain
                                ? 'Retry same change'
                                : saving
                                    ? 'Saving…'
                                    : 'Save')),
                      if (editing && !uncertain)
                        TextButton(
                            onPressed: saving || conflict
                                ? null
                                : () => submit('DELETE'),
                            child: const Text('Delete')),
                    ])))));
  }
}

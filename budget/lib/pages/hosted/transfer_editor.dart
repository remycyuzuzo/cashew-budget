import 'package:flutter/material.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import '../automations/common.dart';
import 'ledger_write.dart';

/// Moves money between two wallets with the same currency. The server keeps
/// both sides together, so one form edits or deletes the pair.
class TransferEditor extends StatefulWidget {
  final HostedRepository repository;
  final BudgetSnapshot data;

  /// Either side of an existing transfer.
  final ServerTransaction? existing;
  final Future<void> Function() onExpired;
  const TransferEditor(
      {super.key,
      required this.repository,
      required this.data,
      this.existing,
      required this.onExpired});

  static Iterable<ServerWallet> partners(
          List<ServerWallet> wallets, ServerWallet from) =>
      wallets.where((w) => w.id != from.id && w.currency == from.currency);

  static bool possible(List<ServerWallet> wallets) =>
      wallets.any((w) => partners(wallets, w).isNotEmpty);

  @override
  State<TransferEditor> createState() => _TransferEditorState();
}

class _TransferEditorState extends State<TransferEditor> with LedgerWrite {
  final form = GlobalKey<FormState>();
  final amount = TextEditingController(),
      title = TextEditingController(text: 'Transferred Balance'),
      note = TextEditingController();
  String? from, to;
  String date = DateTime.now().toUtc().toIso8601String();
  bool paid = true, deleting = false;

  @override
  HostedRepository get repository => widget.repository;
  @override
  Future<void> Function() get onExpired => widget.onExpired;

  List<ServerWallet> get wallets => widget.data.wallets;
  ServerWallet? get source => wallets.where((w) => w.id == from).firstOrNull;

  @override
  void initState() {
    super.initState();
    final entry = widget.existing;
    if (entry == null) {
      from = wallets
          .where((w) => TransferEditor.partners(wallets, w).isNotEmpty)
          .firstOrNull
          ?.id;
      return;
    }
    for (final side in widget.data.transactions
        .where((t) => t.transferId == entry.transferId)) {
      if (side.transferSide == 'debit')
        from = side.walletId;
      else
        to = side.walletId;
    }
    amount.text = entry.amount.decimal.replaceFirst('-', '');
    title.text = entry.title;
    note.text = entry.note;
    date = entry.timestamp;
    paid = entry.paid;
  }

  @override
  void dispose() {
    amount.dispose();
    title.dispose();
    note.dispose();
    super.dispose();
  }

  Future<void> submit({bool delete = false}) async {
    if (!uncertain) {
      if (delete) {
        if (!await confirm(context,
                title: 'Delete this transfer?',
                action: 'Delete',
                content: 'Both wallets go back to the balance they had '
                    'without it.') ||
            !mounted) return;
      } else if (!form.currentState!.validate()) {
        return;
      }
      deleting = delete;
    }
    final entry = widget.existing;
    final done = await write(
        deleting
            ? 'DELETE'
            : entry == null
                ? 'POST'
                : 'PATCH',
        entry == null ? 'transfers' : 'transfers/${entry.transferId}',
        version: entry?.version,
        record: deleting
            ? null
            : {
                'from_wallet_id': from,
                'to_wallet_id': to,
                'currency': source!.currency,
                'amount': amount.text.trim(),
                'occurred_at': date,
                'title': title.text.trim(),
                'note': note.text,
                'paid': paid,
              });
    if (done && mounted) Navigator.pop(context, true);
  }

  Future<void> setDate() async {
    final time = DateTime.parse(date).toLocal();
    final day = await showDatePicker(
        context: context,
        initialDate: time,
        firstDate: DateTime(1900),
        lastDate: DateTime(2200, 12, 31));
    if (day == null || !mounted) return;
    setState(() => date = DateTime(
            day.year, day.month, day.day, time.hour, time.minute, time.second)
        .toUtc()
        .toIso8601String());
  }

  @override
  Widget build(BuildContext context) {
    final entry = widget.existing;
    final canEdit = !saving && !uncertain;
    final start = source;
    return Scaffold(
        appBar:
            AppBar(title: Text(entry == null ? 'Move money' : 'Edit transfer')),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 540),
                child: Form(
                    key: form,
                    child:
                        ListView(padding: const EdgeInsets.all(20), children: [
                      const Text('A transfer changes both wallets. It does '
                          'not count as spending or income.'),
                      const SizedBox(height: 12),
                      ChoiceField<String>(
                          label: 'From',
                          value: from,
                          options: {
                            for (final w in wallets)
                              // A saved transfer keeps its currency.
                              if (entry == null ||
                                  w.currency == entry.amount.currency)
                                w.id: '${w.name} (${w.currency})'
                          },
                          onChanged: canEdit
                              ? (v) => setState(() {
                                    from = v;
                                    if (!TransferEditor.partners(
                                            wallets, source!)
                                        .any((w) => w.id == to)) to = null;
                                  })
                              : null),
                      ChoiceField<String>(
                          label: 'To',
                          value: to,
                          options: {
                            if (start != null)
                              for (final w
                                  in TransferEditor.partners(wallets, start))
                                w.id: '${w.name} (${w.currency})'
                          },
                          onChanged:
                              canEdit ? (v) => setState(() => to = v) : null),
                      TextFormField(
                          controller: amount,
                          enabled: canEdit,
                          decoration:
                              const InputDecoration(labelText: 'Amount'),
                          keyboardType: const TextInputType.numberWithOptions(
                              decimal: true),
                          validator: (v) {
                            if (start == null) return 'Choose a wallet';
                            try {
                              if (Money((v ?? '').trim(), start.currency)
                                      .minor >
                                  BigInt.zero) return null;
                            } on FormatException {/* Show the hint. */}
                            return 'Enter a positive amount in '
                                '${start.currency}';
                          }),
                      TextFormField(
                          controller: title,
                          enabled: canEdit,
                          maxLength: 250,
                          decoration:
                              const InputDecoration(labelText: 'Title')),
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
                          decoration: const InputDecoration(labelText: 'Note')),
                      SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: const Text('Paid'),
                          value: paid,
                          onChanged:
                              canEdit ? (v) => setState(() => paid = v) : null),
                      if (error != null) ErrorNote(error!),
                      FilledButton(
                          onPressed: saving ? null : () => submit(),
                          child: Text(uncertain
                              ? 'Retry same change'
                              : saving
                                  ? 'Saving…'
                                  : 'Save')),
                      if (entry != null && !uncertain)
                        TextButton(
                            onPressed:
                                saving ? null : () => submit(delete: true),
                            child: const Text('Delete')),
                    ])))));
  }
}

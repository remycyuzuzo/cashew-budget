import 'package:flutter/material.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import '../automations/common.dart';
import 'ledger_write.dart';

/// Sets a wallet to its real balance. The server works out the difference, so
/// a payment that arrives meanwhile is not counted twice.
class BalanceEditor extends StatefulWidget {
  final HostedRepository repository;
  final BudgetSnapshot data;
  final Future<void> Function() onExpired;
  const BalanceEditor(
      {super.key,
      required this.repository,
      required this.data,
      required this.onExpired});
  @override
  State<BalanceEditor> createState() => _BalanceEditorState();
}

class _BalanceEditorState extends State<BalanceEditor> with LedgerWrite {
  final form = GlobalKey<FormState>();
  final balance = TextEditingController();
  final date = DateTime.now().toUtc().toIso8601String();
  late String? wallet = widget.data.wallets.firstOrNull?.id;

  @override
  HostedRepository get repository => widget.repository;
  @override
  Future<void> Function() get onExpired => widget.onExpired;

  ServerWallet? get chosen =>
      widget.data.wallets.where((w) => w.id == wallet).firstOrNull;
  BigInt get current => widget.data.transactions
      .where((t) => t.paid && t.walletId == wallet)
      .fold(BigInt.zero, (sum, t) => sum + t.amount.minor);

  @override
  void dispose() {
    balance.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (!uncertain && !form.currentState!.validate()) return;
    final done = await write('POST', 'corrections', record: {
      'wallet_id': wallet,
      'balance': balance.text.trim(),
      'occurred_at': date,
    });
    if (done && mounted) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final canEdit = !saving && !uncertain;
    final code = chosen?.currency;
    return Scaffold(
        appBar: AppBar(title: const Text('Correct a balance')),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 540),
                child: Form(
                    key: form,
                    child:
                        ListView(padding: const EdgeInsets.all(20), children: [
                      const Text('Enter what the wallet really holds. The '
                          'difference is added as a correction, which does '
                          'not count as spending or income.'),
                      const SizedBox(height: 12),
                      ChoiceField<String>(
                          label: 'Wallet',
                          value: wallet,
                          options: {
                            for (final w in widget.data.wallets) w.id: w.name
                          },
                          onChanged: canEdit
                              ? (v) => setState(() => wallet = v)
                              : null),
                      TextFormField(
                          controller: balance,
                          enabled: canEdit,
                          keyboardType: const TextInputType.numberWithOptions(
                              decimal: true, signed: true),
                          decoration: InputDecoration(
                              labelText: 'Real balance',
                              helperText: code == null
                                  ? null
                                  : 'Now ${Money.display(current, code)}'),
                          validator: (v) {
                            if (code == null) return 'Choose a wallet';
                            try {
                              if (Money((v ?? '').trim(), code).minor !=
                                  current) return null;
                            } on FormatException {
                              return 'Enter an amount in $code';
                            }
                            return 'That is already the balance';
                          }),
                      const SizedBox(height: 16),
                      if (error != null) ErrorNote(error!),
                      FilledButton(
                          onPressed: saving ? null : submit,
                          child: Text(uncertain
                              ? 'Retry same change'
                              : saving
                                  ? 'Saving…'
                                  : 'Save')),
                    ])))));
  }
}

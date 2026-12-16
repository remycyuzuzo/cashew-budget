import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import 'common.dart';
import 'follow_up.dart';
import 'receipt_review.dart';

/// Messages that were not saved, and saved payments without a real category.
class InboxPage extends StatefulWidget {
  final HostedRepository repository;
  final BudgetSnapshot initial;
  final Future<void> Function() onExpired;
  const InboxPage(
      {super.key,
      required this.repository,
      required this.initial,
      required this.onExpired});
  @override
  State<InboxPage> createState() => _InboxPageState();
}

class _InboxPageState extends State<InboxPage> {
  late BudgetSnapshot data = widget.initial;
  List<Json>? receipts;
  bool busy = false;
  String? error;

  BudgetApi get api => widget.repository.api;
  ServerIdentity get identity => widget.repository.identity;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final rows =
          await api.send('GET', '/api/v1/receipts', owner: identity.id) as List;
      final latest = await widget.repository.afterWrite();
      if (mounted)
        setState(() {
          receipts = rows.cast<Json>();
          data = latest;
        });
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(() =>
          error = e is ApiFailure ? e.message : 'Could not read the inbox.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  // Saving the payment never teaches anything. The follow-up form does, and
  // only when the user saves it.
  Future<void> learn(FollowUp choice, LearnedPayment payment) =>
      openFollowUp(context, choice, payment,
          api: api,
          identity: identity,
          wallets: data.wallets,
          categories: data.categories,
          onExpired: widget.onExpired);

  Future<void> openReceipt(Json row) async {
    final result = await Navigator.of(context).push<SettledReceipt>(
        MaterialPageRoute(
            builder: (_) => ReceiptReview(
                api: api,
                identity: identity,
                data: data,
                receiptId: field<String>(row, 'id'),
                onExpired: widget.onExpired)));
    if (!mounted) return;
    // The user tried to save it, so explain why nothing was added.
    if (result?.state == 'duplicate' && result?.payment != null)
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('Already recorded, so nothing was added.')));
    if (result?.state == 'posted' && result?.payment != null)
      await learn(result!.followUp, result.payment!);
    if (mounted) await load();
  }

  Future<void> openEntry(ServerTransaction entry) async {
    final source = data.imports[entry.id];
    final result = await Navigator.of(context).push<(FollowUp, String)>(
        MaterialPageRoute(
            builder: (_) => _EntryReview(
                repository: widget.repository,
                entry: entry,
                data: data,
                onExpired: widget.onExpired)));
    if (!mounted) return;
    if (result != null)
      await learn(
          result.$1,
          LearnedPayment(
              title: entry.title,
              walletId: entry.walletId,
              categoryId: result.$2,
              income: entry.income,
              amount: entry.amount,
              fee: entry.fee,
              templateLabel: source?.template));
    if (mounted) await load();
  }

  Widget receiptCard(Json row) {
    final state = row['state'];
    final open = state == 'needs_review' || state == 'failed';
    return Card(
        child: ListTile(
            leading: const Icon(Icons.sms_outlined),
            title: Text(
                'Message received ${localMoment(context, row['received_at'])}'),
            subtitle: Text(switch (state) {
              'needs_review' => 'Not saved: it needs your review',
              'failed' => 'Not saved: processing failed',
              _ => 'Waiting to be processed',
            }),
            trailing: open ? const Icon(Icons.chevron_right) : null,
            onTap: open && !busy ? () => openReceipt(row) : null));
  }

  @override
  Widget build(BuildContext context) {
    final rows = receipts;
    final entries = data.transactions.where((t) => t.needsReview);
    final titles = Theme.of(context).textTheme.titleMedium;
    return Scaffold(
        appBar: AppBar(title: const Text('Review inbox'), actions: [
          IconButton(
              tooltip: 'Refresh inbox',
              icon: const Icon(Icons.refresh),
              onPressed: busy ? null : load),
        ]),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 780),
                child: ListView(padding: const EdgeInsets.all(20), children: [
                  if (busy) const LinearProgressIndicator(),
                  if (error != null)
                    Text(error!,
                        style: TextStyle(
                            color: Theme.of(context).colorScheme.error)),
                  Text('Messages not saved yet', style: titles),
                  const Text('These do not count in your totals.'),
                  if (rows != null && rows.isEmpty) const Text('None.'),
                  for (final row in rows ?? <Json>[]) receiptCard(row),
                  const SizedBox(height: 24),
                  Text('Payments without a category', style: titles),
                  const Text('These already count in your totals.'),
                  if (entries.isEmpty) const Text('None.'),
                  for (final entry in entries)
                    Card(
                        child: ListTile(
                            title: Text(entry.title),
                            subtitle: Text(Money.display(
                                    entry.amount.minor, entry.amount.currency) +
                                ' · ${localMoment(context, entry.timestamp)}'),
                            trailing: const Icon(Icons.chevron_right),
                            onTap: busy ? null : () => openEntry(entry))),
                ]))));
  }
}

/// Gives a saved payment its category. Pops the choice and the category.
class _EntryReview extends StatefulWidget {
  final HostedRepository repository;
  final ServerTransaction entry;
  final BudgetSnapshot data;
  final Future<void> Function() onExpired;
  const _EntryReview(
      {required this.repository,
      required this.entry,
      required this.data,
      required this.onExpired});
  @override
  State<_EntryReview> createState() => _EntryReviewState();
}

class _EntryReviewState extends State<_EntryReview> {
  String? category, error;
  // One operation per category, so a retry after a lost answer is harmless.
  final operations = <String, String>{};
  bool saving = false;

  Future<void> save(FollowUp choice) async {
    final target = category;
    if (target == null) {
      setState(() => error = 'Choose a category.');
      return;
    }
    setState(() {
      saving = true;
      error = null;
    });
    final entry = widget.entry;
    try {
      await widget.repository.write(RecordKind.transaction, 'PATCH',
          operations[target] ??= const Uuid().v4(),
          id: entry.id,
          version: entry.version,
          record: {
            'wallet_id': entry.walletId,
            'category_id': target,
            'currency': entry.amount.currency,
            'amount': entry.amount.decimal,
            'title': entry.title,
            'note': entry.note,
            'occurred_at': entry.timestamp,
            'income': entry.income,
            'paid': entry.paid,
          });
      if (mounted) Navigator.pop(context, (choice, target));
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(() => error =
          e is ApiFailure && e.status >= 400 && e.status < 500
              ? e.message
              : 'Delivery is unconfirmed. Retry the same change.');
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final entry = widget.entry;
    return Scaffold(
        appBar: AppBar(title: const Text('Choose a category')),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 540),
                child: ListView(padding: const EdgeInsets.all(20), children: [
                  Text(entry.title,
                      style: Theme.of(context).textTheme.titleMedium),
                  Text(
                      Money.display(entry.amount.minor, entry.amount.currency)),
                  const SizedBox(height: 12),
                  ChoiceField<String>(
                      label: 'Category',
                      value: category,
                      options: {
                        // Keeping the same category would not finish the review.
                        for (final c in widget.data.categories)
                          if (c.income == entry.income &&
                              c.id != entry.categoryId)
                            c.id: c.name
                      },
                      onChanged: saving
                          ? null
                          : (v) => setState(() {
                                category = v;
                                error = null;
                              })),
                  const SizedBox(height: 12),
                  if (error != null)
                    Text(error!,
                        style: TextStyle(
                            color: Theme.of(context).colorScheme.error)),
                  SaveChoices(onSave: saving ? null : save),
                ]))));
  }
}

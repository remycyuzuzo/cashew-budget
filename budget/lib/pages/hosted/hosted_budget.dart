import 'package:flutter/material.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import 'record_editor.dart';

class HostedBudget extends StatelessWidget {
  final HostedRepository repository;
  final BudgetSnapshot? data;
  final String? error;
  final bool busy, quitting;
  final Future<void> Function() onRefresh, onSaved, onLogout, onExpired;
  const HostedBudget(
      {super.key,
      required this.repository,
      required this.data,
      required this.error,
      required this.busy,
      required this.quitting,
      required this.onRefresh,
      required this.onSaved,
      required this.onLogout,
      required this.onExpired});

  Future<void> edit(BuildContext context, RecordKind kind,
      [ServerRecord? record]) async {
    final saved = await Navigator.of(context).push<bool>(MaterialPageRoute(
        builder: (_) => RecordEditor(
            kind: kind,
            existing: record,
            initial: data!,
            repository: repository,
            onExpired: onExpired)));
    if (saved == true && context.mounted) await onSaved();
  }

  @override
  Widget build(BuildContext context) {
    final budget = data;
    final totals = <String, BigInt>{};
    for (final t in budget?.transactions ?? <ServerTransaction>[]) {
      if (t.paid)
        totals[t.walletId] =
            (totals[t.walletId] ?? BigInt.zero) + t.amount.minor;
    }
    final categoryNames = {
      for (final c in budget?.categories ?? <ServerCategory>[]) c.id: c.name
    };
    final walletNames = {
      for (final w in budget?.wallets ?? <ServerWallet>[]) w.id: w.name
    };
    final canAdd = budget != null &&
        budget.wallets.isNotEmpty &&
        budget.categories.isNotEmpty &&
        !quitting;
    final theme = Theme.of(context);
    return Scaffold(
        appBar: AppBar(title: const Text('Budget'), actions: [
          IconButton(
              tooltip: 'Refresh budget',
              icon: const Icon(Icons.refresh),
              onPressed: busy || quitting ? null : onRefresh),
          IconButton(
              tooltip: 'Sign out',
              icon: const Icon(Icons.logout),
              onPressed: quitting ? null : onLogout),
        ]),
        floatingActionButton: canAdd
            ? FloatingActionButton.extended(
                onPressed: () => edit(context, RecordKind.transaction),
                icon: const Icon(Icons.add),
                label: const Text('Transaction'))
            : null,
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 780),
                child: ListView(
                    padding: const EdgeInsets.fromLTRB(20, 12, 20, 96),
                    children: [
                      Text(repository.identity.email,
                          style: theme.textTheme.bodyMedium),
                      if (busy || quitting) const LinearProgressIndicator(),
                      if (error != null)
                        ListTile(
                            contentPadding: EdgeInsets.zero,
                            leading: const Icon(Icons.info_outline),
                            title: Text(error!),
                            trailing: TextButton(
                                onPressed: onRefresh,
                                child: const Text('Retry'))),
                      if (budget != null) ...[
                        const SizedBox(height: 16),
                        Row(children: [
                          Expanded(
                              child: Text('Wallets',
                                  style: theme.textTheme.headlineSmall)),
                          TextButton.icon(
                              onPressed: () => edit(context, RecordKind.wallet),
                              icon: const Icon(Icons.add),
                              label: const Text('Wallet')),
                        ]),
                        for (final w in budget.wallets)
                          Card(
                              child: ListTile(
                                  leading: const Icon(
                                      Icons.account_balance_wallet_outlined),
                                  title: Text(w.name),
                                  subtitle: Text(Money.display(
                                      totals[w.id] ?? BigInt.zero, w.currency)),
                                  trailing: const Icon(Icons.edit_outlined),
                                  onTap: () =>
                                      edit(context, RecordKind.wallet, w))),
                        ExpansionTile(
                            title: const Text('Categories'),
                            children: [
                              for (final c in budget.categories)
                                ListTile(
                                    title: Text(c.name),
                                    subtitle:
                                        Text(c.income ? 'Income' : 'Expense'),
                                    onTap: () =>
                                        edit(context, RecordKind.category, c)),
                              TextButton.icon(
                                  onPressed: () =>
                                      edit(context, RecordKind.category),
                                  icon: const Icon(Icons.add),
                                  label: const Text('Category')),
                            ]),
                        const SizedBox(height: 24),
                        Text('Transactions',
                            style: theme.textTheme.headlineSmall),
                        if (budget.transactions.isEmpty)
                          const Padding(
                              padding: EdgeInsets.symmetric(vertical: 20),
                              child: Text('No transactions yet.')),
                        for (final t in budget.transactions)
                          ListTile(
                              contentPadding: EdgeInsets.zero,
                              title: Text(t.title.isEmpty
                                  ? categoryNames[t.categoryId] ?? 'Transaction'
                                  : t.title),
                              subtitle: Text([
                                walletNames[t.walletId],
                                categoryNames[t.categoryId],
                                MaterialLocalizations.of(context)
                                    .formatCompactDate(t.occurredAt.toLocal()),
                                if (t.source == 'sms') 'Automated · SMS',
                                if (t.needsReview) 'Needs review',
                                if (!t.paid) 'Unpaid'
                              ].whereType<String>().join(' · ')),
                              trailing: Text(Money.display(
                                  t.amount.minor, t.amount.currency)),
                              onTap: () =>
                                  edit(context, RecordKind.transaction, t)),
                      ]
                    ]))));
  }
}

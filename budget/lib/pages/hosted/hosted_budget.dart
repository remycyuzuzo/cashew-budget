import 'package:flutter/material.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';
import '../automations/devices_page.dart';
import '../automations/formats_page.dart';
import '../automations/inbox_count.dart';
import '../automations/inbox_page.dart';
import '../automations/rules_page.dart';
import '../imports/import_page.dart';
import 'balance_editor.dart';
import 'plans_page.dart';
import 'record_editor.dart';
import 'transfer_editor.dart';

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

  // For pages that can change the budget.
  Future<void> openThenRefresh(BuildContext context, Widget page) async {
    await Navigator.of(context)
        .push<Object?>(MaterialPageRoute(builder: (_) => page));
    if (context.mounted) await onSaved();
  }

  Future<void> openInbox(BuildContext context) => openThenRefresh(context,
      InboxPage(repository: repository, initial: data!, onExpired: onExpired));

  Future<void> openTransfer(BuildContext context, [ServerTransaction? entry]) =>
      openThenRefresh(
          context,
          TransferEditor(
              repository: repository,
              data: data!,
              existing: entry,
              onExpired: onExpired));

  Future<void> openDevices(BuildContext context) =>
      Navigator.of(context).push<void>(MaterialPageRoute(
          builder: (_) => DevicesPage(
              api: repository.api,
              identity: repository.identity,
              wallets: data!.wallets,
              onExpired: onExpired)));

  Future<void> openFormats(BuildContext context) =>
      Navigator.of(context).push<void>(MaterialPageRoute(
          builder: (_) => FormatsPage(
              api: repository.api,
              identity: repository.identity,
              wallets: data!.wallets,
              categories: data!.categories,
              onExpired: onExpired)));

  Future<void> openRules(BuildContext context) =>
      Navigator.of(context).push<void>(MaterialPageRoute(
          builder: (_) => RulesPage(
              api: repository.api,
              identity: repository.identity,
              wallets: data!.wallets,
              categories: data!.categories,
              onExpired: onExpired)));

  // Separate icons when there is room, and one menu on a phone.
  Widget automation(BuildContext context, int count, {required bool ready}) {
    final inbox = count == 0 ? 'Review inbox' : 'Review inbox ($count)';
    final pages = <(String, IconData, VoidCallback)>[
      (inbox, Icons.inbox_outlined, () => openInbox(context)),
      ('SMS devices', Icons.phone_iphone, () => openDevices(context)),
      ('Message formats', Icons.sms_outlined, () => openFormats(context)),
      ('Category rules', Icons.rule, () => openRules(context)),
    ];
    // The tooltip says the number, so a screen reader skips the badge.
    Widget badge(IconData icon) => Badge(
        isLabelVisible: count > 0,
        label: ExcludeSemantics(child: Text('$count')),
        child: Icon(icon));
    if (MediaQuery.sizeOf(context).width < 600)
      return PopupMenuButton<VoidCallback>(
          tooltip: count == 0
              ? 'SMS automation'
              : 'SMS automation, $count to review',
          icon: badge(Icons.sms_outlined),
          enabled: ready,
          onSelected: (open) => open(),
          itemBuilder: (_) => [
                for (final (label, _, open) in pages)
                  PopupMenuItem(value: open, child: Text(label))
              ]);
    return Row(mainAxisSize: MainAxisSize.min, children: [
      for (final (label, icon, open) in pages)
        IconButton(
            tooltip: label,
            icon: label == inbox ? badge(icon) : Icon(icon),
            onPressed: ready ? open : null)
    ]);
  }

  Widget more(BuildContext context, {required bool ready}) {
    final wallets = data?.wallets ?? <ServerWallet>[];
    final canMove = TransferEditor.possible(wallets);
    return PopupMenuButton<VoidCallback>(
        tooltip: 'More',
        enabled: ready,
        onSelected: (open) => open(),
        itemBuilder: (_) => [
              PopupMenuItem(
                  enabled: canMove,
                  value: () => openTransfer(context),
                  child: Text(canMove
                      ? 'Move money'
                      : 'Move money (needs two wallets in one currency)')),
              PopupMenuItem(
                  enabled: wallets.isNotEmpty,
                  value: () => openThenRefresh(
                      context,
                      BalanceEditor(
                          repository: repository,
                          data: data!,
                          onExpired: onExpired)),
                  child: const Text('Correct a balance')),
              PopupMenuItem(
                  value: () => openThenRefresh(
                      context,
                      PlansPage(
                          repository: repository,
                          initial: data!,
                          onExpired: onExpired)),
                  child: const Text('Budgets, goals and schedules')),
              PopupMenuItem(
                  value: () => openThenRefresh(
                      context,
                      ImportPage(
                          api: repository.api,
                          identity: repository.identity,
                          onExpired: onExpired)),
                  child: const Text('Import a backup')),
            ]);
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
        budget.categories.any((c) => !c.isReserved) &&
        !quitting;
    final theme = Theme.of(context);
    return Scaffold(
        appBar: AppBar(title: const Text('Budget'), actions: [
          IconButton(
              tooltip: 'Refresh budget',
              icon: const Icon(Icons.refresh),
              onPressed: busy || quitting ? null : onRefresh),
          InboxCount(
              repository: repository,
              data: budget,
              builder: (context, count) => automation(context, count,
                  ready: budget != null && !quitting)),
          more(context, ready: budget != null && !quitting),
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
                              for (final c in budget.categories
                                  .where((c) => !c.isReserved))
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
                        _TransactionList(
                            transactions: budget.transactions,
                            categoryNames: categoryNames,
                            walletNames: walletNames,
                            onEdit: (t) => t.transferId == null
                                ? edit(context, RecordKind.transaction, t)
                                : openTransfer(context, t)),
                      ]
                    ]))));
  }
}

enum _Filter { all, automated, review }

class _TransactionList extends StatefulWidget {
  final List<ServerTransaction> transactions;
  final Map<String, String> categoryNames, walletNames;
  final void Function(ServerTransaction) onEdit;
  const _TransactionList(
      {required this.transactions,
      required this.categoryNames,
      required this.walletNames,
      required this.onEdit});
  @override
  State<_TransactionList> createState() => _TransactionListState();
}

class _TransactionListState extends State<_TransactionList> {
  _Filter filter = _Filter.all;

  bool matches(_Filter filter, ServerTransaction t) => switch (filter) {
        _Filter.all => true,
        _Filter.automated => t.source == 'sms',
        _Filter.review => t.needsReview,
      };

  @override
  Widget build(BuildContext context) {
    if (widget.transactions.isEmpty)
      return const Padding(
          padding: EdgeInsets.symmetric(vertical: 20),
          child: Text('No transactions yet.'));
    final rows = widget.transactions.where((t) => matches(filter, t)).toList();
    final reviews = widget.transactions.where((t) => t.needsReview).length;
    final labels = {
      _Filter.all: 'All',
      _Filter.automated: 'Automated',
      _Filter.review: 'Needs review ($reviews)',
    };
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const SizedBox(height: 8),
      Wrap(spacing: 8, children: [
        for (final MapEntry(key: value, value: label) in labels.entries)
          ChoiceChip(
              label: Text(label),
              selected: filter == value,
              onSelected: (_) => setState(() => filter = value)),
      ]),
      if (rows.isEmpty)
        const Padding(
            padding: EdgeInsets.symmetric(vertical: 20),
            child: Text('Nothing here.')),
      for (final t in rows)
        ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(t.title.isEmpty
                ? widget.categoryNames[t.categoryId] ?? 'Transaction'
                : t.title),
            subtitle: Text([
              widget.walletNames[t.walletId],
              widget.categoryNames[t.categoryId],
              MaterialLocalizations.of(context)
                  .formatCompactDate(t.occurredAt.toLocal()),
              if (t.source == 'sms') 'Automated · SMS',
              if (t.needsReview) 'Needs review',
              if (t.transferId != null) 'Transfer',
              if (!t.paid) t.skipped ? 'Skipped' : 'Unpaid'
            ].whereType<String>().join(' · ')),
            trailing: Text(Money.display(t.amount.minor, t.amount.currency)),
            onTap: () => widget.onEdit(t)),
    ]);
  }
}

import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import '../automations/common.dart';
import 'backup.dart';
import 'import_client.dart';

const _tableNames = {
  'wallets': 'Wallets',
  'categories': 'Categories',
  'objectives': 'Goals and loans',
  'budgets': 'Budgets',
  'category_budget_limits': 'Category limits',
  'associated_titles': 'Saved titles',
  'transactions': 'Transactions',
  'app_settings': 'Preferences',
  'scanner_templates': 'Email scanners',
  'delete_logs': 'Deletion history',
};

const _walletInUse = 'wallet_in_use';
const _reasons = {
  // These block the import.
  'missing_reference': 'Belongs to a wallet, category, goal or budget that is '
      'missing from the backup or left out',
  'unsupported_currency': 'Uses a currency that hosted budgets do not support',
  'amount_out_of_range': 'The amount is too large',
  'invalid_amount': 'A goal needs an amount above zero',
  'id_conflict': 'Already exists in your hosted budget',
  _walletInUse: 'Your hosted budget already uses its first wallet. The backup '
      'has a wallet with the same ID, and combining them would mix up the '
      'balance. Delete the transactions, budgets, goals and other records of '
      'that hosted wallet, then check again. Your backup stays uploaded',
  'incomplete': 'Some rows did not arrive. Discard the upload and start again',
  // These change or leave out something.
  'amount_rounded': 'Amount rounded to what the currency allows',
  'category_copied_for_direction':
      'Category used for both income and spending, so it becomes two',
  'nested_subcategory': 'Subcategory of a subcategory, moved to the top level',
  'zero_amount': 'Left out because the amount is zero',
  'budget_wallet_currency': 'Budget no longer includes a wallet in another '
      'currency',
  'stale_reference': 'Budget no longer names a deleted wallet or category',
  'budget_category_direction':
      'Income and spending were mixed in one budget, so a category is dropped',
  'budget_skipped': 'Limit left out because its budget is left out',
  'limit_currency': 'Limit left out because its currency differs from its '
      'budget',
  'duplicate': 'Left out because it is a duplicate',
  'empty_title': 'Left out because the title is empty',
  'subcategory_dropped': 'Subcategory removed because it belongs to another '
      'category',
  'objective_dropped': 'No longer linked to its goal or loan',
  'budget_link_dropped': 'No longer linked to its budget',
  'transfer_unpaired': 'Transfer kept as two separate entries',
  'repeat_dropped': 'No longer repeats, because its schedule is not supported',
  'unused_type': 'Left out because hosted budgets do not use it',
  'record_restored': 'Left out because the record exists again',
};

/// Moves a Cashew backup into the hosted budget. Nothing changes there until
/// the user activates the import. Refresh the budget after this page closes.
class ImportPage extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final Future<void> Function() onExpired;
  final Future<Backup?> Function() pick;
  const ImportPage(
      {super.key,
      required this.api,
      required this.identity,
      required this.onExpired,
      this.pick = pickBackup});
  @override
  State<ImportPage> createState() => _ImportPageState();
}

class _ImportPageState extends State<ImportPage> {
  late final client = ImportClient(widget.api, widget.identity.id);
  Backup? backup;
  ImportState? state;
  bool busy = false, uploading = false, pausing = false;
  String? error;

  Future<void> run(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(() => error = switch (e) {
            BackupProblem() => e.message,
            ApiFailure(code: 'not_validated') =>
              'Your hosted budget changed. Check the import again.',
            ApiFailure() => e.message,
            _ => 'Something unexpected happened. Try again.',
          });
    } finally {
      if (mounted) setState(() => busy = uploading = pausing = false);
    }
  }

  void show(ImportState next) {
    if (mounted) setState(() => state = next);
  }

  Future<void> choose() => run(() async {
        final picked = await widget.pick();
        if (picked != null && mounted)
          setState(() {
            backup = picked;
            state = null;
          });
      });

  // Also resumes, because the server knows the file and what it received.
  Future<void> upload() => run(() async {
        setState(() => uploading = true);
        show(await client.start(backup!));
        if (state!.committed) return;
        await for (final next in client.upload(backup!, state!)) {
          show(next);
          if (!mounted || pausing) return;
        }
        if (mounted) show(await client.validate(state!.id));
      });

  Future<void> check() =>
      run(() async => show(await client.validate(state!.id)));

  Future<void> leaveOut(List<ImportIssue> issues) => run(() async {
        show(await client.exclude(
            state!.id, issues.first.table, [for (final i in issues) i.id]));
        show(await client.validate(state!.id));
      });

  Future<void> discard() async {
    if (!await confirm(context,
        title: 'Discard this upload?',
        content: 'The uploaded copy is deleted from the server. Your hosted '
            'budget and your backup file do not change.',
        action: 'Discard')) return;
    await run(() async {
      await client.discard(state!.id);
      if (mounted) setState(() => backup = state = null);
    });
  }

  Future<void> addToBudget() async {
    final differences = backup!.wallets.where((w) => !matches(w)).length;
    if (!await confirm(context,
        title: 'Add this backup to your hosted budget?',
        content: '${differences == 0 ? '' : 'The balance of $differences '
                '${differences == 1 ? 'wallet differs' : 'wallets differ'} from '
                'the backup. '}'
            'Everything is added at once and cannot be undone from here. Your '
            'backup file and the old app do not change.',
        action: 'Add to budget')) return;
    await run(() async {
      try {
        show(await client.activate(state!.id));
      } on ApiFailure catch (e) {
        if (e.code != 'not_validated') rethrow;
        show(await client.validate(state!.id));
        rethrow;
      }
    });
  }

  // Compares the file itself with the server's result, so rows that were left
  // out show up as a difference.
  bool matches(BackupWallet wallet) {
    final result = state!.report!.balances[wallet.id];
    bool same(double ours, String theirs) =>
        (ours - double.parse(theirs)).abs() < 0.005;
    return result != null &&
        same(wallet.paid, result.paid) &&
        same(wallet.upcoming, result.upcoming);
  }

  @override
  Widget build(BuildContext context) {
    final committed = state?.committed ?? false;
    final report = state?.report;
    return Scaffold(
        appBar: AppBar(title: const Text('Import a Cashew backup')),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 700),
                child: ListView(padding: const EdgeInsets.all(16), children: [
                  if (busy) ...[
                    LinearProgressIndicator(
                        value: uploading ? state?.progress : null,
                        semanticsLabel: uploading ? 'Uploading' : 'Working'),
                    const SizedBox(height: 16),
                  ],
                  if (error != null)
                    Padding(
                        padding: const EdgeInsets.only(bottom: 16),
                        child: Semantics(
                            liveRegion: true,
                            child: Text(error!,
                                style: TextStyle(
                                    color:
                                        Theme.of(context).colorScheme.error)))),
                  if (backup == null)
                    ...intro()
                  else if (committed)
                    ...finished()
                  else if (report == null)
                    ...preview()
                  else
                    ...review(report),
                ]))));
  }

  Widget heading(String text) => Padding(
      padding: const EdgeInsets.only(top: 24, bottom: 8),
      child: Semantics(
          header: true,
          child: Text(text, style: Theme.of(context).textTheme.titleMedium)));

  Widget buttons(List<Widget> children) => Padding(
      padding: const EdgeInsets.only(top: 24),
      child: Wrap(spacing: 12, runSpacing: 12, children: children));

  List<Widget> intro() => [
        const Text('In the old Cashew app, export a data file from Settings. '
            'Then choose it here. You can check everything before it is added '
            'to your hosted budget, and the file itself is never changed.'),
        buttons([
          FilledButton(
              onPressed: busy ? null : choose,
              child: const Text('Choose backup file'))
        ]),
      ];

  // What the file holds, read in this browser.
  List<Widget> preview() {
    final data = backup!;
    final unsupported =
        data.wallets.where((w) => !currencies.contains(w.currency)).toList();
    return [
      Text(data.name, style: Theme.of(context).textTheme.titleLarge),
      heading('In this backup'),
      for (final e in data.counts.entries)
        if (e.value > 0) _Line(_tableNames[e.key]!, '${e.value}'),
      heading('Currencies'),
      for (final currency in {for (final w in data.wallets) w.currency})
        _Line(
            currency.isEmpty ? 'No currency' : currency,
            data.wallets
                .where((w) => w.currency == currency)
                .map((w) => w.name)
                .join(', ')),
      if (unsupported.isNotEmpty)
        Text('Hosted budgets support ${currencies.join(', ')}. You can leave '
            'out the other wallets and their transactions after the check.'),
      ...exceptions(),
      buttons([
        FilledButton(
            onPressed: busy ? null : upload,
            child: Text(state == null ? 'Upload and check' : 'Resume')),
        if (uploading)
          OutlinedButton(
              onPressed: pausing ? null : () => setState(() => pausing = true),
              child: Text(pausing ? 'Pausing' : 'Pause')),
        if (state == null)
          TextButton(
              onPressed: busy ? null : choose,
              child: const Text('Choose another file'))
        else
          TextButton(
              onPressed: busy ? null : discard,
              child: const Text('Discard upload')),
      ]),
      const SizedBox(height: 12),
      const Text('The check changes nothing in your hosted budget. If it '
          'stops, choose the same file again to continue.'),
    ];
  }

  // What stays behind, whatever the server says.
  List<Widget> exceptions() {
    final data = backup!;
    return [
      if (data.linked.isNotEmpty) ...[
        heading('Attachments'),
        Text('${_entries(data.linked.length)} with links in the notes. The '
            'links are kept, but the files stay where they are, such as in '
            'your Google Drive. Do not delete them there.'),
        ExpansionTile(
            tilePadding: EdgeInsets.zero,
            title: const Text('Show these entries'),
            children: [
              for (final t in data.linked.take(_shown))
                ListTile(
                    contentPadding: EdgeInsets.zero,
                    title:
                        Text(data.label('transactions', t['transaction_pk'])),
                    subtitle: Text(t['note'])),
              if (data.linked.length > _shown)
                Text('and ${data.linked.length - _shown} more'),
            ]),
      ],
      if (data.settingsLeftOut > 0) ...[
        heading('Preferences'),
        Text('Theme, language and first day of the week move, unless you '
            'already chose them here. The other ${data.settingsLeftOut} '
            'stay in the old app and are not uploaded.'),
      ],
      if (data.counts['scanner_templates']! > 0) ...[
        heading('Email scanners'),
        const Text('They arrive switched off, as drafts.'),
      ],
    ];
  }

  List<Widget> review(ImportReport report) {
    final blocking = report.issues.where((i) => i.blocks).toList();
    final notes = report.issues.where((i) => !i.blocks).toList();
    return [
      Text(
          report.ready
              ? 'Ready to add. Nothing has changed in your hosted budget yet.'
              : 'Some problems must be solved first. Nothing has changed in '
                  'your hosted budget.',
          style: Theme.of(context).textTheme.titleLarge),
      if (blocking.isNotEmpty) ...[
        heading('Problems (${report.errors})'),
        ...groups(blocking),
      ],
      ...balances(report),
      heading('Records'),
      for (final MapEntry(key: table, value: row) in report.tables.entries)
        if (row['expected'] != 0)
          _Line(
              _tableNames[table] ?? table,
              [
                '${row['imported']} of ${row['expected']}',
                if (row['skipped'] != 0) '${row['skipped']} not needed',
                if (row['excluded'] != 0) '${row['excluded']} left out by you',
              ].join(', ')),
      if (notes.isNotEmpty) ...[
        heading('Changes to know about (${report.warnings})'),
        ...groups(notes),
      ],
      if (report.errors + report.warnings > report.issues.length)
        Text('Showing the first ${report.issues.length} of '
            '${report.errors + report.warnings}.'),
      ...exceptions(),
      buttons([
        if (report.ready)
          FilledButton(
              onPressed: busy ? null : addToBudget,
              child: const Text('Add to budget'))
        else
          FilledButton(
              onPressed: busy ? null : check, child: const Text('Check again')),
        TextButton(
            onPressed: busy ? null : discard,
            child: const Text('Discard upload')),
      ]),
    ];
  }

  // Amounts in different currencies are never added together.
  List<Widget> balances(ImportReport report) => [
        for (final currency in {
          for (final w in backup!.wallets) w.currency
        }) ...[
          heading('Balances in ${currency.isEmpty ? 'no currency' : currency}'),
          for (final wallet
              in backup!.wallets.where((w) => w.currency == currency))
            _Balance(wallet, report.balances[wallet.id], matches(wallet)),
        ]
      ];

  // One entry for each reason, with the records it concerns.
  List<Widget> groups(List<ImportIssue> issues) {
    final found = <(String, String), List<ImportIssue>>{};
    for (final i in issues) (found[(i.table, i.code)] ??= []).add(i);
    return [
      for (final MapEntry(key: (table, code), value: group) in found.entries)
        ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text('${_tableNames[table] ?? table}: '
                '${_reasons[code] ?? code}'),
            subtitle: group.first.id.isEmpty ? null : Text(names(group)),
            trailing: group.first.blocks &&
                    group.first.id.isNotEmpty &&
                    code != _walletInUse
                ? TextButton(
                    onPressed: busy ? null : () => leaveOut(group),
                    child: Text('Leave out ${group.length}'))
                : null),
    ];
  }

  String names(List<ImportIssue> group) {
    final ids = {for (final i in group) i.id};
    return [
      for (final id in ids.take(_shown)) backup!.label(group.first.table, id),
      if (ids.length > _shown) 'and ${ids.length - _shown} more'
    ].join(', ');
  }

  List<Widget> finished() => [
        Text('This backup is in your hosted budget.',
            style: Theme.of(context).textTheme.titleLarge),
        const SizedBox(height: 12),
        Text('Added ${localMoment(context, state!.committedAt!)}. Compare a '
            'few wallets with the old app before you stop using it, and keep '
            'the backup file.'),
        ...exceptions(),
        buttons([
          FilledButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Open budget'))
        ]),
      ];
}

const _shown = 10;
String _entries(int count) => count == 1 ? '1 entry' : '$count entries';

class _Line extends StatelessWidget {
  final String label, value;
  const _Line(this.label, this.value);
  @override
  Widget build(BuildContext context) => MergeSemantics(
      child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Row(children: [
            Expanded(child: Text(label)),
            const SizedBox(width: 16),
            Flexible(child: Text(value, textAlign: TextAlign.end)),
          ])));
}

class _Balance extends StatelessWidget {
  final BackupWallet wallet;
  final ({String paid, String upcoming})? result;
  final bool matches;
  const _Balance(this.wallet, this.result, this.matches);

  @override
  Widget build(BuildContext context) {
    final digits = wallet.currency == 'RWF' ? 0 : 2;
    // Show decimals that the currency should not have instead of hiding them.
    String ours(double value) {
      final text = value.toStringAsFixed(2);
      if (digits == 0 && text.endsWith('.00')) return value.toStringAsFixed(0);
      return text;
    }

    String line(String label, double backup, String? hosted) =>
        '$label: ${ours(backup)} in the backup, ${hosted ?? 'nothing'} '
        'after import';
    return ListTile(
        contentPadding: EdgeInsets.zero,
        leading: Icon(matches ? Icons.check_circle : Icons.warning,
            semanticLabel: matches ? 'Matches' : 'Differs',
            color: matches ? null : Theme.of(context).colorScheme.error),
        title: Text(wallet.name),
        subtitle: Text([
          line('Paid', wallet.paid, result?.paid),
          if (wallet.upcoming != 0 ||
              double.parse(result?.upcoming ?? '0') != 0)
            line('Upcoming', wallet.upcoming, result?.upcoming),
        ].join('\n')));
  }
}

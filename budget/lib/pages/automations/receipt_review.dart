import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'common.dart';
import 'follow_up.dart';
import 'format_draft.dart';
import 'format_editor.dart';
import 'rule_tester.dart';

/// How a message was settled, for the inbox to act on.
class SettledReceipt {
  final String state;
  final FollowUp followUp;
  final LearnedPayment? payment;
  const SettledReceipt(this.state, this.followUp, this.payment);
}

/// Settles one message that has not become a transaction.
class ReceiptReview extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final BudgetSnapshot data;
  final String receiptId;
  final Future<void> Function() onExpired;
  const ReceiptReview(
      {super.key,
      required this.api,
      required this.identity,
      required this.data,
      required this.receiptId,
      required this.onExpired});
  @override
  State<ReceiptReview> createState() => _ReceiptReviewState();
}

class _ReceiptReviewState extends State<ReceiptReview> {
  final form = GlobalKey<FormState>();
  final title = TextEditingController(), amount = TextEditingController();
  Json? detail;

  /// The live decision, and the one that filled the form.
  FormatPreview? live, shown;
  List templates = [];
  String? wallet, category, fee, error;
  String occurredAt = '';
  bool income = false, busy = false;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    title.dispose();
    amount.dispose();
    super.dispose();
  }

  String get path => '/api/v1/receipts/${widget.receiptId}';
  String? get message => detail?['message'];
  String? get currency =>
      widget.data.wallets.where((w) => w.id == wallet).firstOrNull?.currency;

  // Run one request and show its failure. True when it succeeded.
  Future<bool> run(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
      return mounted;
    } catch (e) {
      if (!mounted) return false;
      if (e is ApiFailure && e.sessionEnded) {
        await widget.onExpired();
        return false;
      }
      setState(() => error = switch (e) {
            ApiFailure(code: 'not_found') ||
            ApiFailure(code: 'version_conflict') =>
              'This message was already settled. Go back and refresh.',
            ApiFailure(code: 'body_expired') =>
              'The message text is no longer stored.',
            ApiFailure(code: 'needs_correction') =>
              'The formats can no longer read this message. Check it again.',
            ApiFailure(:final message) => message,
            _ => 'The answer could not be read. Try again.',
          });
      return false;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> load() => run(() async {
        final [row, formats] = await Future.wait([
          widget.api.send('GET', path, owner: widget.identity.id),
          widget.api
              .send('GET', '/api/v1/templates', owner: widget.identity.id),
        ]);
        if (!mounted) return;
        setState(() {
          detail = row as Json;
          templates = formats as List;
          live = read(row['preview']);
          fill(live);
        });
      });

  FormatPreview? read(Json? json) =>
      json == null ? null : FormatPreview.fromJson(message ?? '', json);

  void fill(FormatPreview? preview) {
    final found = preview?.proposal;
    shown = preview;
    title.text = found?['title'] ?? '';
    amount.text = (found?['amount'] as String? ?? '').replaceFirst('-', '');
    wallet = found?['wallet_id'] ?? detail!['wallet_id'];
    income = found?['income'] ?? false;
    category = found?['category_id'];
    occurredAt = found?['occurred_at'] ?? detail!['received_at'];
    fee = found?['fee'];
  }

  // Try one saved version, published or not.
  Future<void> retry((String, int) choice) => run(() async {
        final json = await widget.api
            .send('POST', '$path/review', owner: widget.identity.id, body: {
          'action': 'retry_preview',
          'template_id': choice.$1,
          'template_version': choice.$2
        });
        if (mounted) setState(() => fill(read(json as Json)));
      });

  Future<void> teach() async {
    final draft = FormatDraft(timezone: widget.identity.timezone)
      ..sender = detail!['sender']
      ..walletId = detail!['wallet_id']
      ..examples.add(FormatExample(message!, payment: true));
    await Navigator.of(context).push<void>(MaterialPageRoute(
        builder: (_) => FormatEditor(
            api: widget.api,
            identity: widget.identity,
            wallets: widget.data.wallets,
            categories: widget.data.categories,
            formatId: null,
            initial: draft,
            onExpired: widget.onExpired)));
    if (mounted) await load();
  }

  /// Only what differs from the live decision, so that the server can keep
  /// the rest of its own reading.
  Json corrections() {
    final value = {
      'wallet_id': wallet,
      'category_id': category,
      'title': title.text.trim(),
      'occurred_at': occurredAt,
    };
    final money = {
      'amount': (income ? '' : '-') + amount.text.trim(),
      'currency': currency,
      'income': income,
      'fee': fee,
    };
    final found = live?.proposal;
    if (found == null) return {...value, ...money};
    final sameMoney = found['currency'] == currency &&
        found['income'] == income &&
        found['fee'] == fee &&
        Money(found['amount'], currency!).minor ==
            Money(money['amount'] as String, currency!).minor;
    return {
      for (final e in value.entries)
        if (found[e.key] != e.value) e.key: e.value,
      if (!sameMoney) ...money,
    };
  }

  Future<void> settle(Json body,
      [FollowUp followUp = FollowUp.none, LearnedPayment? payment]) async {
    late String state;
    final done = await run(() async {
      final json = await widget.api.send('POST', '$path/review',
          owner: widget.identity.id, body: body) as Json;
      state = field<String>(json, 'state');
    });
    if (done && mounted)
      Navigator.pop(context, SettledReceipt(state, followUp, payment));
  }

  Future<void> save(FollowUp followUp) async {
    if (!form.currentState!.validate()) return;
    final changes = corrections();
    final sample = message;
    await settle(
        changes.isEmpty
            ? {'action': 'approve'}
            : {'action': 'correct', 'corrections': changes},
        followUp,
        LearnedPayment(
            // Contacts match the wording of the message, not a new title.
            title: shown?.values['title'] ?? title.text.trim(),
            contact: shown?.values['contact'],
            walletId: wallet!,
            categoryId: category!,
            income: income,
            amount: Money(amount.text.trim(), currency!),
            fee: fee == null ? null : Money(fee!, currency!),
            templateId: shown?.templateId,
            templateVersion: shown?.templateVersion,
            sample: sample == null
                ? null
                : (SampleMessage()
                  ..walletId = detail!['wallet_id']
                  ..sender = detail!['sender']
                  ..text = sample)));
  }

  Future<void> reject(String reason, String question) async {
    final confirmed = await confirm(context,
        title: question,
        content: 'It leaves the inbox and no transaction is saved. '
            'You cannot undo this.',
        action: 'Remove');
    if (confirmed && mounted)
      await settle({'action': 'reject', 'reason': reason});
  }

  Future<void> duplicate() async {
    final rows = [
      for (final t in widget.data.transactions)
        if (widget.data.imports[t.id] case final source?) (t, source.receiptId)
    ]..sort((a, b) => b.$1.occurredAt.compareTo(a.$1.occurredAt));
    final original = await showDialog<String>(
        context: context,
        builder: (ctx) => SimpleDialog(
                title: const Text('Which payment is this?'),
                children: [
                  if (rows.isEmpty)
                    const Padding(
                        padding: EdgeInsets.symmetric(horizontal: 24),
                        child:
                            Text('No payment was saved from a message yet.')),
                  for (final (t, receipt) in rows.take(50))
                    SimpleDialogOption(
                        onPressed: () => Navigator.pop(ctx, receipt),
                        child: Text('${t.title}\n'
                            '${Money.display(t.amount.minor, t.amount.currency)}'
                            ' · ${localMoment(context, t.timestamp)}')),
                ]));
    if (original != null && mounted)
      await settle(
          {'action': 'mark_duplicate', 'duplicate_of_receipt_id': original});
  }

  Future<void> pickTime() async {
    final now = DateTime.parse(occurredAt).toLocal();
    final day = await showDatePicker(
        context: context,
        initialDate: now,
        firstDate: DateTime(now.year - 5),
        lastDate: DateTime(now.year + 1, 12, 31));
    if (day == null || !mounted) return;
    final time = await showTimePicker(
        context: context, initialTime: TimeOfDay.fromDateTime(now));
    if (time != null && mounted)
      setState(() => occurredAt =
          DateTime(day.year, day.month, day.day, time.hour, time.minute)
              .toUtc()
              .toIso8601String());
  }

  String explain() {
    if (message == null)
      return 'The message text is no longer stored. Enter the payment yourself, '
          'or remove it.';
    final preview = shown;
    if (preview == null) return 'This message could not be read.';
    if (!preview.matched) return describeReview(preview);
    return identical(preview, live)
        ? 'Your formats can read this message now. Check the details and save.'
        : 'Filled in by the version you tried. Check the details and save.';
  }

  List<Widget> fields() => [
        TextFormField(
            controller: title,
            enabled: !busy,
            maxLength: 250,
            decoration:
                const InputDecoration(labelText: 'Title', counterText: ''),
            validator: (v) =>
                (v ?? '').trim().isEmpty ? 'Enter a title' : null),
        ChoiceField<bool>(
            label: 'Type',
            value: income,
            options: const {false: 'Money out', true: 'Money in'},
            onChanged: busy
                ? null
                : (v) => setState(() {
                      if (v != income) category = null;
                      income = v;
                    })),
        ChoiceField<String>(
            label: 'Wallet',
            value: wallet,
            options: {
              for (final w in widget.data.wallets)
                w.id: '${w.name} (${w.currency})'
            },
            onChanged: busy ? null : (v) => setState(() => wallet = v)),
        TextFormField(
            controller: amount,
            enabled: !busy,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: InputDecoration(
                labelText: 'Total',
                helperText: fee != null && !income
                    ? 'Includes a fee of $fee'
                    : income
                        ? null
                        : 'Including any fee'),
            validator: (v) {
              final code = currency;
              if (code == null) return 'Choose a wallet';
              try {
                if (Money((v ?? '').trim(), code).minor > BigInt.zero)
                  return null;
              } on FormatException {/* Show the hint. */}
              return 'Enter a positive amount in $code';
            }),
        ChoiceField<String>(
            label: 'Category',
            value: category,
            options: {
              for (final c in widget.data.categories)
                if (c.income == income) c.id: c.name
            },
            onChanged: busy ? null : (v) => setState(() => category = v)),
        ListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Payment time'),
            subtitle: Text(localMoment(context, occurredAt)),
            trailing: const Icon(Icons.edit_calendar),
            onTap: busy ? null : pickTime),
      ];

  @override
  Widget build(BuildContext context) {
    final row = detail, text = message;
    final versions = {
      for (final Json format in templates)
        for (final Json version in format['versions'])
          (format['id'] as String, version['version'] as int):
              '${format['name']}, version ${version['version']}',
      ('built-in-momo', 1): 'Built-in MoMo format',
    };
    return Scaffold(
        appBar: AppBar(title: const Text('Review message'), actions: [
          IconButton(
              tooltip: 'Check again',
              icon: const Icon(Icons.refresh),
              onPressed: busy ? null : load),
        ]),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 540),
                child: SingleChildScrollView(
                    padding: const EdgeInsets.all(20),
                    child: Form(
                        key: form,
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              if (busy) const LinearProgressIndicator(),
                              if (row != null) ...[
                                Text('From ${row['sender']}, received '
                                    '${localMoment(context, row['received_at'])}'),
                                if (text != null)
                                  Card(
                                      child: Padding(
                                          padding: const EdgeInsets.all(12),
                                          child: SelectableText(text))),
                                Text(explain()),
                                if (text != null)
                                  Wrap(spacing: 8, children: [
                                    PopupMenuButton<(String, int)>(
                                        enabled: !busy,
                                        onSelected: retry,
                                        itemBuilder: (_) => [
                                              for (final e in versions.entries)
                                                PopupMenuItem(
                                                    value: e.key,
                                                    child: Text(e.value))
                                            ],
                                        child: const Padding(
                                            padding: EdgeInsets.all(12),
                                            child: Text('Try a format'))),
                                    TextButton(
                                        onPressed: busy ? null : teach,
                                        child: const Text('Teach a format')),
                                  ]),
                                const SizedBox(height: 12),
                                ...fields(),
                                const SizedBox(height: 12),
                              ],
                              if (error != null)
                                Text(error!,
                                    style: TextStyle(
                                        color: Theme.of(context)
                                            .colorScheme
                                            .error)),
                              if (row != null) ...[
                                SaveChoices(onSave: busy ? null : save),
                                const Divider(height: 32),
                                TextButton(
                                    onPressed: busy ? null : duplicate,
                                    child: const Text('Already recorded')),
                                TextButton(
                                    onPressed: busy
                                        ? null
                                        : () => reject('not_payment',
                                            'Mark as not a payment?'),
                                    child: const Text('Not a payment')),
                                TextButton(
                                    onPressed: busy
                                        ? null
                                        : () => reject('dismissed',
                                            'Dismiss this message?'),
                                    child: const Text('Dismiss')),
                              ],
                            ]))))));
  }
}

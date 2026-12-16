import 'dart:async';
import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'format_draft.dart';

const _colors = {
  'principal': Colors.green,
  'title': Colors.blue,
  'fee': Colors.orange,
  'event_time': Colors.purple,
  'provider_reference': Colors.teal,
  'contact': Colors.pink,
};
const _locales = {
  'en-GB': '1,234.56 and day/month',
  'en-US': '1,234.56 and month/day',
  'fr-FR': '1 234,56 and day/month',
};
const _reasons = {
  'missing_required_field': 'some details were not found',
  'ambiguous_field': 'a detail could be read in more than one way',
  'currency_mismatch': 'the currency does not match the wallet',
  'wallet_mismatch': 'the wallet does not match',
  'no_template': 'the required wording is absent',
  'non_payment': 'it contains wording to ignore',
};
const _missing = {'principal': 'amount', 'event_time': 'date and time'};
const _warnings = {
  'fee_missing': 'No fee found.',
  'event_time_from_receipt': 'No date found, so the arrival time is used.',
  'uncategorized': 'The category needs review.',
  'possible_duplicate': 'This may be a duplicate.',
};

/// Teaches one message format by highlighting text in example messages.
class FormatEditor extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final List<ServerWallet> wallets;
  final List<ServerCategory> categories;

  /// Null for a new format. Otherwise saving adds a version.
  final String? formatId;
  final FormatDraft initial;
  final Future<void> Function() onExpired;
  const FormatEditor(
      {super.key,
      required this.api,
      required this.identity,
      required this.wallets,
      required this.categories,
      required this.formatId,
      required this.initial,
      required this.onExpired});
  @override
  State<FormatEditor> createState() => _FormatEditorState();
}

class _FormatEditorState extends State<FormatEditor> {
  final form = GlobalKey<FormState>();
  late final FormatDraft draft = widget.initial;
  late final String savedName;
  final previews = <FormatExample, FormatPreview>{};
  // The result before the latest change, shown while the two differ.
  final earlier = <FormatExample, FormatPreview>{};
  FormatExample? selectedIn;
  TextSelection? selection;
  Timer? timer;
  int request = 0;
  bool checking = false, saving = false, changed = false;
  String? error, previewError;

  @override
  void initState() {
    super.initState();
    savedName = draft.name;
    draft.walletId ??= widget.wallets.firstOrNull?.id;
    draft.categoryId ??= defaultCategory();
    preview();
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Iterable<ServerCategory> get categories =>
      widget.categories.where((c) => c.income == draft.income);
  String? defaultCategory() =>
      (categories.where((c) => c.name == 'Uncategorized').firstOrNull ??
              categories.firstOrNull)
          ?.id;

  Future<dynamic> send(String method, String path, Json body) =>
      widget.api.send(method, '/api/v1/templates$path',
          owner: widget.identity.id, body: body);

  void change(VoidCallback action) {
    setState(() {
      action();
      changed = true;
      checking = true;
    });
    // A result that arrives now belongs to the older draft.
    request++;
    timer?.cancel();
    timer = Timer(const Duration(milliseconds: 400), preview);
  }

  Future<void> preview() async {
    final current = ++request;
    if (draft.incomplete != null || draft.examples.isEmpty) {
      setState(() {
        previews.clear();
        earlier.clear();
        checking = false;
        previewError = null;
      });
      return;
    }
    setState(() => checking = true);
    final examples = [...draft.examples];
    try {
      final results = await Future.wait([
        for (final example in examples)
          send('POST', '/preview', draft.simulation(example)).then(
              (json) => FormatPreview.fromJson(example.message, json as Json))
      ]);
      if (!mounted || current != request) return;
      setState(() {
        for (final (index, example) in examples.indexed) {
          final old = previews[example];
          if (old != null) earlier[example] = old;
          previews[example] = results[index];
        }
        previewError = null;
        checking = false;
      });
    } catch (e) {
      if (!mounted || current != request) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(() {
        previews.clear();
        previewError = e is ApiFailure
            ? e.message
            : 'The preview could not be read. Try again.';
        checking = false;
      });
    }
  }

  void label(String name) {
    final text = selectedIn!.message;
    final anchor = inferAnchor(name, text, selection!.start, selection!.end);
    if (anchor == null) {
      setState(() => error = 'There is no stable wording around that text. '
          'Select a whole value, without the words beside it.');
      return;
    }
    change(() {
      draft.fields[name] = anchor;
      selection = null;
      error = null;
    });
  }

  void addPhrase(List<String> phrases) {
    final phrase = selection!.textInside(selectedIn!.message).trim();
    if (phrase.isEmpty || phrase.length > 120) {
      setState(() => error = 'Select a word or a short phrase.');
      return;
    }
    change(() {
      if (!phrases.contains(phrase)) phrases.add(phrase);
      selection = null;
      error = null;
    });
  }

  Future<void> addExample() async {
    final example = await showDialog<FormatExample>(
        context: context, builder: (_) => const _ExampleDialog());
    if (example != null && mounted) change(() => draft.examples.add(example));
  }

  Future<void> editAnchor(String name) async {
    final anchor = await showDialog<FieldAnchor>(
        context: context,
        builder: (_) => _AnchorDialog(name, draft.fields[name]!));
    if (anchor != null && mounted) change(() => draft.fields[name] = anchor);
  }

  Future<void> save() async {
    if (saving || !form.currentState!.validate()) return;
    if (draft.incomplete != null) {
      setState(() => error = draft.incomplete);
      return;
    }
    setState(() {
      saving = true;
      error = null;
    });
    // Store the server's spelling of an amount that the user confirmed.
    for (final example in draft.examples) {
      final result = previews[example];
      if (example.payment && result != null && result.passes(example))
        example.amount = result.amount!.replaceFirst('-', '');
    }
    final id = widget.formatId, name = draft.name.trim();
    final body = {
      'definition': draft.definition(),
      'examples': [for (final e in draft.examples) e.toJson(draft.income)],
    };
    try {
      if (id == null) {
        await send('POST', '', {'name': name, ...body});
      } else {
        if (name != savedName) await send('PATCH', '/$id', {'name': name});
        await send('POST', '/$id/versions', body);
      }
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(
          () => error = e is ApiFailure && e.status >= 400 && e.status < 500
              ? e.message
              : 'The result is unconfirmed. Go back and check the list before '
                  'saving again.');
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Future<void> leave() async {
    final discard = await showDialog<bool>(
        context: context,
        builder: (ctx) =>
            AlertDialog(title: const Text('Discard your changes?'), actions: [
              TextButton(
                  onPressed: () => Navigator.pop(ctx, false),
                  child: const Text('Keep editing')),
              FilledButton(
                  onPressed: () => Navigator.pop(ctx, true),
                  child: const Text('Discard')),
            ]));
    if (discard == true && mounted) Navigator.pop(context);
  }

  // ---- Examples

  String describe(FormatPreview result) {
    if (!result.matched) {
      final missing =
          result.missing.map((name) => _missing[name] ?? name).join(', ');
      final reason = _reasons[result.reason] ?? 'it is unclear';
      return '${result.status == 'rejected' ? 'Ignored' : 'Sent to review'}: '
          '$reason${missing.isEmpty ? '' : ' ($missing)'}.';
    }
    final time = DateTime.parse(result.occurredAt!).toLocal();
    final dates = MaterialLocalizations.of(context);
    return [
      '${result.amount} ${result.currency} · ${result.title}',
      '${dates.formatMediumDate(time)}, '
          '${dates.formatTimeOfDay(TimeOfDay.fromDateTime(time))}',
      if (result.fee != null) 'Fee ${result.fee} ${result.currency}',
      ...result.warnings.map((w) => _warnings[w] ?? w),
    ].join('\n');
  }

  List<TextSpan> highlight(String message, FormatPreview? result) {
    final spans = (result?.spans.entries.toList() ?? [])
      ..sort((a, b) => a.value.start - b.value.start);
    final parts = <TextSpan>[];
    var at = 0;
    for (final MapEntry(key: name, value: span) in spans) {
      // Wrong anchors can make fields overlap. Keep the first one readable.
      if (span.start < at) continue;
      parts
        ..add(TextSpan(text: message.substring(at, span.start)))
        ..add(TextSpan(
            text: message.substring(span.start, span.end),
            style: TextStyle(
                backgroundColor: _colors[name]?.withValues(alpha: 0.3))));
      at = span.end;
    }
    return parts..add(TextSpan(text: message.substring(at)));
  }

  Widget amounts(FormatExample example, FormatPreview? result) {
    String use(MoneyCandidate money) {
      for (final name in ['principal', 'fee'])
        if (result?.spans[name]?.overlaps(money) ?? false)
          return formatFields[name]!;
      return money.balance ? 'Balance, not used' : 'Not used';
    }

    return Wrap(spacing: 12, runSpacing: 4, children: [
      for (final money
          in moneyCandidates(example.message, draft.currencyAliases.keys))
        Text('${money.text}: ${use(money)}',
            style: Theme.of(context).textTheme.bodySmall),
    ]);
  }

  Widget exampleCard(int index, FormatExample example) {
    final colors = Theme.of(context).colorScheme;
    final result = previews[example], before = earlier[example];
    final passes = result?.passes(example);
    final text = result == null ? null : describe(result);
    return Card(
        key: ObjectKey(example),
        child: Padding(
            padding: const EdgeInsets.all(12),
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(
                    child: Text(
                        'Example ${index + 1}: '
                        '${example.payment ? 'payment' : 'not a payment'}',
                        style: Theme.of(context).textTheme.titleSmall)),
                if (passes != null)
                  Icon(passes ? Icons.check_circle : Icons.error,
                      semanticLabel: passes ? 'Passes' : 'Fails',
                      color: passes ? Colors.green : colors.error),
                IconButton(
                    tooltip: 'Remove example ${index + 1}',
                    icon: const Icon(Icons.close),
                    onPressed: saving
                        ? null
                        : () => change(() {
                              draft.examples.remove(example);
                              previews.remove(example);
                              earlier.remove(example);
                              if (selectedIn == example) selection = null;
                            })),
              ]),
              SelectableText.rich(
                  TextSpan(children: highlight(example.message, result)),
                  onSelectionChanged: (value, _) {
                // Tapping a label can clear the highlight, so keep the last one.
                if (!value.isCollapsed)
                  setState(() {
                    selectedIn = example;
                    selection = value;
                  });
              }),
              const SizedBox(height: 8),
              amounts(example, result),
              if (selectedIn == example && selection != null) labels(example),
              if (example.payment)
                TextFormField(
                    initialValue: example.amount,
                    enabled: !saving,
                    keyboardType:
                        const TextInputType.numberWithOptions(decimal: true),
                    decoration: InputDecoration(
                        labelText: 'Expected amount for example ${index + 1}',
                        hintText: '2500 or 12.50'),
                    onChanged: (value) => setState(() {
                          example.amount = value.trim();
                          changed = true;
                        }),
                    validator: (value) => RegExp(r'^\d{1,18}(\.\d{1,2})?$')
                            .hasMatch((value ?? '').trim())
                        ? null
                        : 'Use digits only, such as 2500 or 12.50'),
              if (text != null) ...[
                const SizedBox(height: 8),
                Text(text,
                    style: passes! ? null : TextStyle(color: colors.error)),
                if (before != null && describe(before) != text)
                  Text('Before this change: ${describe(before)}',
                      style: Theme.of(context).textTheme.bodySmall),
              ],
            ])));
  }

  Widget labels(FormatExample example) {
    final text = selection!.textInside(example.message);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('“$text” is the:'),
      Wrap(spacing: 8, children: [
        if (example.payment) ...[
          for (final MapEntry(key: name, value: title) in formatFields.entries)
            ActionChip(
                avatar: CircleAvatar(backgroundColor: _colors[name]),
                label: Text(title),
                onPressed: saving ? null : () => label(name)),
          ActionChip(
              label: const Text('Required wording'),
              onPressed:
                  saving ? null : () => addPhrase(draft.requiredPhrases)),
        ],
        ActionChip(
            label: const Text('Wording to ignore'),
            onPressed: saving ? null : () => addPhrase(draft.excludedPhrases)),
      ]),
    ]);
  }

  // ---- What the format has learned

  Widget phrases(String title, List<String> values) =>
      Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title),
        Wrap(spacing: 8, children: [
          if (values.isEmpty) const Text('None'),
          for (final value in values)
            InputChip(
                label: Text(value),
                onDeleted:
                    saving ? null : () => change(() => values.remove(value))),
        ]),
        const SizedBox(height: 12),
      ]);

  Widget fieldTile(String name, FieldAnchor anchor) {
    final title = formatFields[name]!.toLowerCase();
    return ListTile(
        contentPadding: EdgeInsets.zero,
        leading: CircleAvatar(radius: 8, backgroundColor: _colors[name]),
        title: Text(formatFields[name]!),
        subtitle: Text([
          if (anchor.after != null)
            'after “${anchor.after}”'
                '${anchor.occurrence > 1 ? ' (match ${anchor.occurrence})' : ''}',
          if (anchor.before != null) 'before “${anchor.before}”',
          if (!anchor.required) 'optional',
        ].join(', ')),
        trailing: Row(mainAxisSize: MainAxisSize.min, children: [
          IconButton(
              tooltip: 'Edit $title wording',
              icon: const Icon(Icons.tune),
              onPressed: saving ? null : () => editAnchor(name)),
          IconButton(
              tooltip: 'Remove $title',
              icon: const Icon(Icons.close),
              onPressed: saving
                  ? null
                  : () => change(() => draft.fields.remove(name))),
        ]));
  }

  // ---- Settings

  Widget input(String label, String value, ValueChanged<String> onChanged,
          {int maxLength = 80, String? helper}) =>
      TextFormField(
          initialValue: value,
          enabled: !saving,
          maxLength: maxLength,
          decoration: InputDecoration(
              labelText: label,
              helperText: helper,
              helperMaxLines: 3,
              counterText: ''),
          onChanged: (v) => change(() => onChanged(v)),
          validator: (v) => (v ?? '').trim().isEmpty ? 'Required' : null);

  Widget choice<T>(String label, T? value, Map<T, String> options,
          ValueChanged<T> onChanged) =>
      DropdownButtonFormField<T>(
          // Rebuild when another choice changes the options.
          key: ValueKey((label, options.keys.join(' '))),
          initialValue: options.containsKey(value) ? value : null,
          isExpanded: true,
          decoration: InputDecoration(labelText: label),
          items: [
            for (final e in options.entries)
              DropdownMenuItem(
                  value: e.key,
                  child: Text(e.value, overflow: TextOverflow.ellipsis))
          ],
          onChanged: saving ? null : (v) => change(() => onChanged(v as T)),
          validator: (v) => v == null ? 'Required' : null);

  List<Widget> settings() => [
        input('Format name', draft.name, (v) => draft.name = v, maxLength: 120),
        input('Provider', draft.provider, (v) => draft.provider = v,
            helper: 'Who sends the payment, such as Kenya Mobile'),
        input('Message sender', draft.sender, (v) => draft.sender = v,
            helper: 'Exactly as you entered it for the device'),
        choice<bool>('Message type', draft.income,
            const {false: 'Money out', true: 'Money in'}, (v) {
          draft.income = v;
          draft.categoryId = defaultCategory();
        }),
        choice<String>(
            'Wallet',
            draft.walletId,
            {for (final w in widget.wallets) w.id: '${w.name} (${w.currency})'},
            (v) => draft.walletId = v),
        choice<String>(
            'Category',
            draft.categoryId,
            {for (final c in categories) c.id: c.name},
            (v) => draft.categoryId = v),
        choice<String>(
            'Numbers and dates',
            draft.locale,
            {
              ..._locales,
              if (!_locales.containsKey(draft.locale))
                draft.locale: draft.locale
            },
            (v) => draft.locale = v),
        choice<String>(
            'Time zone',
            draft.timezone,
            {
              for (final zone in {
                'Africa/Kigali',
                'Africa/Nairobi',
                'UTC',
                widget.identity.timezone,
                draft.timezone
              })
                zone: zone
            },
            (v) => draft.timezone = v),
        TextFormField(
            initialValue: '${draft.priority}',
            enabled: !saving,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(
                labelText: 'Order',
                helperMaxLines: 3,
                helperText: 'The lowest number wins when several formats fit. '
                    'Equal numbers go to review.'),
            onChanged: (v) {
              final order = int.tryParse(v);
              if (order != null) change(() => draft.priority = order);
            },
            validator: (v) {
              final order = int.tryParse(v ?? '');
              return order == null || order < 0 || order > 1000000
                  ? 'Use a number from 0 to 1000000'
                  : null;
            }),
      ];

  @override
  Widget build(BuildContext context) {
    final titles = Theme.of(context).textTheme.titleMedium;
    final alert = TextStyle(color: Theme.of(context).colorScheme.error);
    final failing =
        draft.examples.where((e) => previews[e]?.passes(e) == false).length;
    return PopScope(
        canPop: !changed,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && !saving) leave();
        },
        child: Scaffold(
            appBar: AppBar(
                title: Text(
                    widget.formatId == null ? 'Add format' : 'Edit format')),
            body: Center(
                child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 640),
                    child: Form(
                        key: form,
                        // Validation needs every field, so do not build lazily.
                        child: SingleChildScrollView(
                            padding: const EdgeInsets.all(20),
                            child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  ...settings(),
                                  const SizedBox(height: 24),
                                  Text('Examples', style: titles),
                                  const Text(
                                      'Paste a payment message, then select its '
                                      'amount, title and other details. Add a '
                                      'failed payment too, so it is ignored. '
                                      'Examples are stored with the format, so '
                                      'replace private details first.'),
                                  for (final (index, example)
                                      in draft.examples.indexed)
                                    exampleCard(index, example),
                                  Align(
                                      alignment: Alignment.centerLeft,
                                      child: TextButton.icon(
                                          onPressed: saving ||
                                                  draft.examples.length >= 20
                                              ? null
                                              : addExample,
                                          icon: const Icon(Icons.add),
                                          label: const Text('Add example'))),
                                  if (checking) const LinearProgressIndicator(),
                                  if (previewError != null)
                                    Text(previewError!, style: alert),
                                  const SizedBox(height: 16),
                                  Text('Learned details', style: titles),
                                  if (draft.fields.isEmpty)
                                    const Text('Nothing highlighted yet.'),
                                  for (final e in draft.fields.entries)
                                    fieldTile(e.key, e.value),
                                  const SizedBox(height: 12),
                                  phrases('A message must contain',
                                      draft.requiredPhrases),
                                  phrases('Ignore a message that contains',
                                      draft.excludedPhrases),
                                  if (failing > 0)
                                    Text(
                                        '${failing == 1 ? '1 example fails' : '$failing examples fail'}. '
                                        'You can save a draft, but not publish it.',
                                        style: alert),
                                  if (error != null) Text(error!, style: alert),
                                  const SizedBox(height: 12),
                                  FilledButton(
                                      onPressed:
                                          saving || checking ? null : save,
                                      child: Text(
                                          saving ? 'Saving…' : 'Save draft')),
                                ])))))));
  }
}

class _ExampleDialog extends StatefulWidget {
  const _ExampleDialog();
  @override
  State<_ExampleDialog> createState() => _ExampleDialogState();
}

class _ExampleDialogState extends State<_ExampleDialog> {
  final text = TextEditingController();
  bool payment = true;

  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
          scrollable: true,
          title: const Text('Add example'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            TextField(
                controller: text,
                autofocus: true,
                minLines: 3,
                maxLines: 8,
                maxLength: 2048,
                decoration: const InputDecoration(labelText: 'Message')),
            SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('This is a completed payment'),
                value: payment,
                onChanged: (value) => setState(() => payment = value)),
          ]),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Cancel')),
            FilledButton(
                onPressed: () {
                  if (text.text.trim().isNotEmpty)
                    Navigator.pop(
                        context, FormatExample(text.text, payment: payment));
                },
                child: const Text('Add')),
          ]);
}

class _AnchorDialog extends StatefulWidget {
  final String name;
  final FieldAnchor anchor;
  const _AnchorDialog(this.name, this.anchor);
  @override
  State<_AnchorDialog> createState() => _AnchorDialogState();
}

class _AnchorDialogState extends State<_AnchorDialog> {
  final form = GlobalKey<FormState>();
  late final after = TextEditingController(text: widget.anchor.after),
      before = TextEditingController(text: widget.anchor.before),
      occurrence = TextEditingController(text: '${widget.anchor.occurrence}');
  late bool required = widget.anchor.required;

  // The server needs both of these to save a payment.
  bool get fixed => widget.name == 'principal' || widget.name == 'title';

  @override
  void dispose() {
    after.dispose();
    before.dispose();
    occurrence.dispose();
    super.dispose();
  }

  void submit() {
    if (!form.currentState!.validate()) return;
    Navigator.pop(
        context,
        FieldAnchor(
            after: after.text.isEmpty ? null : after.text,
            before: before.text.isEmpty ? null : before.text,
            occurrence: int.parse(occurrence.text),
            required: required));
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
          scrollable: true,
          title: Text('${formatFields[widget.name]} wording'),
          content: Form(
              key: form,
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                const Text(
                    'Spaces count. Leave one side empty to read from the '
                    'start or to the end of the message.'),
                TextFormField(
                    controller: after,
                    maxLength: 120,
                    decoration:
                        const InputDecoration(labelText: 'Text before it'),
                    validator: (_) => after.text.isEmpty && before.text.isEmpty
                        ? 'Enter the text on at least one side'
                        : null),
                TextFormField(
                    controller: before,
                    maxLength: 120,
                    decoration:
                        const InputDecoration(labelText: 'Text after it')),
                TextFormField(
                    controller: occurrence,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(
                        labelText: 'Use match number',
                        helperText: 'When the text before it repeats'),
                    validator: (v) {
                      final n = int.tryParse(v ?? '');
                      return n == null || n < 1 || n > 20
                          ? 'Use a number from 1 to 20'
                          : null;
                    }),
                if (!fixed)
                  SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: const Text('Review the message if it is missing'),
                      value: required,
                      onChanged: (value) => setState(() => required = value)),
              ])),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Cancel')),
            FilledButton(onPressed: submit, child: const Text('Apply')),
          ]);
}

import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'common.dart';
import 'format_draft.dart';
import 'rule_draft.dart';

/// A message typed for a test. It is kept only while the rules page is open.
class SampleMessage {
  String? walletId;
  String sender = '', text = '';
}

/// Shows which contact or rule would choose the category, and why.
class RuleTester extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final RuleNames names;
  final SampleMessage sample;

  /// The rules to test, including unsaved edits.
  final List<SmsRule> rules;
  final Future<void> Function() onExpired;
  const RuleTester(
      {super.key,
      required this.api,
      required this.identity,
      required this.names,
      required this.sample,
      required this.rules,
      required this.onExpired});
  @override
  State<RuleTester> createState() => _RuleTesterState();
}

class _RuleTesterState extends State<RuleTester> {
  Timer? timer;
  int request = 0;
  FormatPreview? result;
  String? error;
  late String tested;

  // Everything outside the sample that can change the decision.
  String get basis => jsonEncode([
        for (final rule in widget.rules) rule.toDefinition(),
        for (final contact in widget.names.contacts) contact.toJson(),
      ]);

  @override
  void initState() {
    super.initState();
    tested = basis;
    run();
  }

  @override
  void didUpdateWidget(RuleTester old) {
    super.didUpdateWidget(old);
    if (basis != tested) schedule();
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  void schedule() {
    tested = basis;
    // A result that arrives now belongs to the older input.
    request++;
    result = null;
    timer?.cancel();
    timer = Timer(const Duration(milliseconds: 400), run);
  }

  Future<void> run() async {
    final sample = widget.sample, current = ++request;
    if (sample.walletId == null ||
        sample.sender.trim().isEmpty ||
        sample.text.trim().isEmpty) {
      setState(() => result = error = null);
      return;
    }
    try {
      final json = await widget.api.send('POST', '/api/v1/rules/simulate',
          owner: widget.identity.id,
          body: {
            'wallet_id': sample.walletId,
            'sender': sample.sender.trim(),
            'received_at': DateTime.now().toUtc().toIso8601String(),
            'message': sample.text,
            'rules': [for (final rule in widget.rules) rule.toDefinition()],
          });
      if (!mounted || current != request) return;
      setState(() {
        result = FormatPreview.fromJson(sample.text, json as Json);
        error = null;
      });
    } catch (e) {
      if (!mounted || current != request) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(() {
        result = null;
        error = e is ApiFailure ? e.message : 'The test could not be read.';
      });
    }
  }

  String explain(FormatPreview result) {
    if (!result.matched) return describeReview(result);
    final names = widget.names, reason = result.decision!;
    final category = names.category(reason['category_id']);
    final rule = widget.rules
        .where((r) => (r.id ?? 'draft') == reason['rule_id'])
        .firstOrNull;
    return [
      '${result.amount} ${result.currency} · ${result.title} → $category',
      switch (reason['strategy']) {
        'contact' =>
          '${names.contact(reason['contact_id'])?.name ?? 'This contact'} '
              'always uses this category, before any rule.',
        'rule' => 'The rule “${rule?.name.trim()}” fits:',
        'template_default' =>
          'No contact or rule fits, so the category of the format is used.',
        _ => 'No contact, rule or format names a category.',
      },
      for (final Json item in reason['condition_results'])
        if (rule != null)
          '• ${names.condition(rule.conditions[item['condition_index']])}: '
              '${observed(rule.conditions[item['condition_index']], item['observed'])}',
      ...result.warnings.map((w) => previewWarnings[w] ?? w),
    ].join('\n');
  }

  // The server reports ids, which mean nothing to the user.
  String observed(Json condition, String? value) => switch (condition['type']) {
        'contact' => widget.names.contact(value)?.name ?? 'unknown',
        'wallet' => widget.names.wallet(value),
        'weekday' => weekdays[value] ?? 'unknown',
        _ => value ?? 'unknown',
      };

  @override
  Widget build(BuildContext context) {
    final sample = widget.sample;
    return Card(
        child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('Test a message',
                      style: Theme.of(context).textTheme.titleMedium),
                  const Text('Nothing here is saved.'),
                  ChoiceField<String>(
                      label: 'Test wallet',
                      value: sample.walletId,
                      options: {
                        for (final w in widget.names.wallets)
                          w.id: '${w.name} (${w.currency})'
                      },
                      onChanged: (v) => setState(() {
                            sample.walletId = v;
                            schedule();
                          })),
                  TextFormField(
                      initialValue: sample.sender,
                      maxLength: 80,
                      decoration: const InputDecoration(
                          labelText: 'Test sender', counterText: ''),
                      onChanged: (v) => setState(() {
                            sample.sender = v;
                            schedule();
                          })),
                  TextFormField(
                      initialValue: sample.text,
                      minLines: 2,
                      maxLines: 6,
                      maxLength: 2048,
                      decoration: const InputDecoration(
                          labelText: 'Test message', counterText: ''),
                      onChanged: (v) => setState(() {
                            sample.text = v;
                            schedule();
                          })),
                  const SizedBox(height: 8),
                  if (result != null) Text(explain(result!)),
                  if (error != null)
                    Text(error!,
                        style: TextStyle(
                            color: Theme.of(context).colorScheme.error)),
                ])));
  }
}

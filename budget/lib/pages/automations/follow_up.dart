import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'contact_editor.dart';
import 'rule_draft.dart';
import 'rule_editor.dart';
import 'rule_tester.dart';

/// What to change for later payments after one payment got a category.
enum FollowUp { none, contact, rule }

/// Saves one payment, and can then open a form for later ones.
class SaveChoices extends StatelessWidget {
  /// Null disables the buttons.
  final ValueChanged<FollowUp>? onSave;
  const SaveChoices({super.key, required this.onSave});

  @override
  Widget build(BuildContext context) {
    VoidCallback? press(FollowUp choice) =>
        onSave == null ? null : () => onSave!(choice);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      FilledButton(
          onPressed: press(FollowUp.none),
          child: const Text('Save this payment only')),
      const SizedBox(height: 8),
      OutlinedButton(
          onPressed: press(FollowUp.contact),
          child: const Text('Save and set up this contact')),
      OutlinedButton(
          onPressed: press(FollowUp.rule),
          child: const Text('Save and create a rule')),
      const Text('The last two open a form next. Later payments change only '
          'after you save that form.'),
    ]);
  }
}

/// The saved payment that a new contact or rule starts from.
class LearnedPayment {
  final String title, walletId, categoryId;
  final bool income;

  /// The recorded total. An expense includes its fee.
  final Money amount;
  final Money? fee;

  /// The contact text from the message, when the format reads it.
  final String? contact;

  /// The format that read the message: its id and version, or its label.
  final String? templateId, templateLabel;
  final int? templateVersion;
  final SampleMessage? sample;
  const LearnedPayment(
      {required this.title,
      required this.walletId,
      required this.categoryId,
      required this.income,
      required this.amount,
      this.fee,
      this.contact,
      this.templateId,
      this.templateVersion,
      this.templateLabel,
      this.sample});

  // Rules compare the payment before its fee.
  String get principal {
    final total = amount.minor.abs();
    final paid = income ? total : total - (fee?.minor ?? BigInt.zero);
    if (amount.currency == 'RWF') return '$paid';
    final digits = '$paid'.padLeft(3, '0');
    final at = digits.length - 2;
    return '${digits.substring(0, at)}.${digits.substring(at)}';
  }

  Json? _version(List templates) {
    for (final Json template in templates)
      for (final Json version in template['versions'])
        if (templateId == null
            ? '${template['name']} v${version['version']}' == templateLabel
            : template['id'] == templateId &&
                version['version'] == templateVersion) return version;
    return null;
  }
}

/// Opens a prefilled contact or rule form. Nothing is saved until the user
/// saves that form.
Future<void> openFollowUp(
    BuildContext context, FollowUp choice, LearnedPayment payment,
    {required BudgetApi api,
    required ServerIdentity identity,
    required List<ServerWallet> wallets,
    required List<ServerCategory> categories,
    required Future<void> Function() onExpired}) async {
  if (choice == FollowUp.none) return;
  late final List contactRows, ruleRows, templates;
  try {
    Future<List> read(String path) async =>
        await api.send('GET', '/api/v1/$path', owner: identity.id) as List;
    [contactRows, ruleRows, templates] =
        await Future.wait([read('contacts'), read('rules'), read('templates')]);
  } catch (e) {
    if (!context.mounted) return;
    if (e is ApiFailure && e.sessionEnded) return onExpired();
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('The payment is saved, but the form could not open. '
            'Use Category rules instead.')));
    return;
  }
  if (!context.mounted) return;

  final contacts = [
    for (final row in contactRows) SmsContact.fromJson(row as Json)
  ];
  final version = payment._version(templates);
  final builtIn = payment.templateId == 'built-in-momo' ||
      payment.templateLabel == 'momo-payment-v1';
  final provider = builtIn ? 'momo' : version?['provider'] as String? ?? '';
  // A format that reads a contact ID matches contacts by it, not by title.
  final byId =
      (version?['fields'] as List? ?? []).any((f) => f['field'] == 'contact');
  final identifier = payment.contact ?? (byId ? '' : payment.title);
  String key(String text) =>
      text.trim().replaceAll(RegExp(r'\s+'), ' ').toLowerCase();
  final known = contacts
      .where((c) => c.aliases.any((a) =>
          key(a.provider) == key(provider) && key(a.value) == key(identifier)))
      .firstOrNull;

  final Widget form;
  if (choice == FollowUp.contact) {
    final contact = known ??
        (SmsContact()
          ..name = payment.title
          ..aliases.single.provider = provider
          ..aliases.single.value = identifier);
    payment.income
        ? contact.incomeCategoryId = payment.categoryId
        : contact.expenseCategoryId = payment.categoryId;
    form = ContactEditor(
        api: api,
        identity: identity,
        categories: categories,
        contact: contact,
        onExpired: onExpired);
  } else {
    final rules = [for (final row in ruleRows) SmsRule.fromJson(row as Json)];
    form = RuleEditor(
        api: api,
        identity: identity,
        names: RuleNames(wallets, categories, contacts),
        rules: rules,
        rule: SmsRule.last(rules)
          ..name = payment.title
          ..income = payment.income
          ..categoryId = payment.categoryId
          ..conditions.addAll([
            if (known != null) {'type': 'contact', 'contact_id': known.id},
            {
              'type': 'amount',
              'currency': payment.amount.currency,
              'minimum': payment.principal,
              'maximum': payment.principal
            },
          ]),
        sample:
            payment.sample ?? (SampleMessage()..walletId = payment.walletId),
        onExpired: onExpired);
  }
  await Navigator.of(context)
      .push<void>(MaterialPageRoute(builder: (_) => form));
}

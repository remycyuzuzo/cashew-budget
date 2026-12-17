import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'common.dart';

const _receiptLabels = {
  'accepted': 'waiting to be processed',
  'processing': 'being processed',
  'posted': 'saved as a transaction',
  'needs_review': 'needs review',
  'duplicate': 'already recorded',
  'rejected': 'dismissed',
  'failed': 'could not be processed',
};

const deviceStaleAfter = Duration(hours: 24);

// Null until the phone has connected once.
String? deviceSeenLabel(SmsDevice device, DateTime now) {
  final seen = device.lastSeenAt;
  if (seen == null) return null;
  final age = now.difference(seen);
  String ago(int count, String unit) =>
      '$count $unit${count == 1 ? '' : 's'} ago';
  final when = age.inMinutes < 1
      ? 'just now'
      : age.inHours < 1
          ? ago(age.inMinutes, 'minute')
          : age.inDays < 1
              ? ago(age.inHours, 'hour')
              : ago(age.inDays, 'day');
  final pending = device.pendingCount;
  return 'Last seen $when${pending == null ? '' : ' · $pending pending'}';
}

bool deviceIsStale(SmsDevice device, DateTime now) {
  final seen = device.lastSeenAt;
  return device.active &&
      seen != null &&
      now.difference(seen) > deviceStaleAfter;
}

class DevicesPage extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final List<ServerWallet> wallets;
  final Future<void> Function() onExpired;
  const DevicesPage(
      {super.key,
      required this.api,
      required this.identity,
      required this.wallets,
      required this.onExpired});
  @override
  State<DevicesPage> createState() => _DevicesPageState();
}

class _DevicesPageState extends State<DevicesPage> {
  List<SmsDevice>? devices;
  bool busy = false;
  String? error;

  @override
  void initState() {
    super.initState();
    run(() async {});
  }

  // Run one change, then show what the server now holds.
  Future<void> run(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
      final latest = await widget.api.devices(widget.identity.id);
      if (mounted) setState(() => devices = latest);
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      setState(() => error =
          e is ApiFailure ? e.message : 'Could not read the device list.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> add() async {
    final issued = await Navigator.of(context).push<IssuedDevice>(
        MaterialPageRoute(
            builder: (_) => _AddDevice(
                api: widget.api,
                identity: widget.identity,
                wallets: widget.wallets)));
    if (!mounted) return;
    if (issued != null)
      await showDialog<void>(
          context: context,
          barrierDismissible: false,
          builder: (_) => _TokenDialog(issued));
    // Also refresh after a cancelled attempt: an unconfirmed request may have
    // created a device that should be revoked.
    if (mounted) await run(() async {});
  }

  Future<void> revoke(SmsDevice device) async {
    final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
                title: Text('Revoke ${device.name}?'),
                content: const Text(
                    'Its Shortcut stops working immediately. Saved transactions stay.'),
                actions: [
                  TextButton(
                      onPressed: () => Navigator.pop(ctx, false),
                      child: const Text('Cancel')),
                  FilledButton(
                      onPressed: () => Navigator.pop(ctx, true),
                      child: const Text('Revoke')),
                ]));
    if (confirmed == true && mounted)
      await run(() => widget.api.revokeDevice(widget.identity.id, device.id));
  }

  String describe(SmsDevice device) {
    final dates = MaterialLocalizations.of(context);
    final wallet =
        widget.wallets.where((w) => w.id == device.walletId).firstOrNull;
    final last = device.lastReceiptAt;
    final seen = deviceSeenLabel(device, DateTime.now());
    return [
      '${device.source} → ${wallet?.name ?? 'Deleted wallet'}',
      device.active
          ? 'Expires ${dates.formatCompactDate(device.expiresAt.toLocal())}'
          : device.status == 'revoked'
              ? 'Revoked'
              : 'Expired',
      last == null
          ? 'No messages received yet'
          : 'Last message ${dates.formatCompactDate(last.toLocal())}: '
              '${_receiptLabels[device.lastReceiptState] ?? device.lastReceiptState}',
      if (seen != null) seen,
    ].join('\n');
  }

  @override
  Widget build(BuildContext context) {
    final rows = devices;
    return Scaffold(
        appBar: AppBar(title: const Text('SMS devices'), actions: [
          IconButton(
              tooltip: 'Refresh devices',
              icon: const Icon(Icons.refresh),
              onPressed: busy ? null : () => run(() async {})),
        ]),
        floatingActionButton: widget.wallets.isEmpty
            ? null
            : FloatingActionButton.extended(
                onPressed: busy ? null : add,
                icon: const Icon(Icons.add),
                label: const Text('Device')),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 780),
                child: ListView(
                    padding: const EdgeInsets.fromLTRB(20, 12, 20, 96),
                    children: [
                      const Text(
                          'A device lets an iPhone Shortcut submit payment messages. '
                          'It cannot read or change your budget.'),
                      const SizedBox(height: 12),
                      if (busy) const LinearProgressIndicator(),
                      if (error != null) ErrorNote(error!),
                      if (rows != null && rows.isEmpty)
                        const Padding(
                            padding: EdgeInsets.symmetric(vertical: 20),
                            child: Text('No devices yet.')),
                      for (final device in rows ?? <SmsDevice>[])
                        Card(
                            child: ListTile(
                                leading: Icon(device.active
                                    ? Icons.phone_iphone
                                    : Icons.phonelink_erase),
                                title: Text(device.name),
                                subtitle: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(describe(device)),
                                      // A quiet day looks the same as a phone
                                      // that stopped sending.
                                      if (deviceIsStale(device, DateTime.now()))
                                        Text(
                                            'No contact for over ${deviceStaleAfter.inHours} hours. If you have '
                                            'made a payment since, run Send '
                                            'pending on the iPhone.',
                                            style: TextStyle(
                                                color: Theme.of(context)
                                                    .colorScheme
                                                    .error)),
                                    ]),
                                isThreeLine: true,
                                trailing: device.active
                                    ? TextButton(
                                        onPressed:
                                            busy ? null : () => revoke(device),
                                        child: const Text('Revoke'))
                                    : null)),
                    ]))));
  }
}

class _AddDevice extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final List<ServerWallet> wallets;
  const _AddDevice(
      {required this.api, required this.identity, required this.wallets});
  @override
  State<_AddDevice> createState() => _AddDeviceState();
}

class _AddDeviceState extends State<_AddDevice> {
  final form = GlobalKey<FormState>();
  final name = TextEditingController(),
      source = TextEditingController(),
      password = TextEditingController();
  late String? wallet = widget.wallets.firstOrNull?.id;
  int days = 90;
  bool saving = false, confirmIdentity = false, remember = false;
  String? error;

  @override
  void dispose() {
    name.dispose();
    source.dispose();
    password.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (saving || !form.currentState!.validate()) return;
    setState(() {
      saving = true;
      error = null;
    });
    try {
      if (confirmIdentity) {
        await widget.api.signIn(widget.identity.email, password.text, remember);
        password.clear();
      }
      final issued = await widget.api.issueDevice(widget.identity.id, {
        'name': name.text.trim(),
        'source': source.text.trim(),
        'wallet_id': wallet,
        'expires_in_days': days,
      });
      if (mounted) Navigator.pop(context, issued);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        if (e is ApiFailure && e.sessionEnded) {
          error = confirmIdentity
              ? 'Check your password.'
              : 'For your security, confirm your password to add a device.';
          confirmIdentity = true;
        } else if (e is ApiFailure && e.status >= 400 && e.status < 500) {
          error = e.message;
        } else {
          // The token cannot be fetched again, so never retry silently.
          error = 'The result is unconfirmed. Go back and revoke any new '
              'device in the list before adding it again.';
        }
      });
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  String? required(String? value, String message) =>
      (value ?? '').trim().isEmpty ? message : null;

  @override
  Widget build(BuildContext context) => Scaffold(
      appBar: AppBar(title: const Text('Add device')),
      body: Center(
          child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 540),
              child: Form(
                  key: form,
                  child: ListView(padding: const EdgeInsets.all(20), children: [
                    TextFormField(
                        controller: name,
                        enabled: !saving,
                        maxLength: 120,
                        decoration: const InputDecoration(
                            labelText: 'Device name', hintText: 'My iPhone'),
                        validator: (v) => required(v, 'Enter a name')),
                    TextFormField(
                        controller: source,
                        enabled: !saving,
                        maxLength: 80,
                        decoration: const InputDecoration(
                            labelText: 'Message sender',
                            helperText:
                                'Exactly as it appears in Messages, such as MoMo'),
                        validator: (v) => required(v, 'Enter the sender')),
                    DropdownButtonFormField<String>(
                        value: wallet,
                        decoration: const InputDecoration(labelText: 'Wallet'),
                        items: [
                          for (final w in widget.wallets)
                            DropdownMenuItem(
                                value: w.id,
                                child: Text('${w.name} (${w.currency})'))
                        ],
                        onChanged:
                            saving ? null : (v) => setState(() => wallet = v)),
                    DropdownButtonFormField<int>(
                        value: days,
                        decoration:
                            const InputDecoration(labelText: 'Expires after'),
                        items: const [
                          DropdownMenuItem(value: 30, child: Text('30 days')),
                          DropdownMenuItem(value: 90, child: Text('90 days')),
                          DropdownMenuItem(value: 365, child: Text('1 year')),
                        ],
                        onChanged:
                            saving ? null : (v) => setState(() => days = v!)),
                    if (confirmIdentity) ...[
                      TextFormField(
                          controller: password,
                          enabled: !saving,
                          obscureText: true,
                          autofillHints: const [AutofillHints.password],
                          decoration:
                              const InputDecoration(labelText: 'Password'),
                          validator: (v) =>
                              (v ?? '').isEmpty ? 'Enter your password' : null),
                      CheckboxListTile(
                          value: remember,
                          contentPadding: EdgeInsets.zero,
                          title: const Text('Stay signed in for 30 days'),
                          onChanged: saving
                              ? null
                              : (v) => setState(() => remember = v == true)),
                    ],
                    const SizedBox(height: 12),
                    if (error != null) ErrorNote(error!),
                    const SizedBox(height: 12),
                    FilledButton(
                        onPressed: saving ? null : submit,
                        child: Text(saving ? 'Creating…' : 'Create device')),
                  ])))));
}

class _TokenDialog extends StatelessWidget {
  final IssuedDevice issued;
  const _TokenDialog(this.issued);

  Widget copyable(BuildContext context, String label, String value) => ListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(label),
      subtitle: SelectableText(value),
      trailing: IconButton(
          tooltip: 'Copy ${label.toLowerCase()}',
          icon: const Icon(Icons.copy),
          onPressed: () => Clipboard.setData(ClipboardData(text: value))));

  @override
  Widget build(BuildContext context) => AlertDialog(
          title: const Text('Copy the token now'),
          content: SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text(
                'It is shown only once. If you lose it, revoke this device and add another.'),
            copyable(context, 'Address', issued.submitUrl),
            copyable(context, 'Token', issued.token),
          ])),
          actions: [
            FilledButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('I have saved it')),
          ]);
}

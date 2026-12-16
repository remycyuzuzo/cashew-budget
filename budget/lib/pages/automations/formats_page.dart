import 'package:flutter/material.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import 'format_draft.dart';
import 'format_editor.dart';

/// A saved message format and its immutable versions, oldest first.
class SmsFormat {
  final String id, name;
  final bool enabled;
  final int? active;
  final List<Json> versions;
  SmsFormat.fromJson(Json json)
      : id = field<String>(json, 'id'),
        name = field<String>(json, 'name'),
        enabled = field<bool>(json, 'enabled'),
        active = field<int?>(json, 'active_version'),
        versions = List<Json>.from(field<List>(json, 'versions'));
  int get latest => field<int>(versions.last, 'version');
}

class FormatsPage extends StatefulWidget {
  final BudgetApi api;
  final ServerIdentity identity;
  final List<ServerWallet> wallets;
  final List<ServerCategory> categories;
  final Future<void> Function() onExpired;
  const FormatsPage(
      {super.key,
      required this.api,
      required this.identity,
      required this.wallets,
      required this.categories,
      required this.onExpired});
  @override
  State<FormatsPage> createState() => _FormatsPageState();
}

class _FormatsPageState extends State<FormatsPage> {
  List<SmsFormat>? formats;
  bool busy = false;
  String? error;

  @override
  void initState() {
    super.initState();
    run(() async {});
  }

  Future<dynamic> send(String method, String path, [Json? body]) =>
      widget.api.send(method, '/api/v1/templates$path',
          owner: widget.identity.id, body: body);

  // Run one change, then show what the server now holds.
  Future<void> run(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    String? failure;
    try {
      try {
        await action();
      } on ApiFailure catch (e) {
        if (e.sessionEnded) rethrow;
        failure = e.code == 'examples_failed'
            ? 'Not published: a saved example fails. Edit the format to see it.'
            : e.message;
      }
      final rows = await send('GET', '') as List;
      if (mounted)
        setState(() => formats = [
              for (final row in rows) SmsFormat.fromJson(row as Json)
            ]);
    } catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.sessionEnded) return widget.onExpired();
      failure = e is ApiFailure ? e.message : 'Could not read the formats.';
    } finally {
      if (mounted)
        setState(() {
          busy = false;
          error = failure;
        });
    }
  }

  Future<void> edit([SmsFormat? format]) async {
    await Navigator.of(context).push<void>(MaterialPageRoute(
        builder: (_) => FormatEditor(
            api: widget.api,
            identity: widget.identity,
            wallets: widget.wallets,
            categories: widget.categories,
            formatId: format?.id,
            initial: format == null
                ? FormatDraft(timezone: widget.identity.timezone)
                : FormatDraft.fromVersion(format.name, format.versions.last),
            onExpired: widget.onExpired)));
    // Also refresh after leaving early: an unconfirmed save may have worked.
    if (mounted) await run(() async {});
  }

  Future<void> publish(SmsFormat format, int version) async {
    final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
                title: Text('Use version $version of ${format.name}?'),
                content: const Text(
                    'It applies to new messages. Saved transactions stay as they are.'),
                actions: [
                  TextButton(
                      onPressed: () => Navigator.pop(ctx, false),
                      child: const Text('Cancel')),
                  FilledButton(
                      onPressed: () => Navigator.pop(ctx, true),
                      child: const Text('Publish')),
                ]));
    if (confirmed == true && mounted)
      await run(() => send('POST', '/${format.id}/publish', {
            'version': version,
            'expected_active_version': format.active,
          }));
  }

  Widget card(SmsFormat format) {
    final version = format.versions.last;
    final wallet = widget.wallets
        .where((w) => w.id == version['wallet_id'])
        .map((w) => w.name)
        .firstOrNull;
    final status = format.active == null
        ? 'Draft, not used yet'
        : '${format.enabled ? 'In use' : 'Paused'}: version ${format.active}'
            '${format.active == format.latest ? '' : ', latest is ${format.latest}'}';
    return Card(
        child: Column(children: [
      ListTile(
          title: Text(format.name),
          subtitle: Text('${version['sender']} → '
              '${wallet ?? 'Deleted wallet'}\n$status'),
          isThreeLine: true,
          trailing: Switch(
              value: format.enabled,
              onChanged: busy
                  ? null
                  : (value) => run(() =>
                      send('PATCH', '/${format.id}', {'enabled': value})))),
      OverflowBar(alignment: MainAxisAlignment.end, children: [
        if (format.versions.length > 1)
          PopupMenuButton<int>(
              tooltip: 'Earlier versions',
              enabled: !busy,
              icon: const Icon(Icons.history),
              onSelected: (value) => publish(format, value),
              itemBuilder: (_) => [
                    for (final v in format.versions.reversed.skip(1))
                      PopupMenuItem(
                          value: field<int>(v, 'version'),
                          enabled: v['version'] != format.active,
                          child: Text('Go back to version ${v['version']}')),
                  ]),
        TextButton(
            onPressed: busy ? null : () => edit(format),
            child: const Text('Edit')),
        if (format.active != format.latest)
          TextButton(
              onPressed: busy ? null : () => publish(format, format.latest),
              child: Text('Publish version ${format.latest}')),
      ]),
    ]));
  }

  @override
  Widget build(BuildContext context) {
    final rows = formats;
    return Scaffold(
        appBar: AppBar(title: const Text('SMS formats'), actions: [
          IconButton(
              tooltip: 'Refresh formats',
              icon: const Icon(Icons.refresh),
              onPressed: busy ? null : () => run(() async {})),
        ]),
        floatingActionButton: widget.wallets.isEmpty
            ? null
            : FloatingActionButton.extended(
                onPressed: busy ? null : edit,
                icon: const Icon(Icons.add),
                label: const Text('Format')),
        body: Center(
            child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 780),
                child: ListView(
                    padding: const EdgeInsets.fromLTRB(20, 12, 20, 96),
                    children: [
                      const Text(
                          'A format teaches the app where one provider puts the '
                          'amount, title and other details in its messages.'),
                      const SizedBox(height: 12),
                      if (busy) const LinearProgressIndicator(),
                      if (error != null)
                        Text(error!,
                            style: TextStyle(
                                color: Theme.of(context).colorScheme.error)),
                      if (rows != null && rows.isEmpty)
                        const Padding(
                            padding: EdgeInsets.symmetric(vertical: 20),
                            child: Text('No formats yet. MoMo payments use the '
                                'built-in format.')),
                      for (final format in rows ?? <SmsFormat>[]) card(format),
                    ]))));
  }
}

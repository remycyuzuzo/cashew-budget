import 'package:flutter/material.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';

/// Whether the user can settle this message now.
bool canSettle(Json receipt) =>
    receipt['state'] == 'needs_review' || receipt['state'] == 'failed';

/// Counts what waits in the review inbox, again after each budget refresh.
class InboxCount extends StatefulWidget {
  final HostedRepository repository;
  final BudgetSnapshot? data;
  final Widget Function(BuildContext context, int count) builder;
  const InboxCount(
      {super.key,
      required this.repository,
      required this.data,
      required this.builder});
  @override
  State<InboxCount> createState() => _InboxCountState();
}

class _InboxCountState extends State<InboxCount> {
  int messages = 0;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void didUpdateWidget(InboxCount old) {
    super.didUpdateWidget(old);
    if (!identical(old.data, widget.data)) load();
  }

  Future<void> load() async {
    final data = widget.data, repository = widget.repository;
    if (data == null) {
      messages = 0;
      return;
    }
    try {
      final rows = await repository.api
          .send('GET', '/api/v1/receipts', owner: repository.identity.id);
      if (mounted && identical(data, widget.data))
        setState(() =>
            messages = (rows as List).cast<Json>().where(canSettle).length);
    } catch (_) {
      // Only a hint. The budget itself reports connection and session errors.
    }
  }

  @override
  Widget build(BuildContext context) => widget.builder(
      context,
      messages +
          (widget.data?.transactions.where((t) => t.needsReview).length ?? 0));
}

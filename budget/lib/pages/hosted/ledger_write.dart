import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import '../../struct/server/repository.dart';

/// Sends one change at a time for a form or page. Repeating an unconfirmed
/// change reuses its operation ID, so the server applies it once.
mixin LedgerWrite<T extends StatefulWidget> on State<T> {
  HostedRepository get repository;
  Future<void> Function() get onExpired;
  bool saving = false;

  /// The server may or may not have the last change. Only repeat it.
  bool uncertain = false;
  String? error;
  String _operation = '', _signature = '';

  Future<bool> write(String method, String path,
      {String? version, Json? record}) async {
    final key = jsonEncode([method, path, version, record]);
    if (key != _signature) {
      _operation = const Uuid().v4();
      _signature = key;
    }
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await repository.api
          .send(method, '/api/v1/$path', owner: repository.identity.id, body: {
        'operation_id': _operation,
        if (version != null) 'expected_version': version,
        if (record != null) 'record': record,
      });
      _signature = '';
      uncertain = false;
      return true;
    } catch (e) {
      if (!mounted) return false;
      if (e is ApiFailure && e.sessionEnded) {
        await onExpired();
        return false;
      }
      uncertain = e is! ApiFailure || e.status == 0 || e.status >= 500;
      error = uncertain
          ? 'Delivery is unconfirmed. Retry the same change.'
          : (e as ApiFailure).message;
      return false;
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }
}

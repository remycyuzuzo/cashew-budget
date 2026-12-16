import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;
import 'models.dart';

class ApiFailure implements Exception {
  final int status;
  final String code;
  const ApiFailure(this.status, this.code);
  bool get sessionEnded => status == 401;
  String get message {
    switch (code) {
      case 'offline':
        return 'Could not reach the server. Check your connection and retry.';
      case 'unavailable':
        return 'The budget service is unavailable. Try again shortly.';
      case 'unauthorized':
        return 'Sign in to your budget again.';
      case 'version_conflict':
        return 'This record changed in another session. Refresh and review your edit.';
      case 'in_use':
        return 'This item is used by a transaction.';
      case 'rate_limited':
        return 'Too many attempts. Try again later.';
      case 'invalid_input':
        return 'Check the details and try again.';
      default:
        return 'The request could not be completed.';
    }
  }
}

class BudgetApi {
  final http.Client client;
  final Uri origin;
  BudgetApi(this.client, this.origin);

  Future<Json> _request(String method, String path,
      {Json? body, String? owner}) async {
    final json = await send(method, path, body: body, owner: owner);
    if (json is! Json) throw const FormatException('Expected API JSON');
    return json;
  }

  /// Sends an authenticated request and returns the decoded JSON. Public for
  /// feature clients, such as the message format editor.
  Future<dynamic> send(String method, String path,
      {Json? body, String? owner}) async {
    final request = http.Request(method, origin.resolve(path))
      ..headers['Accept'] = 'application/json';
    if (owner != null) request.headers['X-Cashew-Account'] = owner;
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }
    late final http.Response response;
    try {
      response = await client
          .send(request)
          .then(http.Response.fromStream)
          .timeout(const Duration(seconds: 25));
    } on http.ClientException {
      throw const ApiFailure(0, 'offline');
    } on TimeoutException {
      throw const ApiFailure(0, 'offline');
    }
    dynamic json;
    try {
      json = jsonDecode(utf8.decode(response.bodyBytes));
    } on FormatException {
      json = null;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final code = json is Json ? json['error'] : null;
      throw ApiFailure(
          response.statusCode, code is String ? code : 'unavailable');
    }
    return json;
  }

  Future<ServerIdentity> identity() async =>
      ServerIdentity.fromJson(await _request('GET', '/api/v1/me'));
  Future<void> signIn(String email, String password, bool remember) async {
    await _request('POST', '/api/auth/sign-in/email', body: {
      'email': email.trim(),
      'password': password,
      'rememberMe': remember,
    });
  }

  Future<void> signOut(String owner) async {
    await _request('POST', '/api/auth/sign-out', owner: owner, body: {});
  }

  Future<BudgetSnapshot> bootstrap(String owner) async =>
      BudgetSnapshot.fromJson(
          await _request('GET', '/api/v1/bootstrap', owner: owner));
  Future<ChangePage> changes(String owner, String cursor) async =>
      ChangePage.fromJson(await _request(
          'GET', '/api/v1/changes?after=${Uri.encodeQueryComponent(cursor)}',
          owner: owner));
  Future<BudgetChange> write(
      String owner, RecordKind kind, String method, String operation,
      {String? id, String? version, Json? record}) async {
    const paths = {
      RecordKind.wallet: 'wallets',
      RecordKind.category: 'categories',
      RecordKind.transaction: 'transactions'
    };
    final path = '/api/v1/${paths[kind]}' +
        (id == null ? '' : '/${Uri.encodeComponent(id)}');
    return BudgetChange.fromJson(
        await _request(method, path, owner: owner, body: {
      'operation_id': operation,
      if (version != null) 'expected_version': version,
      if (record != null) 'record': record,
    }));
  }

  Future<List<SmsDevice>> devices(String owner) async {
    final rows = await send('GET', '/api/v1/devices', owner: owner);
    if (rows is! List) throw const FormatException('Expected API JSON');
    return rows.cast<Json>().map(SmsDevice.fromJson).toList();
  }

  Future<IssuedDevice> issueDevice(String owner, Json draft) async =>
      IssuedDevice.fromJson(
          await _request('POST', '/api/v1/devices', owner: owner, body: draft));
  Future<void> revokeDevice(String owner, String id) async {
    await _request('DELETE', '/api/v1/devices/${Uri.encodeComponent(id)}',
        owner: owner);
  }
}

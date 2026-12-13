import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import '../../struct/server/cache.dart';
import '../../struct/server/client.dart';
import '../../struct/server/models.dart';
import '../../struct/server/platform.dart';
import '../../struct/server/repository.dart';
import 'hosted_budget.dart';

class HostedApp extends StatefulWidget {
  final BudgetApi? api;
  final HostedCache Function(ServerIdentity) cacheFactory;
  final void Function(ServerIdentity) forget;
  const HostedApp(
      {super.key,
      this.api,
      this.cacheFactory = openHostedCache,
      this.forget = forgetHostedCache});
  @override
  State<HostedApp> createState() => _HostedAppState();
}

class _HostedAppState extends State<HostedApp> with WidgetsBindingObserver {
  late final api = widget.api ?? BudgetApi(http.Client(), Uri.base);
  HostedRepository? repo;
  BudgetSnapshot? data;
  ServerIdentity? owner;
  bool busy = true, quitting = false;
  String? error;
  int session = 0;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    restore();
  }

  @override
  void dispose() {
    session++;
    WidgetsBinding.instance.removeObserver(this);
    repo?.close();
    if (widget.api == null) api.client.close();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && repo != null && !quitting)
      refresh();
  }

  String describe(Object e) => e is ApiFailure
      ? e.message
      : 'Could not read the budget. Retry to load it again.';

  Future<void> restore(
      {String? email, String? password, bool remember = false}) async {
    final attempt = ++session;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (email != null) await api.signIn(email, password!, remember);
      final identity = await api.identity();
      if (!mounted || attempt != session) return;
      final next =
          HostedRepository(identity, api, widget.cacheFactory(identity));
      setState(() {
        owner = identity;
        repo = next;
      });
      await refresh();
    } catch (e) {
      if (!mounted || attempt != session) return;
      setState(() {
        busy = false;
        error = e is ApiFailure && e.sessionEnded
            ? (email == null ? null : 'Check your email and password.')
            : describe(e);
      });
    }
  }

  Future<void> detach(String? message) async {
    final previous = repo;
    if (previous == null) return;
    final attempt = ++session;
    setState(() {
      repo = null;
      data = null;
      owner = null;
      busy = true;
      error = null;
    });
    try {
      await previous.close();
    } finally {
      widget.forget(previous.identity);
      if (mounted && session == attempt)
        setState(() {
          busy = false;
          quitting = false;
          error = message;
        });
    }
  }

  Future<void> refresh({bool afterWrite = false}) async {
    final current = repo;
    if (current == null || quitting) return;
    final attempt = session;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final latest =
          afterWrite ? await current.afterWrite() : await current.refresh();
      if (mounted && attempt == session)
        setState(() {
          data = latest;
          busy = false;
        });
    } catch (e) {
      if (!mounted || attempt != session) return;
      if (e is ApiFailure && e.sessionEnded) {
        await detach(e.message);
        return;
      }
      setState(() {
        busy = false;
        error = describe(e);
      });
    }
  }

  Future<void> logout() async {
    final identity = owner;
    if (identity == null || quitting) return;
    setState(() {
      quitting = true;
    });
    try {
      await api.signOut(identity.id);
    } catch (e) {
      if (!mounted || owner != identity) return;
      if (e is! ApiFailure || !e.sessionEnded) {
        setState(() {
          quitting = false;
          error = 'Sign-out could not be confirmed. Retry while connected.';
        });
        return;
      }
    }
    if (mounted && owner == identity) await detach(null);
  }

  @override
  Widget build(BuildContext context) {
    final current = repo;
    return MaterialApp(
      key: ValueKey(owner?.id),
      title: 'Cashew',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
          useMaterial3: true, colorSchemeSeed: const Color(0xff526d9c)),
      darkTheme: ThemeData(
          useMaterial3: true,
          brightness: Brightness.dark,
          colorSchemeSeed: const Color(0xff526d9c)),
      home: current == null
          ? _Login(
              busy: busy,
              error: error,
              onSignIn: (e, p, r) =>
                  restore(email: e, password: p, remember: r),
              onRetry: () => restore())
          : HostedBudget(
              repository: current,
              data: data,
              error: error,
              busy: busy,
              quitting: quitting,
              onRefresh: () => refresh(),
              onSaved: () => refresh(afterWrite: true),
              onLogout: logout,
              onExpired: () => detach('Your session changed. Sign in again.')),
    );
  }
}

class _Login extends StatefulWidget {
  final bool busy;
  final String? error;
  final Future<void> Function(String, String, bool) onSignIn;
  final VoidCallback onRetry;
  const _Login(
      {required this.busy,
      required this.error,
      required this.onSignIn,
      required this.onRetry});
  @override
  State<_Login> createState() => _LoginState();
}

class _LoginState extends State<_Login> {
  final email = TextEditingController(), password = TextEditingController();
  final form = GlobalKey<FormState>();
  bool remember = false;
  @override
  void dispose() {
    email.dispose();
    password.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (!widget.busy && form.currentState!.validate())
      await widget.onSignIn(email.text, password.text, remember);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
      body: Center(
          child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 380),
                  child: AutofillGroup(
                      child: Form(
                          key: form,
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Text('Cashew',
                                    style: Theme.of(context)
                                        .textTheme
                                        .headlineLarge),
                                const SizedBox(height: 6),
                                Text('Sign in to your budget',
                                    style: Theme.of(context)
                                        .textTheme
                                        .titleMedium),
                                const SizedBox(height: 24),
                                TextFormField(
                                    controller: email,
                                    enabled: !widget.busy,
                                    autofillHints: const [
                                      AutofillHints.username
                                    ],
                                    decoration: const InputDecoration(
                                        labelText: 'Email'),
                                    keyboardType: TextInputType.emailAddress,
                                    validator: (s) =>
                                        s == null || s.trim().isEmpty
                                            ? 'Enter your email'
                                            : null),
                                TextFormField(
                                    controller: password,
                                    enabled: !widget.busy,
                                    autofillHints: const [
                                      AutofillHints.password
                                    ],
                                    decoration: const InputDecoration(
                                        labelText: 'Password'),
                                    obscureText: true,
                                    onFieldSubmitted: (_) => submit(),
                                    validator: (s) => s == null || s.isEmpty
                                        ? 'Enter your password'
                                        : null),
                                CheckboxListTile(
                                    value: remember,
                                    contentPadding: EdgeInsets.zero,
                                    title: const Text(
                                        'Stay signed in for 30 days'),
                                    onChanged: widget.busy
                                        ? null
                                        : (v) => setState(
                                            () => remember = v == true)),
                                if (widget.error != null)
                                  Text(widget.error!,
                                      style: TextStyle(
                                          color: Theme.of(context)
                                              .colorScheme
                                              .error)),
                                if (widget.busy)
                                  const LinearProgressIndicator(),
                                const SizedBox(height: 12),
                                FilledButton(
                                    onPressed: widget.busy ? null : submit,
                                    child: const Text('Sign in')),
                                if (widget.error != null)
                                  TextButton(
                                      onPressed:
                                          widget.busy ? null : widget.onRetry,
                                      child:
                                          const Text('Check existing session')),
                              ])))))));
}

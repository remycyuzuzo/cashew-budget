import 'package:budget/main.dart';
import 'package:budget/pages/hosted/hosted_app.dart';
import 'package:budget/widgets/restartApp.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('production entry point is hosted-only', () {
    expect(buildRootApp(), isA<HostedApp>());
  });

  testWidgets('restarting the Cashew shell clears routes and private drafts',
      (tester) async {
    await tester.pumpWidget(RestartApp(
      child: MaterialApp(
        title: 'Cashew',
        home: Builder(
          builder: (context) => Scaffold(
            body: FilledButton(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => const Scaffold(body: TextField()),
                ),
              ),
              child: const Text('New expense'),
            ),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('New expense'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Sample Shop 1000 RWF');
    expect(find.text('Sample Shop 1000 RWF'), findsOneWidget);

    RestartApp.restartApp(tester.element(find.byType(TextField)));
    await tester.pumpAndSettle();

    expect(find.text('New expense'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
    await tester.tap(find.text('New expense'));
    await tester.pumpAndSettle();
    expect(find.text('Sample Shop 1000 RWF'), findsNothing);
  });
}

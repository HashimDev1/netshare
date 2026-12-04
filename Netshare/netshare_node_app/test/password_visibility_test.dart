import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/screens/login_screen.dart';
import 'package:netshare_node_app/screens/register_screen.dart';

void main() {
  testWidgets('LoginScreen password field toggles visibility with eye icon', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(const MaterialApp(home: LoginScreen()));
    await tester.pump();

    final passwordFinder = find.widgetWithText(TextField, 'Enter your account password');
    expect(passwordFinder, findsOneWidget);
    expect(tester.widget<TextField>(passwordFinder).obscureText, isTrue);

    final toggleFinder = find.byIcon(Icons.visibility_outlined);
    expect(toggleFinder, findsOneWidget);

    await tester.tap(toggleFinder);
    await tester.pump();

    expect(tester.widget<TextField>(passwordFinder).obscureText, isFalse);
    expect(find.byIcon(Icons.visibility_off_outlined), findsOneWidget);

    await tester.tap(find.byIcon(Icons.visibility_off_outlined));
    await tester.pump();

    expect(tester.widget<TextField>(passwordFinder).obscureText, isTrue);
  });

  testWidgets('RegisterScreen password fields toggle visibility independently', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(const MaterialApp(home: RegisterScreen()));
    await tester.pump();

    final passwordFinder = find.widgetWithText(TextField, 'At least 8 characters');
    final confirmFinder = find.widgetWithText(TextField, 'Re-enter your password');

    expect(tester.widget<TextField>(passwordFinder).obscureText, isTrue);
    expect(tester.widget<TextField>(confirmFinder).obscureText, isTrue);
    expect(find.byIcon(Icons.visibility_outlined), findsNWidgets(2));

    await tester.ensureVisible(find.byIcon(Icons.visibility_outlined).first);
    await tester.tap(find.byIcon(Icons.visibility_outlined).first);
    await tester.pump();

    expect(tester.widget<TextField>(passwordFinder).obscureText, isFalse);
    expect(tester.widget<TextField>(confirmFinder).obscureText, isTrue);
  });
}

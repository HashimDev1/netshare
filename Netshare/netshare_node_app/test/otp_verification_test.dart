import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:netshare_node_app/screens/auth/verify_otp_screen.dart';
import 'package:netshare_node_app/screens/register_screen.dart';
import 'package:netshare_node_app/widgets/otp_code_input.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });
  testWidgets('verification screen shows 6-digit OTP inputs without exposing devOtp', (
    tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(home: VerifyOtpScreen(email: 'account@example.test')),
    );

    expect(find.text('Verify your email'), findsOneWidget);
    expect(find.textContaining('Development OTP'), findsNothing);
    expect(
      find.descendant(
        of: find.byType(OtpCodeInput),
        matching: find.byType(TextField),
      ),
      findsNWidgets(6),
    );
  });

  testWidgets('an existing unverified account can reopen verification', (
    tester,
  ) async {
    await tester.pumpWidget(const MaterialApp(home: RegisterScreen()));
    await tester.enterText(
      find.byType(TextField).at(1),
      'account@example.test',
    );
    final recovery = find.text('Account already created? Verify OTP');
    await tester.ensureVisible(recovery);
    await tester.tap(recovery);
    await tester.pumpAndSettle();

    expect(find.text('Verify your email'), findsOneWidget);
    expect(find.textContaining('account@example.test'), findsOneWidget);
  });

  testWidgets('an OTP screen can return to password sign-in', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(home: VerifyOtpScreen(email: 'account@example.test')),
    );
    final signIn = find.text('Back to Login');
    await tester.ensureVisible(signIn);
    await tester.tap(signIn);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    expect(find.text('Sign In'), findsOneWidget);
  });
}

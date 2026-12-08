import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:netshare_node_app/services/auth_service.dart';
import 'package:netshare_node_app/services/api_service.dart';
import 'package:netshare_node_app/services/foreground_node_service.dart';
import 'package:netshare_node_app/screens/auth/verify_otp_screen.dart';
import 'package:netshare_node_app/widgets/otp_code_input.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  group('Android Mandatory Email Verification Policy', () {
    test('does not retain verified session when stored session is absent or unverified', () async {
      expect(await AuthService.hasValidVerifiedSession(), isFalse);

      await ApiService.saveToken('unverified_or_stale_jwt');
      expect(await AuthService.hasValidVerifiedSession(), isFalse);

      await AuthService.markSessionVerified(true);
      expect(await AuthService.hasValidVerifiedSession(), isTrue);

      await AuthService.logout(clearPending: true);
      expect(await AuthService.hasValidVerifiedSession(), isFalse);
      expect(await ApiService.getToken(), isNull);
    });

    test('persists and clears pending verification state across app restarts', () async {
      await AuthService.savePendingVerification(
        email: 'android.node@netshare.local',
        verificationToken: 'scoped_verify_tok',
        cooldownSeconds: 55,
      );

      final pending = await AuthService.getPendingVerification();
      expect(pending, isNotNull);
      expect(pending!['email'], 'android.node@netshare.local');
      expect(pending['verificationToken'], 'scoped_verify_tok');
      expect((pending['cooldownSeconds'] as int), greaterThan(0));

      await AuthService.clearPendingVerification();
      expect(await AuthService.getPendingVerification(), isNull);
    });

    test('refuses to start foreground node participation without verified session', () async {
      await expectLater(
        ForegroundNodeService.start(),
        throwsA(isA<StateError>()),
      );
      expect(ForegroundNodeService.isRunning, isFalse);
    });

    testWidgets('VerifyOtpScreen enforces 6-digit completion, shows cooldown, and hides devOtp', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: VerifyOtpScreen(
            email: 'node@netshare.local',
            initialCooldownSeconds: 45,
          ),
        ),
      );

      expect(find.text('Verify your email'), findsOneWidget);
      expect(find.textContaining('node@netshare.local'), findsOneWidget);
      expect(find.text('Resend Code in 45s'), findsOneWidget);
      expect(find.text('Change Email'), findsOneWidget);
      expect(find.text('Back to Login'), findsOneWidget);
      expect(find.textContaining('Development OTP'), findsNothing);

      // Verify Email button is disabled before 6 digits are entered
      final verifyBtn = tester.widget<ElevatedButton>(
        find.widgetWithText(ElevatedButton, 'Verify Email'),
      );
      expect(verifyBtn.onPressed, isNull);

      // Paste 6 digits into first OTP field
      final fields = find.descendant(
        of: find.byType(OtpCodeInput),
        matching: find.byType(TextField),
      );
      expect(fields, findsNWidgets(6));
      await tester.enterText(fields.first, '482913');
      await tester.pump();

      final enabledVerifyBtn = tester.widget<ElevatedButton>(
        find.widgetWithText(ElevatedButton, 'Verify Email'),
      );
      expect(enabledVerifyBtn.onPressed, isNotNull);
    });
  });
}

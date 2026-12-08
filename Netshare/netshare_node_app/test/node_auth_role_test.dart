import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:netshare_node_app/services/auth_service.dart';
import 'package:netshare_node_app/services/api_service.dart';
import 'package:netshare_node_app/services/foreground_node_service.dart';
import 'package:netshare_node_app/screens/login_screen.dart';
import 'package:netshare_node_app/screens/register_screen.dart';
import 'package:netshare_node_app/screens/node_dashboard_screen.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
  });

  group('Node Participant Role Authorization Policy', () {
    test('authorizes only node_participant and both roles', () {
      expect(AuthService.isAuthorizedNodeRole('node_participant'), isTrue);
      expect(AuthService.isAuthorizedNodeRole('both'), isTrue);
      expect(AuthService.isAuthorizedNodeRole('platform_client'), isFalse);
      expect(AuthService.isAuthorizedNodeRole('admin'), isFalse);
      expect(AuthService.isAuthorizedNodeRole(null), isFalse);
      expect(AuthService.isAuthorizedNodeRole(''), isFalse);
      expect(AuthService.isAuthorizedNodeRole('super_admin'), isFalse);
    });

    test('generates helpful redirection messages directing clients and admins to web console', () {
      final clientMsg = AuthService.getRoleDeniedMessage('platform_client');
      expect(clientMsg, contains('Platform Client accounts must use the NetShare Web Console'));
      expect(clientMsg, contains('exclusively for Node Participants'));

      final adminMsg = AuthService.getRoleDeniedMessage('admin');
      expect(adminMsg, contains('Administrator accounts must use the NetShare Web Console'));
      expect(adminMsg, contains('exclusively for Node Participants'));

      final defaultMsg = AuthService.getRoleDeniedMessage('unsupported');
      expect(defaultMsg, contains('no supported Node Participant role'));
    });
  });

  group('Node Participant Registration UI', () {
    testWidgets('RegisterScreen registers strictly as node_participant without role selection', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(home: RegisterScreen()),
      );
      await tester.pumpAndSettle();

      // Heading and text reflect dedicated node participant registration
      expect(find.text('Join NetShare'), findsOneWidget);
      expect(find.text('Register your device as a NetShare Node Participant.'), findsOneWidget);

      // Verify that no role dropdown or multi-role selection exists in the UI
      expect(find.text('Account role'), findsNothing);
      expect(find.text('Platform Client'), findsNothing);
      expect(find.text('Both'), findsNothing);

      // Verify input fields
      expect(find.text('Full Name'), findsOneWidget);
      expect(find.text('Email'), findsOneWidget);
      expect(find.text('Password'), findsOneWidget);
      expect(find.text('Create Account'), findsOneWidget);
    });
  });

  group('Node Participant Login UI & Navigation', () {
    testWidgets('LoginScreen shows node agent branding and no client portal references', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(home: LoginScreen()),
      );
      await tester.pumpAndSettle();

      expect(find.text('Sign In'), findsOneWidget);
      expect(find.text('Access your NetShare node participant agent.'), findsOneWidget);
      expect(find.text('Access your NetShare node & client portal.'), findsNothing);
      expect(find.text('Email or verified mobile'), findsOneWidget);
      expect(find.text('Password'), findsOneWidget);
    });
  });

  group('Node Dashboard 5-Tab Navigation Structure', () {
    testWidgets('NodeDashboardScreen has Home, Activity, Marketplace, Wallet, Profile tabs and no client views', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(home: NodeDashboardScreen()),
      );
      await tester.pumpAndSettle();

      // Check 5-tab bar items
      expect(find.text('Home'), findsOneWidget);
      expect(find.text('Activity'), findsOneWidget);
      expect(find.text('Marketplace'), findsOneWidget);
      expect(find.text('Wallet'), findsOneWidget);
      expect(find.text('Profile'), findsOneWidget);

      // Verify no client or market tabs in the 4-tab bar
      expect(find.text('Market'), findsNothing);
      expect(find.text('Platform Client'), findsNothing);
      expect(find.text('Client Dashboard'), findsNothing);
    });
  });

  group('Logout & Session Cleanup', () {
    test('AuthService.logout stops foreground service and clears token', () async {
      await ApiService.saveToken('test-jwt-token');
      expect(await ApiService.getToken(), 'test-jwt-token');

      await AuthService.logout();

      expect(await ApiService.getToken(), isNull);
      expect(ForegroundNodeService.isRunning, isFalse);
    });
  });
}

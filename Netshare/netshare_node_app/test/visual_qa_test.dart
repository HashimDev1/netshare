import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:netshare_node_app/core/theme/app_theme.dart';
import 'package:netshare_node_app/screens/assigned_task_screen.dart';
import 'package:netshare_node_app/screens/login_screen.dart';
import 'package:netshare_node_app/screens/node_dashboard_screen.dart';
import 'package:netshare_node_app/screens/onboarding_screen.dart';
import 'package:netshare_node_app/screens/profile_screen.dart';
import 'package:netshare_node_app/screens/register_screen.dart';
import 'package:netshare_node_app/screens/wallet_screen.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({
      'token': 'mock-jwt-token',
      'user_role': 'node_participant',
      'user_id': 'user-123',
    });
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('io.netshare.node/vpn'),
      (call) async {
        if (call.method == 'checkPermission') return true;
        if (call.method == 'requestPermission') return true;
        return null;
      },
    );
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('io.netshare.node/vpn'),
      null,
    );
  });

  final widths = [320.0, 360.0, 393.0, 412.0];

  for (final width in widths) {
    final height = width == 320.0 ? 640.0 : (width == 360.0 ? 800.0 : (width == 393.0 ? 852.0 : 915.0));

    testWidgets('Responsive render Home screen at ${width.toInt()}dp', (tester) async {
      tester.view.physicalSize = Size(width * 2, height * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          debugShowCheckedModeBanner: false,
          home: NodeDashboardScreen(
            nodeLoader: () async => {
              'node': {
                '_id': '69fa33818efb03da84cb41b5',
                'deviceName': 'Samsung Galaxy S22',
                'deviceId': 'samsung-s22-gateway',
                'status': 'standby',
                'region': 'Pakistan',
                'usedBandwidthMB': 418,
                'bandwidthLimitMB': 2048,
                'speedCapMbps': 50,
                'maxConcurrentTasks': 2,
                'currentActiveTasks': 0,
                'reliabilityScore': 98,
                'latencyMs': 25,
              }
            },
            walletLoader: () async => {
              'wallet': {
                '_id': 'w-101',
                'userId': 'user-123',
                'balance': 142,
                'earnedCredits': 380,
                'spentCredits': 238,
              },
              'eligibleWithdrawalBalance': 142,
            },
            taskLoader: () async => {'assignedTask': null},
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Participant Node'), findsOneWidget);
      expect(find.text('Start Participation'), findsOneWidget);
    });

    testWidgets('Responsive render Activity screen at ${width.toInt()}dp', (tester) async {
      tester.view.physicalSize = Size(width * 2, height * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          debugShowCheckedModeBanner: false,
          home: AssignedTaskScreen(
            taskLoader: () async => {
              'assignedTask': {
                'status': 'running',
                'createdAt': '2026-11-24T22:30:00.000Z',
                'taskId': {
                  '_id': 't1',
                  'serviceType': 'BROWSER_PAGE_INSPECT',
                  'targetUrl': 'https://example.com/checkout',
                  'targetRegion': 'Pakistan',
                  'executionLimit': 1,
                  'status': 'in_progress',
                }
              }
            },
            evidenceLoader: () async => {
              'summary': {
                'completedTasks': 14,
                'settledRewardSum': 28,
              },
              'results': []
            },
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Task Activity'), findsOneWidget);
    });

    testWidgets('Responsive render Earnings screen at ${width.toInt()}dp', (tester) async {
      tester.view.physicalSize = Size(width * 2, height * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          debugShowCheckedModeBanner: false,
          home: WalletScreen(
            walletLoader: () async => {
              'wallet': {
                'balance': 90,
                'earnedCredits': 180,
                'withdrawableCredits': 90,
              },
              'eligibleWithdrawalBalance': 90,
            },
            withdrawalsLoader: () async => [
              {
                '_id': 'w1',
                'amount': 25,
                'status': 'pending',
                'method': 'easypaisa',
                'accountDetails': '03001234567',
                'adminNote': 'Under review'
              }
            ],
            transactionsLoader: () async => {
              'transactions': [
                {
                  '_id': 'tx1',
                  'type': 'credit',
                  'amount': 15,
                  'description': 'Routing reward bandwidth contribution',
                  'createdAt': '2026-11-24T21:00:00.000Z'
                }
              ]
            },
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Earnings & Wallet'), findsOneWidget);
    });

    testWidgets('Responsive render Profile screen at ${width.toInt()}dp', (tester) async {
      tester.view.physicalSize = Size(width * 2, height * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          debugShowCheckedModeBanner: false,
          home: ProfileScreen(
            profileLoader: () async => {
              'user': {
                '_id': '69fa32a18efb03da84cb41b5',
                'name': 'Node Participant User',
                'email': 'node@netshare.com',
                'phone': '03001234567',
                'role': 'node_participant',
                'isVerified': true,
              }
            },
            nodeLoader: () async => {
              'node': {
                '_id': '69fa33818efb03da84cb41b5',
                'deviceName': 'Samsung S22',
                'nodeId': '6acbcccddd8d779d08c2b158',
                'region': 'Pakistan',
                'status': 'active'
              }
            },
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Profile & Settings'), findsOneWidget);
    });

    testWidgets('Responsive render Login screen at ${width.toInt()}dp', (tester) async {
      tester.view.physicalSize = Size(width * 2, height * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          debugShowCheckedModeBanner: false,
          home: const LoginScreen(),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Sign In'), findsOneWidget);
    });

    testWidgets('Responsive render Register screen at ${width.toInt()}dp', (tester) async {
      tester.view.physicalSize = Size(width * 2, height * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          debugShowCheckedModeBanner: false,
          home: const RegisterScreen(),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Join NetShare'), findsOneWidget);
    });

    testWidgets('Responsive render Onboarding screen at ${width.toInt()}dp', (tester) async {
      tester.view.physicalSize = Size(width * 2, height * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          debugShowCheckedModeBanner: false,
          home: const OnboardingScreen(),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Welcome to NetShare Node Network'), findsOneWidget);
    });
  }
}

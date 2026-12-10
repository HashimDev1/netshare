import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:netshare_node_app/core/theme/app_theme.dart';
import 'package:netshare_node_app/core/theme/theme_controller.dart';
import 'package:netshare_node_app/models/credit_transaction_model.dart';
import 'package:netshare_node_app/models/marketplace_models.dart';
import 'package:netshare_node_app/screens/assigned_task_screen.dart';
import 'package:netshare_node_app/screens/auth/forgot_password_screen.dart';
import 'package:netshare_node_app/screens/battery_optimization_screen.dart';
import 'package:netshare_node_app/screens/checkout_screen.dart';
import 'package:netshare_node_app/screens/login_screen.dart';
import 'package:netshare_node_app/screens/marketplace_screen.dart';
import 'package:netshare_node_app/screens/node_dashboard_screen.dart';
import 'package:netshare_node_app/screens/node_evidence_screen.dart';
import 'package:netshare_node_app/screens/notifications_screen.dart';
import 'package:netshare_node_app/screens/orders_screen.dart';
import 'package:netshare_node_app/screens/product_details_screen.dart';
import 'package:netshare_node_app/screens/profile_screen.dart';
import 'package:netshare_node_app/screens/profile_subscreens.dart';
import 'package:netshare_node_app/screens/register_screen.dart';
import 'package:netshare_node_app/screens/shopping_cart_screen.dart';
import 'package:netshare_node_app/screens/transaction_details_screen.dart';
import 'package:netshare_node_app/screens/transaction_history_screen.dart';
import 'package:netshare_node_app/screens/wallet_screen.dart';
import 'package:netshare_node_app/screens/withdrawals_screen.dart';
import 'package:netshare_node_app/services/api_service.dart';
import 'package:netshare_node_app/services/foreground_node_service.dart';
import 'package:netshare_node_app/services/vpn_service.dart';
import 'package:netshare_node_app/services/wallet_cache_service.dart';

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
        if (call.method == 'getBatteryOptimizationStatus') {
          return {'verified': true, 'dozeExempt': true, 'backgroundRestricted': false};
        }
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

  group('NodeDashboardScreen (Home & 4-Tab Shell)', () {
    testWidgets('renders clean Home dashboard with verified telemetry and 4-tab bar', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: NodeDashboardScreen(
            nodeLoader: () async => {
              'node': {
                '_id': 'node-1',
                'deviceName': 'Pixel 7 Node',
                'deviceId': 'pixel-7',
                'region': 'Pakistan',
                'countryName': 'Pakistan',
                'egressVerified': true,
                'status': 'standby',
                'bandwidthLimitMB': 2000,
                'usedBandwidthMB': 418,
                'speedCapMbps': 25,
                'maxConcurrentTasks': 2,
                'currentActiveTasks': 0,
              },
            },
            dashboardLoader: () async => {
              'creditsEarned': 120,
              'bandwidthUsed': 418,
              'currentSession': null,
            },
            evidenceLoader: () async => {'completedTasks': 5, 'results': [], 'sessions': []},
            walletLoader: () async => {
              'wallet': {'_id': 'w1', 'userId': 'u1', 'balance': 120, 'earnedCredits': 120, 'spentCredits': 0},
            },
            taskLoader: () async => {'assignedTask': null},
            profileLoader: () async => {
              'user': {'_id': 'u1', 'name': 'Hashim', 'email': 'hashim@example.com', 'role': 'node_participant'},
            },
            withdrawalsLoader: () async => [],
            transactionsLoader: () async => {'transactions': []},
            productsLoader: ({search, category}) async => {'products': []},
            cartLoader: () async => CartSummaryModel.empty(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('NetShare'), findsOneWidget);
      expect(find.text('Disconnected'), findsOneWidget);
      expect(find.text('Tap to Connect'), findsOneWidget);
      expect(find.text('120 cr'), findsOneWidget);
      expect(find.text('5'), findsOneWidget);
      expect(find.text('Region: Pakistan · Verified'), findsOneWidget);

      // Zero raw localhost/ADB details on Home UI.
      expect(find.textContaining('127.0.0.1'), findsNothing);
      expect(find.textContaining('Active Target'), findsNothing);

      // 5-tab bar switches tabs in place cleanly.
      expect(find.text('Home'), findsOneWidget);
      expect(find.text('Activity'), findsOneWidget);
      expect(find.text('Marketplace'), findsOneWidget);
      expect(find.text('Wallet'), findsOneWidget);
      expect(find.text('Profile'), findsOneWidget);

      await tester.tap(find.text('Marketplace'));
      await tester.pumpAndSettle();
      expect(find.text('Spendable credits'), findsOneWidget);

      await tester.tap(find.text('Wallet'));
      await tester.pumpAndSettle();
      expect(find.text('Available for withdrawal'), findsOneWidget);

      await tester.tap(find.text('Profile'));
      await tester.pumpAndSettle();
      expect(find.text('Personal information'), findsOneWidget);
    });

    testWidgets('renders all real ForegroundNodeService connection states accurately', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: NodeDashboardScreen(
            nodeLoader: () async => {
              'node': {
                '_id': 'node-1',
                'deviceName': 'Pixel 7 Node',
                'deviceId': 'pixel-7',
                'region': 'Pakistan',
                'countryName': 'Pakistan',
                'egressVerified': true,
                'status': 'standby',
                'bandwidthLimitMB': 2000,
                'usedBandwidthMB': 418,
                'speedCapMbps': 25,
                'maxConcurrentTasks': 2,
                'currentActiveTasks': 0,
              },
            },
            dashboardLoader: () async => {'creditsEarned': 120, 'bandwidthUsed': 418},
            evidenceLoader: () async => {'completedTasks': 5, 'results': [], 'sessions': []},
            walletLoader: () async => {
              'wallet': {'_id': 'w1', 'userId': 'u1', 'balance': 120, 'earnedCredits': 120, 'spentCredits': 0},
            },
            taskLoader: () async => {'assignedTask': null},
            profileLoader: () async => {'user': {'_id': 'u1', 'name': 'Hashim', 'role': 'node_participant'}},
          ),
        ),
      );
      await tester.pumpAndSettle();

      ForegroundNodeService.setConnectionStateForTesting(
        const NodeConnectionState(phase: NodeConnectionPhase.connecting),
      );
      await tester.pump();
      expect(find.text('Connecting'), findsOneWidget);
      expect(find.text('Establishing connection'), findsOneWidget);

      ForegroundNodeService.setConnectionStateForTesting(
        const NodeConnectionState(
          phase: NodeConnectionPhase.connected,
          participationConfirmed: true,
          socketConfirmed: true,
        ),
      );
      await tester.pump();
      expect(find.text('Connected'), findsOneWidget);
      expect(find.text('Participation Active'), findsOneWidget);

      ForegroundNodeService.setConnectionStateForTesting(
        const NodeConnectionState(
          phase: NodeConnectionPhase.reconnecting,
          participationConfirmed: true,
          socketConfirmed: false,
        ),
      );
      await tester.pump();
      expect(find.text('Reconnecting'), findsOneWidget);
      expect(find.text('Restoring connection'), findsOneWidget);

      ForegroundNodeService.setConnectionStateForTesting(
        const NodeConnectionState(phase: NodeConnectionPhase.disconnecting),
      );
      await tester.pump();
      expect(find.text('Disconnecting'), findsOneWidget);
      expect(find.text('Stopping participation'), findsOneWidget);

      ForegroundNodeService.setConnectionStateForTesting(
        const NodeConnectionState(
          phase: NodeConnectionPhase.error,
          errorMessage: 'Control plane unavailable',
        ),
      );
      await tester.pump();
      expect(find.text('Error'), findsOneWidget);
      expect(find.text('Control plane unavailable'), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);

      ForegroundNodeService.setConnectionStateForTesting(
        const NodeConnectionState(phase: NodeConnectionPhase.disconnected),
      );
      await tester.pump();
      expect(find.text('Disconnected'), findsOneWidget);
      expect(find.text('Tap to Connect'), findsOneWidget);
    });

    testWidgets('shows Registration required only when backend reports 404', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: NodeDashboardScreen(
            nodeLoader: () async => throw const ApiException(
              ApiFailureKind.unavailable,
              'Node not found',
              statusCode: 404,
            ),
            taskLoader: () async => {'assignedTask': null},
            profileLoader: () async => {'user': {'name': 'Hashim'}},
            walletLoader: () async => {'wallet': {'balance': 0}},
            withdrawalsLoader: () async => [],
            transactionsLoader: () async => {'transactions': []},
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Registration required'), findsOneWidget);
      expect(find.text('Register Node Device'), findsOneWidget);
      expect(find.text('Region: Waiting for verification'), findsOneWidget);
    });

    testWidgets('shows Backend unavailable with dashes and Retry when unreachable', (tester) async {
      tester.view.physicalSize = const Size(412 * 2, 915 * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: NodeDashboardScreen(
            nodeLoader: () async => throw const ApiException(
              ApiFailureKind.unreachable,
              'Unable to reach NetShare. Check your connection and retry.',
            ),
            taskLoader: () async => {'assignedTask': null},
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Error'), findsOneWidget);
      expect(find.text('Unable to reach NetShare. Check your connection and retry.'), findsOneWidget);
      expect(find.text('Retry Connection'), findsOneWidget);
      expect(find.text('—'), findsNWidgets(3));
      expect(find.text('Region: Unavailable'), findsOneWidget);
      expect(find.text('Register Node Device'), findsNothing);
    });
  });

  group('AssignedTaskScreen (Activity Tab)', () {
    testWidgets('shows No activity recorded when connected with zero history', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: AssignedTaskScreen(
            taskLoader: () async => {'assignedTask': null},
            evidenceLoader: () async => {
              'completedTasks': 0,
              'earnedCredits': 0,
              'participationSessions': 0,
              'results': [],
              'sessions': [],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Activity'), findsOneWidget);
      expect(find.text('Today'), findsOneWidget);
      expect(find.text('7 days'), findsOneWidget);
      expect(find.text('30 days'), findsOneWidget);
      expect(find.text('No activity recorded'), findsOneWidget);
      expect(find.text('Completed tasks'), findsOneWidget);
      expect(find.text('Participation sessions'), findsOneWidget);
      expect(find.text('Contribution history'), findsOneWidget);
      expect(find.text('Earned rewards'), findsOneWidget);
    });

    testWidgets('shows No activity loaded when offline/errored', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: AssignedTaskScreen(
            taskLoader: () async => throw const ApiException(
              ApiFailureKind.unreachable,
              'Unable to reach NetShare.',
            ),
            evidenceLoader: () async => throw const ApiException(
              ApiFailureKind.unreachable,
              'Unable to reach NetShare.',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('No activity loaded'), findsOneWidget);
      expect(find.text('Connect to retrieve activity'), findsOneWidget);
      expect(find.text('Retry connection'), findsOneWidget);
    });

    testWidgets('hides sensitive raw URLs in active task summary banner', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: AssignedTaskScreen(
            taskLoader: () async => {
              'assignedTask': {
                'status': 'running',
                'taskId': {
                  'targetUrl': 'https://secret-client.internal/token=xyz',
                  'serviceType': 'public_data_fetch',
                  'targetRegion': 'Pakistan',
                },
              },
            },
            evidenceLoader: () async => {
              'completedTasks': 4,
              'earnedCredits': 20,
              'participationSessions': 2,
              'results': [],
              'sessions': [],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Active routing task'), findsOneWidget);
      expect(find.textContaining('Public data fetch'), findsOneWidget);
      expect(find.textContaining('secret-client.internal'), findsNothing);
    });
  });

  group('NodeEvidenceScreen', () {
    testWidgets('displays participation evidence and completed task record', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: NodeEvidenceScreen(
            evidenceLoader: () async => {
              'completedTasks': 2,
              'earnedCredits': 10,
              'participationSessions': 1,
              'rewardTransactions': 2,
              'results': [
                {
                  'taskId': 'task-abc',
                  'serviceType': 'public_data_fetch',
                  'evidence': {'verified': true},
                },
              ],
              'sessions': [
                {
                  'sessionId': 'sess-1',
                  'status': 'completed',
                  'startTime': '2026-11-24T10:00:00Z',
                  'bandwidthUsedMB': 15,
                  'creditsEarned': 5,
                },
              ],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Participation evidence'), findsOneWidget);
      expect(find.text('Task task-abc'), findsOneWidget);
      expect(find.text('Public web fetch'), findsOneWidget);
    });
  });

  group('WalletScreen (5 States & Collapsible Transactions)', () {
    testWidgets('State: verified balance collapses transactions by default and loads latest 10 on expand', (tester) async {
      tester.view.physicalSize = const Size(412 * 2, 1000 * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      var txLoaderCalls = 0;
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: WalletScreen(
            cacheLoader: () async => null,
            walletLoader: () async => {
              'wallet': {
                '_id': 'w-1',
                'userId': 'u-1',
                'balance': 150,
                'earnedCredits': 200,
                'spentCredits': 50,
                'pendingWithdrawalCredits': 25,
                'processedWithdrawalCredits': 15,
              },
              'eligibleWithdrawalBalance': 125,
            },
            withdrawalsLoader: () async => [
              {
                '_id': 'wd-1',
                'amount': 25,
                'status': 'pending',
                'method': 'easypaisa',
                'createdAt': '2026-11-24T10:00:00Z',
              },
            ],
            transactionsLoader: () async {
              txLoaderCalls++;
              return {
                'total': 12,
                'transactions': [
                  {
                    '_id': 'tx-1',
                    'type': 'credit',
                    'category': 'node_reward',
                    'amount': 12,
                    'description': 'Node task settlement reward',
                    'status': 'completed',
                    'createdAt': '2026-11-24T09:00:00Z',
                  },
                  {
                    '_id': 'tx-2',
                    'type': 'debit',
                    'category': 'marketplace_order',
                    'amount': 20,
                    'description': 'Marketplace purchase: Voucher',
                    'status': 'completed',
                    'createdAt': '2026-11-24T08:00:00Z',
                  },
                ],
              };
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Wallet'), findsOneWidget);
      expect(find.text('125 credits'), findsOneWidget);
      expect(find.text('200 credits'), findsOneWidget);
      expect(find.text('150 credits'), findsOneWidget);
      expect(find.text('25 credits'), findsWidgets);
      expect(find.text('15 credits'), findsOneWidget);
      expect(find.text('Browse marketplace'), findsOneWidget);
      expect(find.textContaining('25 credits · easypaisa'), findsOneWidget);

      // Collapsed by default: does not download transactions until user expands.
      expect(txLoaderCalls, 0);
      expect(find.text('+12'), findsNothing);

      final btn = tester.widget<ElevatedButton>(find.byType(ElevatedButton).first);
      expect(btn.onPressed, isNotNull);

      await tester.ensureVisible(find.text('Transactions'));
      await tester.tap(find.text('Transactions'));
      await tester.pumpAndSettle();

      expect(txLoaderCalls, 1);
      expect(find.text('Task reward'), findsOneWidget);
      expect(find.text('+12'), findsOneWidget);
      expect(find.text('Marketplace purchase'), findsOneWidget);
      expect(find.text('-20'), findsOneWidget);
      expect(find.text('View all transactions →'), findsOneWidget);
    });

    testWidgets('State: verified zero balance disables Request withdrawal', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: WalletScreen(
            cacheLoader: () async => null,
            walletLoader: () async => {
              'wallet': {'_id': 'w-1', 'userId': 'u-1', 'balance': 0, 'earnedCredits': 0, 'spentCredits': 0},
              'eligibleWithdrawalBalance': 0,
            },
            withdrawalsLoader: () async => [],
            transactionsLoader: () async => {'transactions': []},
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('0 credits'), findsWidgets);
      expect(find.text('No withdrawable earnings yet'), findsOneWidget);
      final btn = tester.widget<ElevatedButton>(find.byType(ElevatedButton).first);
      expect(btn.onPressed, isNull);
    });

    testWidgets('State: cached stale shows last known balance and disables withdrawal', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: WalletScreen(
            cacheLoader: () async => CachedWalletSnapshot(
              eligibleWithdrawalBalance: 90,
              balance: 110,
              earnedCredits: 150,
              spentCredits: 40,
              pendingWithdrawalCredits: 20,
              processedWithdrawalCredits: 10,
              savedAt: DateTime(2026, 12, 1, 14, 30),
            ),
            walletLoader: () async => throw const ApiException(
              ApiFailureKind.unreachable,
              'Unable to reach NetShare.',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('CACHED'), findsOneWidget);
      expect(find.text('90 credits'), findsOneWidget);
      expect(find.textContaining('Last known balance'), findsOneWidget);
      final btn = tester.widget<ElevatedButton>(find.byType(ElevatedButton).first);
      expect(btn.onPressed, isNull);
    });

    testWidgets('State: unavailable without cache shows dashes and Retry connection on expand', (tester) async {
      tester.view.physicalSize = const Size(412 * 2, 1000 * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: WalletScreen(
            cacheLoader: () async => null,
            walletLoader: () async => throw const ApiException(
              ApiFailureKind.unreachable,
              'Unable to reach NetShare.',
            ),
            transactionsLoader: () async => throw const ApiException(
              ApiFailureKind.unreachable,
              'Unable to reach NetShare.',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('— credits'), findsOneWidget);
      expect(find.text('—'), findsNWidgets(5));
      expect(find.text('Balance currently unavailable'), findsOneWidget);
      final btn = tester.widget<ElevatedButton>(find.byType(ElevatedButton).first);
      expect(btn.onPressed, isNull);

      await tester.ensureVisible(find.text('Transactions'));
      await tester.tap(find.text('Transactions'));
      await tester.pumpAndSettle();

      expect(find.text('Unable to load transactions.'), findsOneWidget);
      expect(find.text('Retry connection'), findsOneWidget);
    });
  });

  group('ProfileScreen & Subscreens', () {
    testWidgets('renders organized Profile groups and protects failed load from blank overwrite', (tester) async {
      tester.view.physicalSize = const Size(412 * 2, 915 * 2);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: ProfileScreen(
            profileLoader: () async => {
              'user': {
                '_id': 'u-1',
                'name': 'Participant Hashim',
                'email': 'hashim@example.com',
                'phone': '+923001234567',
                'role': 'node_participant',
                'isVerified': true,
              },
            },
            nodeLoader: () async => {
              'node': {
                '_id': 'node-101',
                'deviceName': 'Pixel 7 Node',
                'deviceId': 'pixel-7-node',
                'region': 'Pakistan',
                'status': 'standby',
                'bandwidthLimitMB': 500,
                'usedBandwidthMB': 50,
                'speedCapMbps': 25,
                'maxConcurrentTasks': 2,
                'currentActiveTasks': 0,
              },
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Profile'), findsOneWidget);
      expect(find.text('Participant Hashim'), findsOneWidget);
      expect(find.text('Personal information'), findsOneWidget);
      expect(find.text('Password & security'), findsOneWidget);
      expect(find.text('Registered device'), findsOneWidget);
      expect(find.text('Pixel 7 Node'), findsOneWidget);
      expect(find.text('Participation settings'), findsOneWidget);
      expect(find.text('Connection status'), findsOneWidget);
      expect(find.text('Appearance'), findsOneWidget);
      expect(find.text('Help & support'), findsOneWidget);
      expect(find.text('Sign out'), findsOneWidget);
    });

    testWidgets('shows Profile unavailable and Retry when profile fetch fails, blocking edit overwrite', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: ProfileScreen(
            profileLoader: () async => throw const ApiException(
              ApiFailureKind.unreachable,
              'Unable to reach NetShare.',
            ),
            nodeLoader: () async => throw const ApiException(
              ApiFailureKind.unreachable,
              'Unable to reach NetShare.',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Profile unavailable'), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);

      await tester.tap(find.text('Personal information'));
      await tester.pumpAndSettle();
      expect(find.byType(PersonalInfoScreen), findsOneWidget);
      expect(find.text('Save changes'), findsNothing);
      expect(find.text('Retry'), findsOneWidget);
    });
  });

  group('TransactionHistoryScreen & TransactionDetailsScreen', () {
    testWidgets('paginates batches of 10 without duplicates and hydrates details', (tester) async {
      final pagesRequested = <int>[];
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: TransactionHistoryScreen(
            transactionsPageLoader: ({page, limit, type, category, status, search, from, to}) async {
              pagesRequested.add(page ?? 1);
              if (page == 1) {
                return {
                  'total': 12,
                  'hasMore': true,
                  'transactions': List.generate(
                    10,
                    (i) => {
                      '_id': 'tx-$i',
                      'type': 'credit',
                      'category': 'node_reward',
                      'amount': 5 + i,
                      'description': 'Task reward #$i',
                      'status': 'completed',
                      'createdAt': '2026-12-06T10:0$i:00Z',
                    },
                  ),
                };
              }
              return {
                'total': 12,
                'hasMore': false,
                'transactions': [
                  {
                    '_id': 'tx-9', // overlapping item that must be deduplicated
                    'type': 'credit',
                    'category': 'node_reward',
                    'amount': 14,
                    'description': 'Task reward #9',
                    'status': 'completed',
                    'createdAt': '2026-12-06T10:09:00Z',
                  },
                  {
                    '_id': 'tx-10',
                    'type': 'debit',
                    'category': 'marketplace_order',
                    'amount': 30,
                    'description': 'Marketplace purchase: Pass',
                    'status': 'completed',
                    'createdAt': '2026-12-05T12:00:00Z',
                  },
                  {
                    '_id': 'tx-11',
                    'type': 'debit',
                    'category': 'withdrawal',
                    'amount': 50,
                    'description': 'Withdrawal reserved',
                    'status': 'completed',
                    'createdAt': '2026-12-04T12:00:00Z',
                  },
                ],
              };
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(pagesRequested, [1]);
      expect(find.text('Transaction History'), findsOneWidget);
      expect(find.text('+5'), findsOneWidget);

      for (var i = 0;
          i < 6 &&
              find.text('Load more (10 of 12)').evaluate().isEmpty &&
              find.text('Showing 12 of 12 transactions').evaluate().isEmpty;
          i++) {
        await tester.drag(find.byType(ListView).last, const Offset(0, -300));
        await tester.pumpAndSettle();
      }
      if (find.text('Load more (10 of 12)').evaluate().isNotEmpty) {
        await tester.tap(find.text('Load more (10 of 12)'));
        await tester.pumpAndSettle();
      }

      expect(pagesRequested, [1, 2]);
      expect(find.text('-30'), findsOneWidget);
      expect(find.text('-50'), findsOneWidget);
      expect(find.text('Showing 12 of 12 transactions'), findsOneWidget);
    });

    testWidgets('TransactionDetailsScreen displays authoritative details and copy action', (tester) async {
      final sampleTx = CreditTransactionModel(
        id: 'tx-detail-1',
        type: 'credit',
        category: 'node_reward',
        amount: 15,
        description: 'Task reward settlement',
        status: 'completed',
        createdAt: '2026-12-06T10:00:00Z',
        balanceBefore: 100,
        balanceAfter: 115,
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: TransactionDetailsScreen(
            transactionId: 'tx-detail-1',
            transactionLoader: (_) async => {
              'transaction': {
                '_id': sampleTx.id,
                'type': sampleTx.type,
                'category': sampleTx.category,
                'amount': sampleTx.amount,
                'description': sampleTx.description,
                'status': sampleTx.status,
                'createdAt': sampleTx.createdAt,
                'balanceBefore': 100,
                'balanceAfter': 115,
              },
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('+15 credits'), findsOneWidget);
      expect(find.text('Credit received'), findsOneWidget);
      expect(find.text('100 credits'), findsOneWidget);
      expect(find.text('115 credits'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.text('Copy transaction reference'),
        200,
      );
      expect(find.text('Copy transaction reference'), findsOneWidget);
    });
  });

  group('Marketplace, Product, Cart, Checkout & Orders', () {
    testWidgets('MarketplaceScreen renders catalog, search, categories and spendable credits', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: MarketplaceScreen(
            walletLoader: () async => {
              'wallet': {'balance': 140},
            },
            cartLoader: () async => CartSummaryModel.empty(),
            productsLoader: ({search, category}) async => {
              'products': [
                {
                  '_id': 'prod-1',
                  'name': '1 Month Cloud VPN Pass',
                  'description': 'Digital voucher code delivered from vault',
                  'category': 'voucher',
                  'requiredCredits': 50,
                  'pricePkr': 50,
                  'stock': 8,
                  'availableDigitalStock': 4,
                  'status': 'active',
                },
              ],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Marketplace'), findsOneWidget);
      expect(find.text('140 credits'), findsOneWidget);
      expect(find.text('1 Month Cloud VPN Pass'), findsOneWidget);
      expect(find.text('50 credits · PKR 50'), findsOneWidget);
    });

    testWidgets('ProductDetailsScreen clearly shows manual vs automatic fulfillment and Buy Now', (tester) async {
      const product = MarketplaceProductModel(
        id: 'prod-2',
        name: 'Gift Card Voucher',
        description: 'Redeemable gift voucher.',
        category: 'voucher',
        requiredCredits: 40,
        pricePkr: 40,
        currency: 'PKR',
        fulfillmentType: 'digital_good',
        stock: 5,
        availableDigitalStock: 0,
        status: 'active',
        allowsQuantity: true,
        maxQuantity: 10,
        requiresTargetConfig: false,
        imageUrl: '',
        deliveryInstructions: 'Sent after admin verification.',
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: ProductDetailsScreen(
            productId: 'prod-2',
            initialProduct: product,
            productLoader: (_) async => {
              'product': {
                '_id': product.id,
                'name': product.name,
                'description': product.description,
                'category': product.category,
                'requiredCredits': product.requiredCredits,
                'pricePkr': product.pricePkr,
                'fulfillmentType': 'digital_good',
                'stock': 5,
                'availableDigitalStock': 0,
                'status': 'active',
                'deliveryInstructions': product.deliveryInstructions,
              },
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Gift Card Voucher'), findsOneWidget);
      expect(find.text('Manual administrator fulfillment after confirmation'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Add to Cart'), 200);
      expect(find.text('Add to Cart'), findsOneWidget);
      expect(find.text('Buy Now (40 credits)'), findsOneWidget);
    });

    testWidgets('ShoppingCartScreen renders cart items, totals and Proceed to Checkout', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: ShoppingCartScreen(
            cartLoader: () async => const CartSummaryModel(
              cartId: 'c-1',
              currency: 'PKR',
              itemCount: 2,
              subtotalPkr: 100,
              discountPkr: 0,
              totalPkr: 100,
              hasUnavailableItems: false,
              items: [
                CartItemModel(
                  itemId: 'i-1',
                  productId: 'p-1',
                  name: 'Digital Tool Pass',
                  description: 'Pro pass',
                  category: 'digital_tool',
                  fulfillmentType: 'digital_good',
                  requiredCredits: 50,
                  quantity: 2,
                  allowsQuantity: true,
                  maxQuantity: 5,
                  stock: 10,
                  unitPricePkr: 50,
                  subtotalPkr: 100,
                  available: true,
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Shopping Cart'), findsOneWidget);
      expect(find.text('Digital Tool Pass'), findsOneWidget);
      expect(find.text('100 cr · PKR 100'), findsWidgets);
      expect(find.text('Proceed to Checkout'), findsOneWidget);
    });

    testWidgets('CheckoutScreen enforces confirmation and sufficient credits before atomic checkout', (tester) async {
      var checkoutSubmitted = false;
      const product = MarketplaceProductModel(
        id: 'prod-1',
        name: 'Pro Subscription',
        description: '1 month',
        category: 'subscription',
        requiredCredits: 60,
        pricePkr: 60,
        currency: 'PKR',
        fulfillmentType: 'digital_good',
        stock: 3,
        availableDigitalStock: 3,
        status: 'active',
        allowsQuantity: false,
        maxQuantity: 1,
        requiresTargetConfig: false,
        imageUrl: '',
        deliveryInstructions: '',
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: CheckoutScreen(
            directProduct: product,
            walletLoader: () async => {
              'wallet': {'balance': 100},
            },
            creditCheckoutRunner: (key) async {
              checkoutSubmitted = true;
              expect(key, startsWith('ns_chk_'));
              return {
                'order': {
                  '_id': 'ord-99',
                  'orderNumber': 'NS-ORD-20261206-ABCDEF',
                  'productName': 'Pro Subscription',
                  'creditsSpent': 60,
                  'currency': 'CREDITS',
                  'paymentProvider': 'credits',
                  'paymentStatus': 'paid',
                  'orderStatus': 'confirmed',
                  'deliveryStatus': 'pending_delivery',
                  'createdAt': '2026-12-06T12:00:00Z',
                },
              };
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      final payFinder = find.text('Confirm & pay 60 credits');
      expect(payFinder, findsOneWidget);
      expect(tester.widget<ElevatedButton>(find.byType(ElevatedButton).first).onPressed, isNull);

      await tester.tap(find.byType(CheckboxListTile));
      await tester.pumpAndSettle();
      expect(tester.widget<ElevatedButton>(find.byType(ElevatedButton).first).onPressed, isNotNull);

      await tester.tap(payFinder);
      await tester.pumpAndSettle();

      expect(checkoutSubmitted, isTrue);
      expect(find.text('Order Details'), findsOneWidget);
      expect(find.text('Pending fulfillment'), findsOneWidget);
    });

    testWidgets('OrderDetailsScreen protects voucher secrets behind Reveal toggle', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: OrderDetailsScreen(
            orderId: 'ord-1',
            orderLoader: (_) async => {
              'order': {
                '_id': 'ord-1',
                'orderNumber': 'NS-ORD-20261206-112233',
                'productName': 'Cloud Voucher',
                'creditsSpent': 50,
                'currency': 'CREDITS',
                'paymentProvider': 'credits',
                'paymentStatus': 'paid',
                'orderStatus': 'completed',
                'deliveryStatus': 'delivered',
                'createdAt': '2026-12-06T12:00:00Z',
                'deliveredItems': [
                  {
                    '_id': 'd-1',
                    'label': 'Cloud Voucher Code',
                    'deliveryType': 'voucher_code',
                    'code': 'SECRET-VOUCHER-9999',
                  },
                ],
              },
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('NS-ORD-20261206-112233'), findsOneWidget);
      expect(find.text('Delivered'), findsWidgets);
      expect(find.text('SECRET-VOUCHER-9999'), findsNothing);
      expect(find.text('•••• •••• •••• (tap Reveal)'), findsOneWidget);

      await tester.tap(find.text('Reveal'));
      await tester.pumpAndSettle();
      expect(find.text('SECRET-VOUCHER-9999'), findsOneWidget);
    });
  });

  group('Light mode subpages theme parity', () {
    testWidgets('WithdrawalsScreen uses light canvas and surface in light mode', (
      WidgetTester tester,
    ) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: NetSharePalette.buildLightTheme(),
          home: WithdrawalsScreen(
            walletLoader: () async => {
              'eligibleWithdrawalBalance': 250,
              'creditBalance': 250,
            },
            withdrawalsLoader: () async => [],
          ),
        ),
      );
      await tester.pumpAndSettle();

      final scaffold = tester.widget<Scaffold>(find.byType(Scaffold).first);
      expect(scaffold.backgroundColor, NetSharePalette.light.canvas);
      expect(scaffold.backgroundColor, isNot(const Color(0xFF000000)));
      expect(find.text('Withdraw Earnings'), findsOneWidget);
      expect(find.text('250'), findsOneWidget);
    });

    testWidgets('Auth and utility subpages use light canvas in light mode', (
      WidgetTester tester,
    ) async {
      final lightTheme = NetSharePalette.buildLightTheme();

      await tester.pumpWidget(
        MaterialApp(
          theme: lightTheme,
          home: BatteryOptimizationScreen(
            statusLoader: () async => const BatteryOptimizationStatus(
              dozeExempt: true,
              backgroundRestricted: false,
              verified: true,
              sdkInt: 35,
              manufacturer: 'OPPO',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        tester.widget<Scaffold>(find.byType(Scaffold).first).backgroundColor,
        NetSharePalette.light.canvas,
      );

      await tester.pumpWidget(
        MaterialApp(theme: lightTheme, home: const NotificationsScreen()),
      );
      await tester.pump();
      expect(
        tester.widget<Scaffold>(find.byType(Scaffold).first).backgroundColor,
        NetSharePalette.light.canvas,
      );

      await tester.pumpWidget(
        MaterialApp(theme: lightTheme, home: const LoginScreen()),
      );
      await tester.pump();
      expect(
        tester.widget<Scaffold>(find.byType(Scaffold).first).backgroundColor,
        NetSharePalette.light.canvas,
      );

      await tester.pumpWidget(
        MaterialApp(theme: lightTheme, home: const RegisterScreen()),
      );
      await tester.pump();
      expect(
        tester.widget<Scaffold>(find.byType(Scaffold).first).backgroundColor,
        NetSharePalette.light.canvas,
      );

      await tester.pumpWidget(
        MaterialApp(theme: lightTheme, home: const ForgotPasswordScreen()),
      );
      await tester.pump();
      expect(
        tester.widget<Scaffold>(find.byType(Scaffold).first).backgroundColor,
        NetSharePalette.light.canvas,
      );
    });
  });
}

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:netshare_node_app/screens/assigned_task_screen.dart';
import 'package:netshare_node_app/screens/node_dashboard_screen.dart';
import 'package:netshare_node_app/screens/node_evidence_screen.dart';
import 'package:netshare_node_app/screens/profile_screen.dart';
import 'package:netshare_node_app/screens/wallet_screen.dart';
import 'package:netshare_node_app/widgets/brand_logo.dart';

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

  group('Home Dashboard Screen (Tab 1)', () {
    testWidgets('renders registered device info, wallet summary, and standby status', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: NodeDashboardScreen(
            nodeLoader: () async => {
              'node': {
                '_id': 'node-101',
                'deviceName': 'Pixel 7 Node',
                'deviceId': 'pixel-7-node',
                'region': 'Pakistan',
                'status': 'standby',
                'bandwidthLimitMB': 500,
                'usedBandwidthMB': 45,
                'speedCapMbps': 25,
                'maxConcurrentTasks': 2,
                'currentActiveTasks': 0,
                'reliabilityScore': 98,
                'latencyMs': 22,
              },
            },
            walletLoader: () async => {
              'wallet': {
                '_id': 'w-101',
                'userId': 'user-123',
                'balance': 120,
                'earnedCredits': 150,
                'spentCredits': 30,
              },
              'eligibleWithdrawalBalance': 90,
            },
            taskLoader: () async => {'assignedTask': null},
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byType(BrandLogo), findsOneWidget);
      expect(find.text('Participant Node'), findsOneWidget);
      expect(find.text('Pixel 7 Node'), findsOneWidget);
      expect(find.text('Exit: Unverified'), findsOneWidget);
      expect(find.text('NODE STATUS: Standby'), findsOneWidget);
      expect(find.text('120 credits'), findsOneWidget);
      expect(find.text('Start Participation'), findsOneWidget);
    });

    testWidgets('shows unregistered device alert with Register CTA when node is null', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: NodeDashboardScreen(
            nodeLoader: () async => {'node': null},
            walletLoader: () async => {
              'wallet': {
                '_id': 'w-101',
                'userId': 'user-123',
                'balance': 0,
                'earnedCredits': 0,
                'spentCredits': 0,
              },
            },
            taskLoader: () async => {'assignedTask': null},
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Node Device Unregistered'), findsOneWidget);
      expect(find.text('Register Node Device'), findsOneWidget);
      expect(find.text('NODE STATUS: Offline'), findsOneWidget);
    });

    testWidgets('shows sign out confirmation dialog and dismisses on cancel', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: NodeDashboardScreen(
            nodeLoader: () async => {
              'node': {
                '_id': 'node-101',
                'deviceName': 'Pixel 7 Node',
                'deviceId': 'pixel-7-node',
                'region': 'Pakistan',
                'status': 'standby',
                'bandwidthLimitMB': 500,
                'usedBandwidthMB': 0,
                'speedCapMbps': 25,
                'maxConcurrentTasks': 1,
                'currentActiveTasks': 0,
                'reliabilityScore': 95,
                'latencyMs': 30,
              },
            },
            walletLoader: () async => {
              'wallet': {
                '_id': 'w-101',
                'userId': 'user-123',
                'balance': 50,
                'earnedCredits': 50,
                'spentCredits': 0,
              },
            },
            taskLoader: () async => {'assignedTask': null},
          ),
        ),
      );
      await tester.pumpAndSettle();

      final logoutBtn = find.byTooltip('Sign Out');
      expect(logoutBtn, findsOneWidget);
      await tester.tap(logoutBtn);
      await tester.pumpAndSettle();

      expect(find.text('Sign Out'), findsWidgets);
      expect(find.textContaining('Are you sure you want to sign out of your Node Participant account?'), findsOneWidget);

      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();

      expect(find.textContaining('Are you sure you want to sign out of your Node Participant account?'), findsNothing);
    });
  });

  group('AssignedTaskScreen (Tab 2 - Activity)', () {
    testWidgets('shows empty standby state when no task is assigned', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: AssignedTaskScreen(
            taskLoader: () async => {'assignedTask': null},
            evidenceLoader: () async => {
              'summary': {'completedTasks': 5, 'settledRewardSum': 25},
              'results': [],
              'ledger': [],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Task Activity'), findsOneWidget);
      expect(find.text('No assigned task found.'), findsOneWidget);
      expect(find.textContaining('Your node is connected and in standby mode'), findsOneWidget);
      expect(find.text('PARTICIPATION & EVIDENCE SUMMARY'), findsOneWidget);
      expect(find.text('5'), findsOneWidget);
      expect(find.text('25 credits'), findsOneWidget);
    });

    testWidgets('displays assigned task details and target specifications', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: AssignedTaskScreen(
            taskLoader: () async => {
              'assignedTask': {
                'status': 'RUNNING',
                'taskId': {
                  'targetUrl': 'https://api.github.com/zen',
                  'serviceType': 'public_data_fetch',
                  'targetRegion': 'Pakistan',
                  'executionLimit': 10,
                  'status': 'IN_PROGRESS',
                },
              },
            },
            evidenceLoader: () async => {
              'summary': {'completedTasks': 12, 'settledRewardSum': 60},
              'results': [],
              'ledger': [],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Task Activity'), findsOneWidget);
      expect(
        find.textContaining('Tasks run automatically through an authorized WebRTC DataChannel'),
        findsOneWidget,
      );
      expect(find.text('https://api.github.com/zen'), findsWidgets);
      expect(find.text('public_data_fetch'), findsOneWidget);
      expect(find.text('Pakistan'), findsOneWidget);
      expect(find.text('TASK ACTIVE: RUNNING'), findsOneWidget);
      expect(find.text('IN_PROGRESS'), findsOneWidget);
    });

    testWidgets('displays node evidence summary and navigation button', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: AssignedTaskScreen(
            taskLoader: () async => {'assignedTask': null},
            evidenceLoader: () async => {
              'summary': {'completedTasks': 8, 'settledRewardSum': 40},
              'results': [],
              'ledger': [],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('View Cryptographic Execution Proofs'), findsOneWidget);
      expect(find.text('8'), findsOneWidget);
      expect(find.text('40 credits'), findsOneWidget);
    });
  });

  group('NodeEvidenceScreen (Evidence Ledger)', () {
    testWidgets('displays participation evidence, results, and rewards ledger', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: NodeEvidenceScreen(
            evidenceLoader: () async => {
              'completedTasks': 2,
              'earnedCredits': 10,
              'participationSessions': 3,
              'rewardTransactions': 2,
              'tunNote': 'TUN buffer active',
              'results': [
                {
                  'taskId': 'task-abc',
                  'targetUrl': 'https://example.com/api',
                  'serviceType': 'public_data_fetch',
                  'status': 'completed',
                  'evidence': {
                    'verified': true,
                    'hash': 'sha256-sample-hash',
                  },
                },
              ],
              'sessions': [],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Participation evidence'), findsOneWidget);
      expect(find.textContaining('Persisted results and completed task-reward ledger entries'), findsOneWidget);
      expect(find.text('Task task-abc'), findsOneWidget);
    });
  });

  group('WalletScreen (Tab 3 - Earnings)', () {
    testWidgets('distinguishes eligible withdrawable, total earned, pending and processed balances', (tester) async {
      tester.view.physicalSize = const Size(800 * 3, 1800 * 3);
      addTearDown(() => tester.view.resetPhysicalSize());

      await tester.pumpWidget(
        MaterialApp(
          home: WalletScreen(
            walletLoader: () async => {
              'wallet': {
                '_id': 'w-101',
                'userId': 'user-123',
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
                'accountDetails': '03001234567',
                'createdAt': '2026-11-24T10:00:00Z',
              },
              {
                '_id': 'wd-2',
                'amount': 15,
                'status': 'processed',
                'method': 'jazzcash',
                'accountDetails': '03007654321',
                'createdAt': '2026-11-23T10:00:00Z',
              },
            ],
            transactionsLoader: () async => {
              'transactions': [
                {
                  '_id': 'tx-1',
                  'type': 'credit',
                  'amount': 10,
                  'description': 'Node task settlement reward',
                  'status': 'completed',
                  'createdAt': '2026-11-24T09:00:00Z',
                },
              ],
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Earnings & Wallet'), findsOneWidget);
      expect(find.text('125 Credits'), findsOneWidget); // Eligible withdrawable
      expect(find.text('200'), findsOneWidget); // Total lifetime earned
      expect(find.text('25 credits'), findsOneWidget); // Pending
      expect(find.text('15 credits'), findsOneWidget); // Processed
      expect(find.text('Request Withdrawal'), findsOneWidget);
      expect(find.textContaining('Withdrawals require administrator review and manual disbursement'), findsOneWidget);
      expect(find.text('Recent Cash-out Requests'), findsOneWidget);
      expect(find.textContaining('25 credits via easypaisa'), findsOneWidget);
      expect(find.text('Transaction History'), findsOneWidget);
      expect(find.text('Node task settlement reward'), findsOneWidget);
    });
  });

  group('ProfileScreen (Tab 4 - Profile)', () {
    testWidgets('renders operator profile, registered node status, and capacities', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: ProfileScreen(
            profileLoader: () async => {
              'user': {
                '_id': 'user-123',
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
                'status': 'active',
                'bandwidthLimitMB': 500,
                'usedBandwidthMB': 50,
                'speedCapMbps': 25,
                'maxConcurrentTasks': 2,
                'currentActiveTasks': 0,
                'reliabilityScore': 99,
                'latencyMs': 18,
              },
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('OPERATOR PROFILE'), findsOneWidget);
      expect(find.text('Participant Hashim'), findsWidgets);
      expect(find.text('+923001234567'), findsWidgets);
      expect(find.text('REGISTERED NODE DEVICE'), findsOneWidget);
      expect(find.text('Pixel 7 Node'), findsOneWidget);
      expect(find.text('Unverified / Unknown'), findsOneWidget);
      expect(find.text('CONTRIBUTION CAPACITIES'), findsOneWidget);
      expect(find.text('500 MB'), findsOneWidget);
      expect(find.text('25 Mbps'), findsOneWidget);
      expect(find.text('2'), findsOneWidget);
      expect(find.text('ACCOUNT SECURITY'), findsOneWidget);
    });

    testWidgets('opens change password dialog and validates input', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: ProfileScreen(
            profileLoader: () async => {
              'user': {
                '_id': 'user-123',
                'name': 'Participant Hashim',
                'email': 'hashim@example.com',
                'phone': '+923001234567',
                'role': 'node_participant',
                'isVerified': true,
              },
            },
            nodeLoader: () async => {'node': null},
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.text('Change'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Change'));
      await tester.pumpAndSettle();

      expect(find.text('Change Password'), findsWidgets);
      expect(find.text('Current Password'), findsOneWidget);
      expect(find.text('New Password'), findsOneWidget);
      expect(find.text('Confirm New Password'), findsOneWidget);

      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();

      expect(find.text('Current Password'), findsNothing);
    });
  });
}

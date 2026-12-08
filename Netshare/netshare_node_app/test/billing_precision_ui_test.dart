import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/models/credit_transaction_model.dart';
import 'package:netshare_node_app/models/wallet_model.dart';
import 'package:netshare_node_app/screens/add_funds_screen.dart';
import 'package:netshare_node_app/screens/node_evidence_screen.dart';
import 'package:netshare_node_app/screens/transaction_details_screen.dart';
import 'package:netshare_node_app/services/wallet_cache_service.dart';

void main() {
  test('WalletModel, CreditTransactionModel, and CachedWalletSnapshot preserve fractional credits', () {
    expect(formatCredits(12), '12');
    expect(formatCredits(8.4), '8.4');
    expect(formatCredits(8.400000000000002), '8.4');

    final wallet = WalletModel.fromJson({
      '_id': 'w1',
      'userId': 'u1',
      'balance': 8.4,
      'earnedCredits': 16.8,
      'withdrawableCredits': 8.4,
      'spentCredits': 0,
    });
    expect(wallet.balance, 8.4);
    expect(wallet.earnedCredits, 16.8);
    expect(wallet.withdrawableCredits, 8.4);

    final tx = CreditTransactionModel.fromJson({
      '_id': 'tx1',
      'type': 'credit',
      'category': 'node_reward',
      'amount': 8.4,
      'balanceBefore': 0,
      'balanceAfter': 8.4,
      'description': 'Task reward (70% of 12 credits)',
      'status': 'completed',
      'createdAt': DateTime.now().toIso8601String(),
      'settlement': {
        'eligibleExecutionChargeCredits': 12,
        'nodeRevenueSharePercent': 70,
        'nodeRewardCredits': 8.4,
        'platformAllocationCredits': 3.6,
        'settlementStatus': 'settled',
      },
    });
    expect(tx.signedAmountText, '+8.4');
    expect(tx.balanceAfter, 8.4);

    final snap = CachedWalletSnapshot.fromJson(CachedWalletSnapshot(
      eligibleWithdrawalBalance: 8.4,
      balance: 8.4,
      earnedCredits: 16.8,
      spentCredits: 0,
      pendingWithdrawalCredits: 0,
      processedWithdrawalCredits: 0,
      savedAt: DateTime.fromMillisecondsSinceEpoch(0),
    ).toJson());
    expect(snap.eligibleWithdrawalBalance, 8.4);
    expect(snap.earnedCredits, 16.8);
  });

  testWidgets('TransactionDetailsScreen and NodeEvidenceScreen display revenue share breakdown', (tester) async {
    final tx = CreditTransactionModel.fromJson({
      '_id': 'tx_rev_1',
      'type': 'credit',
      'category': 'node_reward',
      'amount': 8.4,
      'balanceBefore': 0,
      'balanceAfter': 8.4,
      'description': 'Task reward',
      'status': 'completed',
      'createdAt': '2026-12-08T05:14:30.000Z',
      'settlement': {
        'eligibleExecutionChargeCredits': 12,
        'nodeRevenueSharePercent': 70,
        'nodeRewardCredits': 8.4,
        'platformAllocationCredits': 3.6,
        'settlementStatus': 'settled',
      },
    });

    await tester.pumpWidget(
      MaterialApp(
        home: TransactionDetailsScreen(
          transactionId: 'tx_rev_1',
          initialTransaction: tx,
          transactionLoader: (_) async => {'transaction': {'_id': 'tx_rev_1', 'type': 'credit', 'category': 'node_reward', 'amount': 8.4, 'description': 'Task reward', 'status': 'completed', 'createdAt': '2026-12-08T05:14:30.000Z', 'settlement': tx.settlement}},
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('+8.4 credits'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('REVENUE SHARE BREAKDOWN'), 200);
    expect(find.text('REVENUE SHARE BREAKDOWN'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('3.6 credits'), 200);
    expect(find.text('70%'), findsOneWidget);
    expect(find.text('3.6 credits'), findsOneWidget);

    await tester.pumpWidget(
      MaterialApp(
        home: NodeEvidenceScreen(
          initialSection: EvidenceSection.tasks,
          evidenceLoader: () async => {
            'completedTasks': 1,
            'earnedCredits': 8.4,
            'participationSessions': 1,
            'rewardTransactions': 1,
            'results': [
              {
                'taskId': 't1',
                'serviceType': 'PUBLIC_DATA_FETCH',
                'targetUrl': 'https://example.com',
                'success': true,
                'completedAt': '2026-12-08T05:14:30.000Z',
                'observedExitCountry': 'Pakistan',
                'bandwidthUsedMB': 0.19,
                'rewardEarned': 8.4,
                'settlement': {
                  'eligibleExecutionChargeCredits': 12,
                  'nodeRevenueSharePercent': 70,
                  'nodeRewardCredits': 8.4,
                  'platformAllocationCredits': 3.6,
                  'settlementStatus': 'settled',
                },
                'evidence': {'hasResult': true, 'httpStatus': 200, 'metrics': {}},
              },
            ],
            'sessions': [],
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('8.4 cr'), findsOneWidget);
    expect(find.text('+8.4 cr'), findsOneWidget);
  });

  testWidgets('AddFundsScreen renders packages, quote breakdown and bank destination safely', (tester) async {
    tester.view.physicalSize = const Size(800, 2200);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    await tester.pumpWidget(
      MaterialApp(
        home: AddFundsScreen(
          currentBalance: 250,
          configLoader: () async => {
            'currency': 'PKR',
            'conversionRatePkrPerCredit': 2,
            'minTopUpCredits': 50,
            'maxTopUpCredits': 50000,
            'creditPackages': [
              {'credits': 100, 'bonusCredits': 0, 'label': 'Starter'},
              {'credits': 500, 'bonusCredits': 25, 'label': 'Promo'},
            ],
            'methods': {
              'safepay': {'available': true, 'isSandbox': true},
              'manualBank': {
                'available': true,
                'destination': {
                  'bankName': 'Meezan Bank',
                  'accountTitle': 'NetShare Tech',
                  'accountNumber': '123456789',
                  'iban': 'PK00MEZN00123456789',
                },
              },
            },
          },
          quoteLoader: (credits, method) async => {
            'quote': {
              'quoteReference': 'QT-TEST-1',
              'requestedCredits': credits,
              'bonusCredits': credits == 500 ? 25 : 0,
              'totalCreditsToReceive': credits == 500 ? 525 : credits,
              'conversionRatePkrPerCredit': 2,
              'feePkr': 0,
              'totalPayablePkr': credits * 2,
              'currency': 'PKR',
            },
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Available balance: 250 credits'), findsOneWidget);
    expect(find.text('2 PKR / credit'), findsOneWidget);
    expect(find.text('PKR 1000'), findsOneWidget);
    expect(find.text('525 credits'), findsOneWidget);
    expect(find.text('Continue to Safepay'), findsOneWidget);

    await tester.tap(find.text('Bank Transfer'));
    await tester.pumpAndSettle();
    expect(find.text('Meezan Bank'), findsOneWidget);
    expect(find.text('Submit Request'), findsOneWidget);
  });
}

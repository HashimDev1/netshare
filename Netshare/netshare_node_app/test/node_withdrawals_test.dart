import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/screens/withdrawals_screen.dart';

void main() {
  testWidgets(
    'withdrawal wallet displays eligible balance and owned history',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: WithdrawalsScreen(
            walletLoader: () async => {
              'wallet': {'balance': 90},
              'eligibleWithdrawalBalance': 90,
            },
            withdrawalsLoader: () async => [
              {
                '_id': 'r1',
                'amount': 12,
                'status': 'pending',
                'method': 'jazzcash',
                'adminNote': 'Awaiting verification',
              },
            ],
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('90'), findsOneWidget);
      expect(find.text('12 credits — pending'), findsOneWidget);
      expect(find.textContaining('Awaiting verification'), findsOneWidget);
    },
  );

  testWidgets(
    'withdrawal validates amount, eligibility and account details before API writes',
    (tester) async {
      var submitCalls = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: WithdrawalsScreen(
            walletLoader: () async => {
              'wallet': {'balance': 90},
              'eligibleWithdrawalBalance': 90,
            },
            withdrawalsLoader: () async => [],
            withdrawalSubmitter: ({
              required int amount,
              required String method,
              required String accountDetails,
              required String requestId,
            }) async {
              submitCalls++;
              return {'success': true};
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Submit with empty inputs
      await tester.tap(find.text('Submit withdrawal'));
      await tester.pumpAndSettle();
      expect(
        find.text('Enter a whole amount from 1 to 1000000.'),
        findsOneWidget,
      );
      expect(submitCalls, 0);

      // Enter amount exceeding eligible balance
      await tester.enterText(find.byType(TextFormField).first, '91');
      await tester.tap(find.text('Submit withdrawal'));
      await tester.pumpAndSettle();
      expect(find.text('Insufficient eligible earnings.'), findsOneWidget);
      expect(submitCalls, 0);

      // Enter short account details
      await tester.enterText(find.byType(TextFormField).first, '50');
      await tester.enterText(find.byType(TextFormField).last, 'abc');
      await tester.tap(find.text('Submit withdrawal'));
      await tester.pumpAndSettle();
      expect(
        find.text('Enter valid account details (5–120 characters).'),
        findsOneWidget,
      );
      expect(submitCalls, 0);
    },
  );

  testWidgets(
    'ambiguous withdrawal failures retain the same idempotency key',
    (tester) async {
      final keys = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: WithdrawalsScreen(
            walletLoader: () async => {
              'wallet': {'balance': 90},
              'eligibleWithdrawalBalance': 90,
            },
            withdrawalsLoader: () async => [],
            withdrawalSubmitter: ({
              required int amount,
              required String method,
              required String accountDetails,
              required String requestId,
            }) async {
              keys.add(requestId);
              throw Exception('Network timeout: retry later');
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(TextFormField).first, '25');
      await tester.enterText(
        find.byType(TextFormField).last,
        'PK36SCBL000012345678',
      );

      // First attempt
      await tester.tap(find.text('Submit withdrawal'));
      await tester.pumpAndSettle();

      // Second attempt (retry)
      await tester.tap(find.text('Submit withdrawal'));
      await tester.pumpAndSettle();

      expect(keys.length, 2);
      expect(keys[0], keys[1], reason: 'Idempotency key must be retained across retries');
      expect(find.textContaining('Network timeout'), findsOneWidget);
    },
  );

  testWidgets(
    'withdrawal form supports bank transfer, easypaisa and jazzcash channels',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: WithdrawalsScreen(
            walletLoader: () async => {
              'wallet': {'balance': 100},
              'eligibleWithdrawalBalance': 100,
            },
            withdrawalsLoader: () async => [],
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Bank transfer'), findsOneWidget);
      await tester.tap(find.text('Bank transfer'));
      await tester.pumpAndSettle();

      expect(find.text('Easypaisa'), findsWidgets);
      expect(find.text('JazzCash'), findsWidgets);
    },
  );

  testWidgets(
    'successful withdrawal submission invokes submitter with correct parameters and clears inputs',
    (tester) async {
      var submittedAmount = 0;
      var submittedMethod = '';
      var submittedAccount = '';
      await tester.pumpWidget(
        MaterialApp(
          home: WithdrawalsScreen(
            walletLoader: () async => {
              'wallet': {'balance': 200},
              'eligibleWithdrawalBalance': 200,
            },
            withdrawalsLoader: () async => [],
            withdrawalSubmitter: ({
              required int amount,
              required String method,
              required String accountDetails,
              required String requestId,
            }) async {
              submittedAmount = amount;
              submittedMethod = method;
              submittedAccount = accountDetails;
              return {'success': true, 'status': 'pending'};
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(TextFormField).first, '75');
      await tester.enterText(
        find.byType(TextFormField).last,
        '03001234567 Muhammad Hashim',
      );

      await tester.tap(find.text('Submit withdrawal'));
      await tester.pumpAndSettle();

      expect(submittedAmount, 75);
      expect(submittedMethod, 'bank_transfer');
      expect(submittedAccount, '03001234567 Muhammad Hashim');

      final amountField =
          tester.widget<TextFormField>(find.byType(TextFormField).first);
      expect(amountField.controller?.text, '');
    },
  );
}

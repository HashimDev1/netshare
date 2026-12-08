import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/models/credit_transaction_model.dart';
import 'package:netshare_node_app/models/marketplace_models.dart';
import 'package:netshare_node_app/screens/checkout_screen.dart';
import 'package:netshare_node_app/screens/transaction_details_screen.dart';

void main() {
  test('MarketplaceOrderModel parses masked digital deliverables and demo flags accurately', () {
    final order = MarketplaceOrderModel.fromJson({
      '_id': 'ord_123',
      'orderNumber': 'NS-ORD-20261207-AABB11',
      'productName': '[DEMO] Gift Voucher',
      'paymentProvider': 'credits',
      'paymentStatus': 'paid',
      'orderStatus': 'completed',
      'deliveryStatus': 'delivered',
      'creditsSpent': 25,
      'isDemoOrder': true,
      'deliveredItems': [
        {
          '_id': 'del_1',
          'productName': '[DEMO] Gift Voucher',
          'deliveryType': 'voucher_code',
          'label': 'Demo Voucher #1',
          'code': '',
          'codeMasked': '••••••••1001',
          'hasCode': true,
          'notes': 'Redeem in sandbox only.',
          'licenseTerms': 'Demo License',
          'isDemo': true,
        }
      ],
    });

    expect(order.isDemoOrder, isTrue);
    expect(order.deliveredItems, hasLength(1));
    expect(order.deliveredItems.first.hasCode, isTrue);
    expect(order.deliveredItems.first.code, isEmpty);
    expect(order.deliveredItems.first.codeMasked, '••••••••1001');
    expect(order.deliveredItems.first.licenseTerms, 'Demo License');
  });

  testWidgets('CheckoutScreen completes credit redemption and shows Purchase Successful confirmation', (tester) async {
    const product = MarketplaceProductModel(
      id: 'prod_1',
      name: '[DEMO] Voucher Pass',
      description: 'Demo test pass',
      category: 'voucher',
      requiredCredits: 30,
      pricePkr: 300,
      currency: 'PKR',
      fulfillmentType: 'digital_good',
      stock: 5,
      availableDigitalStock: 2,
      status: 'active',
      allowsQuantity: true,
      maxQuantity: 10,
      requiresTargetConfig: false,
      imageUrl: '',
      deliveryInstructions: '',
      isDemo: true,
    );

    await tester.pumpWidget(
      MaterialApp(
        home: CheckoutScreen(
          directProduct: product,
          directQuantity: 1,
          walletLoader: () async => {
            'wallet': {'balance': 100}
          },
          creditCheckoutRunner: (_) async => {
            'order': {
              '_id': 'ord_confirm_1',
              'orderNumber': 'NS-ORD-20261207-999999',
              'productName': '[DEMO] Voucher Pass',
              'paymentProvider': 'credits',
              'paymentStatus': 'paid',
              'orderStatus': 'completed',
              'deliveryStatus': 'delivered',
              'creditsSpent': 30,
              'isDemoOrder': true,
              'deliveredItems': [
                {
                  '_id': 'del_confirm_1',
                  'productName': '[DEMO] Voucher Pass',
                  'deliveryType': 'voucher_code',
                  'label': 'Demo Voucher',
                  'code': 'NS-DEMO-9999',
                  'codeMasked': '••••••••9999',
                  'hasCode': true,
                  'notes': 'Activate online.',
                  'licenseTerms': 'Single Sandbox Use',
                  'isDemo': true,
                }
              ],
            }
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Available: 100 credits'), findsOneWidget);
    await tester.tap(find.byType(CheckboxListTile));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Confirm & pay 30 credits'));
    await tester.pumpAndSettle();

    expect(find.text('Purchase Successful'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('YOUR DIGITAL PRODUCTS'), 200, scrollable: find.byType(Scrollable).first);
    await tester.pumpAndSettle();
    expect(find.text('YOUR DIGITAL PRODUCTS'), findsOneWidget);

    await tester.scrollUntilVisible(find.text('Reveal'), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.text('Reveal'));
    await tester.pumpAndSettle();
    expect(find.text('NS-DEMO-9999'), findsOneWidget);
    expect(find.text('License terms: Single Sandbox Use'), findsOneWidget);

    await tester.scrollUntilVisible(find.text('Continue shopping'), 200, scrollable: find.byType(Scrollable).first);
    expect(find.text('Continue shopping'), findsOneWidget);
  });

  testWidgets('TransactionDetailsScreen navigates to related Marketplace OrderDetailsScreen', (tester) async {
    final tx = CreditTransactionModel(
      id: 'tx_market_1',
      type: 'debit',
      amount: 30,
      balanceBefore: 100,
      balanceAfter: 70,
      description: 'Marketplace purchase: Voucher Pass',
      status: 'completed',
      createdAt: '2026-12-07T18:00:00Z',
      orderId: 'ord_tx_1',
      relatedOrder: const {
        '_id': 'ord_tx_1',
        'orderNumber': 'NS-ORD-20261207-TX1',
        'productName': 'Voucher Pass',
        'orderStatus': 'completed',
      },
    );

    await tester.pumpWidget(
      MaterialApp(
        home: TransactionDetailsScreen(
          transactionId: tx.id,
          initialTransaction: tx,
          transactionLoader: (_) async => {
            'transaction': {
              '_id': tx.id,
              'type': 'debit',
              'amount': 30,
              'balanceBefore': 100,
              'balanceAfter': 70,
              'description': tx.description,
              'status': 'completed',
              'createdAt': tx.createdAt,
              'orderId': 'ord_tx_1',
              'order': tx.relatedOrder,
            }
          },
          orderLoader: (_) async => {
            'order': {
              '_id': 'ord_tx_1',
              'orderNumber': 'NS-ORD-20261207-TX1',
              'productName': 'Voucher Pass',
              'paymentProvider': 'credits',
              'paymentStatus': 'paid',
              'orderStatus': 'pending_delivery',
              'deliveryStatus': 'pending_delivery',
              'creditsSpent': 30,
              'deliveredItems': [],
            }
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('100 credits'), findsOneWidget);
    expect(find.text('70 credits'), findsOneWidget);

    await tester.scrollUntilVisible(find.text('Voucher Pass'), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.text('Voucher Pass'));
    await tester.pumpAndSettle();

    await tester.scrollUntilVisible(find.text('Awaiting Digital Delivery'), 200, scrollable: find.byType(Scrollable).first);
    expect(find.text('Awaiting Digital Delivery'), findsOneWidget);
  });

  testWidgets('Test J: OrderDetailsScreen displays identical backend subscription credentials with masked password and reveal toggle', (tester) async {
    final demoOrder = MarketplaceOrderModel.fromJson({
      '_id': 'ord_sub_demo_1',
      'orderNumber': 'NS-ORD-20261208-SUB1',
      'productName': '1x Gemini Advanced Subscription',
      'paymentProvider': 'safepay',
      'paymentStatus': 'paid',
      'orderStatus': 'completed',
      'deliveryStatus': 'delivered',
      'totalPkr': 500,
      'isDemoOrder': true,
      'deliveredItems': [
        {
          '_id': 'del_sub_1',
          'productName': 'Gemini Advanced Subscription',
          'deliveryType': 'account_login',
          'label': 'Gemini Advanced Subscription (Demo)',
          'loginEmail': 'ns-demo-abc123def456@example.com',
          'loginPassword': 'NsDemo#SecretPass99!',
          'loginPasswordMasked': '••••••••••••',
          'hasPassword': true,
          'subscriptionReference': 'NS-SUB-20261208-AABB11CC',
          'notes': 'FYP sandbox demonstration credentials.',
          'isDemo': true,
        }
      ],
    });

    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: Text(demoOrder.fulfillmentLabel),
            ),
          ),
        ),
      ),
    );
    expect(find.text('Delivered'), findsOneWidget);

    await tester.pumpWidget(
      MaterialApp(
        home: TransactionDetailsScreen(
          transactionId: 'tx_sub_1',
          initialTransaction: CreditTransactionModel(
            id: 'tx_sub_1',
            type: 'debit',
            amount: 500,
            balanceBefore: 0,
            balanceAfter: 0,
            description: 'Safepay order confirmed',
            status: 'completed',
            createdAt: '2026-12-08T04:00:00Z',
            orderId: 'ord_sub_demo_1',
            relatedOrder: {
              '_id': 'ord_sub_demo_1',
              'orderNumber': 'NS-ORD-20261208-SUB1',
              'productName': '1x Gemini Advanced Subscription',
              'orderStatus': 'completed',
            },
          ),
          transactionLoader: (_) async => {
            'transaction': {
              '_id': 'tx_sub_1',
              'type': 'debit',
              'amount': 500,
              'description': 'Safepay order confirmed',
              'status': 'completed',
              'createdAt': '2026-12-08T04:00:00Z',
              'orderId': 'ord_sub_demo_1',
              'order': {
                '_id': 'ord_sub_demo_1',
                'orderNumber': 'NS-ORD-20261208-SUB1',
                'productName': '1x Gemini Advanced Subscription',
                'orderStatus': 'completed',
              },
            }
          },
          orderLoader: (_) async => {
            'order': {
              '_id': 'ord_sub_demo_1',
              'orderNumber': 'NS-ORD-20261208-SUB1',
              'productName': '1x Gemini Advanced Subscription',
              'paymentProvider': 'safepay',
              'paymentStatus': 'paid',
              'orderStatus': 'completed',
              'deliveryStatus': 'delivered',
              'totalPkr': 500,
              'isDemoOrder': true,
              'deliveredItems': [
                {
                  '_id': 'del_sub_1',
                  'productName': 'Gemini Advanced Subscription',
                  'deliveryType': 'account_login',
                  'label': 'Gemini Advanced Subscription (Demo)',
                  'loginEmail': 'ns-demo-abc123def456@example.com',
                  'loginPassword': 'NsDemo#SecretPass99!',
                  'loginPasswordMasked': '••••••••••••',
                  'hasPassword': true,
                  'subscriptionReference': 'NS-SUB-20261208-AABB11CC',
                  'notes': 'FYP sandbox demonstration credentials.',
                  'isDemo': true,
                }
              ],
            }
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.scrollUntilVisible(find.text('1x Gemini Advanced Subscription'), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.text('1x Gemini Advanced Subscription'));
    await tester.pumpAndSettle();

    await tester.scrollUntilVisible(find.text('ns-demo-abc123def456@example.com'), 200, scrollable: find.byType(Scrollable).first);
    expect(find.text('Ref: NS-SUB-20261208-AABB11CC'), findsOneWidget);
    expect(find.text('ns-demo-abc123def456@example.com'), findsOneWidget);
    expect(find.text('••••••••••••'), findsOneWidget);
    expect(find.text('NsDemo#SecretPass99!'), findsNothing);

    await tester.scrollUntilVisible(find.text('Reveal'), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.text('Reveal'));
    await tester.pumpAndSettle();
    expect(find.text('NsDemo#SecretPass99!'), findsOneWidget);
  });
}

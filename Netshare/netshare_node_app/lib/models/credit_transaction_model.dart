import 'wallet_model.dart';

class CreditTransactionModel {
  final String id;
  final String type;
  final String category;
  final num amount;
  final String currency;
  final int? amountMinor;
  final String provider;
  final String description;
  final String status;
  final String createdAt;
  final String? orderId;
  final String? taskReference;
  final String? idempotencyKey;
  final Map<String, dynamic>? relatedOrder;
  final Map<String, dynamic>? relatedWithdrawal;
  final Map<String, dynamic>? settlement;
  final Map<String, dynamic>? metadata;
  final num? balanceBefore;
  final num? balanceAfter;

  CreditTransactionModel({
    required this.id,
    required this.type,
    this.category = 'other',
    required this.amount,
    this.currency = 'CREDITS',
    this.amountMinor,
    this.provider = 'internal',
    required this.description,
    required this.status,
    required this.createdAt,
    this.orderId,
    this.taskReference,
    this.idempotencyKey,
    this.relatedOrder,
    this.relatedWithdrawal,
    this.settlement,
    this.metadata,
    this.balanceBefore,
    this.balanceAfter,
  });

  bool get isCredit => type.toLowerCase() == 'credit';

  String get signedAmountText => '${isCredit ? '+' : '-'}${formatCredits(amount)}';

  String get friendlyTitle {
    final desc = description.trim();
    if (desc.isNotEmpty) return desc;
    return friendlyTypeLabel;
  }

  String get friendlyTypeLabel {
    switch (category.toLowerCase()) {
      case 'node_reward':
        return 'Node execution reward';
      case 'marketplace_order':
        return 'Marketplace redemption';
      case 'withdrawal':
        return isCredit ? 'Withdrawal refund' : 'Withdrawal request';
      case 'refund':
        return 'Refund';
      case 'promotional_bonus':
        return 'Promotional credit bonus';
      case 'topup':
        final provider = (metadata?['paymentProvider']?.toString() ?? '').toLowerCase();
        if (provider == 'safepay' || description.toLowerCase().contains('safepay')) {
          return 'Credit purchase — Safepay';
        }
        return 'Credit purchase — Bank transfer';
      case 'client_payment':
        return 'Payment settlement';
      case 'task_charge':
        return 'Task execution debit';
      case 'platform_commission':
        return 'Platform fee';
      case 'reconciliation_adjustment':
        return 'Reward adjustment';
      default:
        final lower = description.toLowerCase();
        if (lower.contains('task reward') || lower.contains('settlement')) {
          return 'Task reward';
        }
        if (lower.contains('participation')) return 'Participation reward';
        if (lower.contains('marketplace')) return 'Marketplace purchase';
        if (lower.contains('withdrawal') && lower.contains('refund')) {
          return 'Withdrawal refund';
        }
        if (lower.contains('withdrawal')) return 'Withdrawal request';
        if (lower.contains('refund')) return 'Refund';
        return isCredit ? 'Credit adjustment' : 'Account deduction';
    }
  }

  factory CreditTransactionModel.fromJson(Map<String, dynamic> json) {
    final rawOrder = json['order'] is Map
        ? Map<String, dynamic>.from(json['order'] as Map)
        : (json['orderId'] is Map
            ? Map<String, dynamic>.from(json['orderId'] as Map)
            : null);
    final resolvedOrderId = rawOrder != null
        ? (rawOrder['_id']?.toString() ?? rawOrder['id']?.toString())
        : json['orderId']?.toString();

    return CreditTransactionModel(
      id: json['_id']?.toString() ?? json['id']?.toString() ?? '',
      type: json['type']?.toString() ?? '',
      category: json['category']?.toString() ?? 'other',
      amount: json['amount'] as num? ?? 0,
      currency: json['currency']?.toString() ?? 'CREDITS',
      amountMinor: (json['amountMinor'] as num?)?.round(),
      provider: json['provider']?.toString() ?? 'internal',
      description: json['description']?.toString() ?? '',
      status: json['status']?.toString() ?? 'completed',
      createdAt: json['createdAt']?.toString() ?? '',
      orderId: (resolvedOrderId != null && resolvedOrderId.isNotEmpty)
          ? resolvedOrderId
          : null,
      taskReference: json['taskReference']?.toString() ??
          (json['taskId'] is String ? json['taskId'] as String : null),
      idempotencyKey: json['idempotencyKey']?.toString(),
      relatedOrder: rawOrder,
      relatedWithdrawal: json['relatedWithdrawal'] is Map
          ? Map<String, dynamic>.from(json['relatedWithdrawal'] as Map)
          : null,
      settlement: json['settlement'] is Map
          ? Map<String, dynamic>.from(json['settlement'] as Map)
          : null,
      metadata: json['metadata'] is Map
          ? Map<String, dynamic>.from(json['metadata'] as Map)
          : null,
      balanceBefore: json['balanceBefore'] as num?,
      balanceAfter: json['balanceAfter'] as num?,
    );
  }
}

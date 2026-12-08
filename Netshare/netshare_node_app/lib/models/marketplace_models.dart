class MarketplaceProductModel {
  final String id;
  final String name;
  final String description;
  final String category;
  final int requiredCredits;
  final double pricePkr;
  final String currency;
  final String fulfillmentType;
  final int stock;
  final int availableDigitalStock;
  final String status;
  final bool allowsQuantity;
  final int maxQuantity;
  final bool requiresTargetConfig;
  final String imageUrl;
  final String deliveryInstructions;
  final bool isDemo;

  const MarketplaceProductModel({
    required this.id,
    required this.name,
    required this.description,
    required this.category,
    required this.requiredCredits,
    required this.pricePkr,
    required this.currency,
    required this.fulfillmentType,
    required this.stock,
    required this.availableDigitalStock,
    required this.status,
    required this.allowsQuantity,
    required this.maxQuantity,
    required this.requiresTargetConfig,
    required this.imageUrl,
    required this.deliveryInstructions,
    this.isDemo = false,
  });

  bool get isAvailable => status == 'active' && stock > 0;

  bool get supportsAutomaticDelivery =>
      fulfillmentType == 'digital_good' && availableDigitalStock > 0;

  String get categoryLabel {
    switch (category) {
      case 'subscription':
        return 'Subscription';
      case 'voucher':
        return 'Gift Voucher';
      case 'digital_tool':
        return 'Digital Tool';
      case 'software':
        return 'Software';
      case 'testing_service':
        return 'Testing Service';
      case 'monitoring_plan':
        return 'Monitoring Plan';
      case 'credit_pack':
        return 'Credit Pack';
      default:
        return 'Digital Product';
    }
  }

  String get deliveryModeLabel {
    if (fulfillmentType == 'digital_good') {
      return availableDigitalStock > 0
          ? 'Automatic vault delivery when in stock ($availableDigitalStock ready)'
          : 'Manual administrator fulfillment after confirmation';
    }
    if (fulfillmentType == 'credit_topup') return 'Automatic account credit grant';
    return 'Managed service activation after confirmation';
  }

  factory MarketplaceProductModel.fromJson(Map<String, dynamic> json) {
    final reqCredits = (json['requiredCredits'] as num? ?? 0).round();
    final rawPkr = json['pricePkr'] as num?;
    return MarketplaceProductModel(
      id: json['_id']?.toString() ?? json['id']?.toString() ?? '',
      name: json['name']?.toString() ?? 'Marketplace Product',
      description: json['description']?.toString() ?? '',
      category: json['category']?.toString() ?? 'other',
      requiredCredits: reqCredits,
      pricePkr: (rawPkr ?? reqCredits).toDouble(),
      currency: json['currency']?.toString() ?? 'PKR',
      fulfillmentType: json['fulfillmentType']?.toString() ?? 'digital_good',
      stock: (json['stock'] as num? ?? 0).round(),
      availableDigitalStock: (json['availableDigitalStock'] as num? ?? 0).round(),
      status: json['status']?.toString() ?? 'active',
      allowsQuantity: json['allowsQuantity'] != false,
      maxQuantity: (json['maxQuantity'] as num? ?? 20).round(),
      requiresTargetConfig: json['requiresTargetConfig'] == true,
      imageUrl: json['imageUrl']?.toString() ?? '',
      deliveryInstructions: json['deliveryInstructions']?.toString() ?? '',
      isDemo: json['isDemo'] == true,
    );
  }
}

class CartItemModel {
  final String itemId;
  final String productId;
  final String name;
  final String description;
  final String category;
  final String fulfillmentType;
  final int requiredCredits;
  final int quantity;
  final bool allowsQuantity;
  final int maxQuantity;
  final int stock;
  final double unitPricePkr;
  final double subtotalPkr;
  final bool available;
  final String? unavailableReason;
  final Map<String, dynamic>? configSnapshot;

  const CartItemModel({
    required this.itemId,
    required this.productId,
    required this.name,
    required this.description,
    required this.category,
    required this.fulfillmentType,
    required this.requiredCredits,
    required this.quantity,
    required this.allowsQuantity,
    required this.maxQuantity,
    required this.stock,
    required this.unitPricePkr,
    required this.subtotalPkr,
    required this.available,
    this.unavailableReason,
    this.configSnapshot,
  });

  int get subtotalCredits => requiredCredits * quantity;

  factory CartItemModel.fromJson(Map<String, dynamic> json) {
    final qty = (json['quantity'] as num? ?? 1).round();
    final unitPkr = (json['unitPricePkr'] as num? ?? 0).toDouble();
    final reqCred = (json['requiredCredits'] as num? ?? unitPkr.round()).round();
    return CartItemModel(
      itemId: json['itemId']?.toString() ?? '',
      productId: json['productId']?.toString() ?? '',
      name: json['name']?.toString() ?? '',
      description: json['description']?.toString() ?? '',
      category: json['category']?.toString() ?? 'other',
      fulfillmentType: json['fulfillmentType']?.toString() ?? 'digital_good',
      requiredCredits: reqCred,
      quantity: qty,
      allowsQuantity: json['allowsQuantity'] != false,
      maxQuantity: (json['maxQuantity'] as num? ?? 20).round(),
      stock: (json['stock'] as num? ?? 0).round(),
      unitPricePkr: unitPkr,
      subtotalPkr: (json['subtotalPkr'] as num? ?? (unitPkr * qty)).toDouble(),
      available: json['available'] != false,
      unavailableReason: json['unavailableReason']?.toString(),
      configSnapshot: json['configSnapshot'] is Map
          ? Map<String, dynamic>.from(json['configSnapshot'] as Map)
          : null,
    );
  }
}

class CartSummaryModel {
  final String? cartId;
  final String currency;
  final List<CartItemModel> items;
  final int itemCount;
  final double subtotalPkr;
  final double discountPkr;
  final double totalPkr;
  final bool hasUnavailableItems;

  const CartSummaryModel({
    this.cartId,
    required this.currency,
    required this.items,
    required this.itemCount,
    required this.subtotalPkr,
    required this.discountPkr,
    required this.totalPkr,
    required this.hasUnavailableItems,
  });

  int get totalCredits => items
      .where((item) => item.available)
      .fold<int>(0, (sum, item) => sum + item.subtotalCredits);

  factory CartSummaryModel.empty() => const CartSummaryModel(
    currency: 'PKR',
    items: [],
    itemCount: 0,
    subtotalPkr: 0,
    discountPkr: 0,
    totalPkr: 0,
    hasUnavailableItems: false,
  );

  factory CartSummaryModel.fromJson(Map<String, dynamic> json) {
    final rawItems = json['items'] as List? ?? [];
    return CartSummaryModel(
      cartId: json['cartId']?.toString(),
      currency: json['currency']?.toString() ?? 'PKR',
      items: rawItems
          .whereType<Map>()
          .map((e) => CartItemModel.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
      itemCount: (json['itemCount'] as num? ?? 0).round(),
      subtotalPkr: (json['subtotalPkr'] as num? ?? 0).toDouble(),
      discountPkr: (json['discountPkr'] as num? ?? 0).toDouble(),
      totalPkr: (json['totalPkr'] as num? ?? 0).toDouble(),
      hasUnavailableItems: json['hasUnavailableItems'] == true,
    );
  }
}

class DeliveredDigitalItemModel {
  final String id;
  final String productName;
  final String deliveryType;
  final String label;
  final String code;
  final String codeMasked;
  final bool hasCode;
  final String loginEmail;
  final String loginPassword;
  final String loginPasswordMasked;
  final bool hasPassword;
  final String accessUrl;
  final String notes;
  final String expiryDate;
  final String licenseTerms;
  final String subscriptionReference;
  final String activationTimestamp;
  final bool isDemo;
  final String source;
  final String deliveredAt;

  const DeliveredDigitalItemModel({
    required this.id,
    required this.productName,
    required this.deliveryType,
    required this.label,
    required this.code,
    this.codeMasked = '',
    this.hasCode = false,
    required this.loginEmail,
    required this.loginPassword,
    this.loginPasswordMasked = '',
    this.hasPassword = false,
    required this.accessUrl,
    required this.notes,
    this.expiryDate = '',
    this.licenseTerms = '',
    this.subscriptionReference = '',
    this.activationTimestamp = '',
    this.isDemo = false,
    required this.source,
    required this.deliveredAt,
  });

  factory DeliveredDigitalItemModel.fromJson(Map<String, dynamic> json) {
    final rawCode = json['code']?.toString() ?? '';
    final rawCodeMasked = json['codeMasked']?.toString() ?? '';
    final rawPw = json['loginPassword']?.toString() ?? '';
    final rawPwMasked = json['loginPasswordMasked']?.toString() ?? '';
    return DeliveredDigitalItemModel(
      id: json['_id']?.toString() ?? '',
      productName: json['productName']?.toString() ?? '',
      deliveryType: json['deliveryType']?.toString() ?? 'voucher_code',
      label: json['label']?.toString() ?? '',
      code: rawCode,
      codeMasked: rawCodeMasked,
      hasCode: json['hasCode'] == true || rawCode.isNotEmpty || rawCodeMasked.isNotEmpty,
      loginEmail: json['loginEmail']?.toString() ?? '',
      loginPassword: rawPw,
      loginPasswordMasked: rawPwMasked,
      hasPassword: json['hasPassword'] == true || rawPw.isNotEmpty || rawPwMasked.isNotEmpty,
      accessUrl: json['accessUrl']?.toString() ?? '',
      notes: json['notes']?.toString() ?? '',
      expiryDate: json['expiryDate']?.toString() ?? '',
      licenseTerms: json['licenseTerms']?.toString() ?? '',
      subscriptionReference: json['subscriptionReference']?.toString() ?? '',
      activationTimestamp: json['activationTimestamp']?.toString() ?? '',
      isDemo: json['isDemo'] == true,
      source: json['source']?.toString() ?? 'admin_fulfillment',
      deliveredAt: json['deliveredAt']?.toString() ?? '',
    );
  }
}

class MarketplaceOrderModel {
  final String id;
  final String orderNumber;
  final String productName;
  final List<Map<String, dynamic>> items;
  final int creditsSpent;
  final double totalPkr;
  final String currency;
  final String paymentProvider;
  final String paymentStatus;
  final String orderStatus;
  final String deliveryStatus;
  final String fulfilmentNote;
  final String safepayCheckoutUrl;
  final String safepayTrackerToken;
  final List<DeliveredDigitalItemModel> deliveredItems;
  final bool isDemoOrder;
  final String createdAt;

  const MarketplaceOrderModel({
    required this.id,
    required this.orderNumber,
    required this.productName,
    required this.items,
    required this.creditsSpent,
    required this.totalPkr,
    required this.currency,
    required this.paymentProvider,
    required this.paymentStatus,
    required this.orderStatus,
    required this.deliveryStatus,
    required this.fulfilmentNote,
    required this.safepayCheckoutUrl,
    required this.safepayTrackerToken,
    required this.deliveredItems,
    this.isDemoOrder = false,
    required this.createdAt,
  });

  String get displayReference => orderNumber.isNotEmpty ? orderNumber : id;

  String get amountLabel => paymentProvider == 'safepay'
      ? 'PKR ${totalPkr.round()}'
      : '$creditsSpent credits';

  String get fulfillmentLabel {
    if (paymentStatus == 'refunded' || orderStatus == 'refunded') {
      return 'Refunded';
    }
    switch (deliveryStatus) {
      case 'delivered':
        return 'Delivered';
      case 'partially_delivered':
        return 'Partially delivered';
      case 'fulfillment_failed':
        return 'Fulfillment failed';
      case 'pending_delivery':
        return 'Awaiting delivery';
      default:
        return orderStatus == 'completed' || orderStatus == 'fulfilled'
            ? 'Delivered'
            : 'Processing';
    }
  }

  factory MarketplaceOrderModel.fromJson(Map<String, dynamic> json) {
    final rawItems = (json['items'] as List? ?? [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
    final rawDelivered = (json['deliveredItems'] as List? ?? [])
        .whereType<Map>()
        .map((e) => DeliveredDigitalItemModel.fromJson(Map<String, dynamic>.from(e)))
        .toList();

    return MarketplaceOrderModel(
      id: json['_id']?.toString() ?? json['id']?.toString() ?? '',
      orderNumber: json['orderNumber']?.toString() ?? '',
      productName: json['productName']?.toString() ?? 'Marketplace order',
      items: rawItems,
      creditsSpent: (json['creditsSpent'] as num? ?? 0).round(),
      totalPkr: (json['totalPkr'] as num? ?? 0).toDouble(),
      currency: json['currency']?.toString() ?? 'CREDITS',
      paymentProvider: json['paymentProvider']?.toString() ?? 'credits',
      paymentStatus: json['paymentStatus']?.toString() ?? 'pending',
      orderStatus: json['orderStatus']?.toString() ?? json['status']?.toString() ?? 'pending',
      deliveryStatus: json['deliveryStatus']?.toString() ?? 'not_applicable',
      fulfilmentNote: json['fulfilmentNote']?.toString() ?? '',
      safepayCheckoutUrl: json['safepayCheckoutUrl']?.toString() ?? '',
      safepayTrackerToken: json['safepayTrackerToken']?.toString() ?? '',
      deliveredItems: rawDelivered,
      isDemoOrder: json['isDemoOrder'] == true,
      createdAt: json['createdAt']?.toString() ?? '',
    );
  }
}

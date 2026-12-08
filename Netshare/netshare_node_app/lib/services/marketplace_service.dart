import 'package:flutter/foundation.dart';

import '../core/constants/api_constants.dart';
import '../models/marketplace_models.dart';
import 'api_service.dart';

/// Reactive cart & cross-tab financial sync notifier so Wallet, Marketplace,
/// and Orders update smoothly when any purchase or withdrawal happens.
class MarketplaceSync {
  MarketplaceSync._();

  static final ValueNotifier<CartSummaryModel> cart =
      ValueNotifier<CartSummaryModel>(CartSummaryModel.empty());

  static final ValueNotifier<int> financialRevision = ValueNotifier<int>(0);

  static void bumpFinancialRevision() {
    financialRevision.value++;
  }
}

class MarketplaceService {
  static Future<Map<String, dynamic>> getProducts({
    String? search,
    String? category,
  }) {
    final params = <String, String>{};
    if (search != null && search.trim().isNotEmpty) {
      params['search'] = search.trim();
    }
    if (category != null && category.isNotEmpty && category != 'all') {
      params['category'] = category;
    }
    final query = Uri(queryParameters: params.isEmpty ? null : params).query;
    final endpoint = query.isEmpty
        ? ApiConstants.marketplaceProducts
        : '${ApiConstants.marketplaceProducts}?$query';
    return ApiService.get(endpoint, auth: true);
  }

  static Future<Map<String, dynamic>> getProductById(String id) {
    return ApiService.get(
      '${ApiConstants.marketplaceProducts}/${Uri.encodeComponent(id)}',
      auth: true,
    );
  }

  static Future<CartSummaryModel> getCart() async {
    final res = await ApiService.get(ApiConstants.marketplaceCart, auth: true);
    final raw = res['cart'] is Map
        ? Map<String, dynamic>.from(res['cart'] as Map)
        : <String, dynamic>{};
    final summary = CartSummaryModel.fromJson(raw);
    MarketplaceSync.cart.value = summary;
    return summary;
  }

  static Future<CartSummaryModel> addCartItem({
    required String productId,
    int quantity = 1,
    Map<String, dynamic>? config,
  }) async {
    final res = await ApiService.post(
      ApiConstants.marketplaceCartItems,
      {
        'productId': productId,
        'quantity': quantity,
        if (config != null && config.isNotEmpty) 'config': config,
      },
      auth: true,
    );
    final raw = res['cart'] is Map
        ? Map<String, dynamic>.from(res['cart'] as Map)
        : <String, dynamic>{};
    final summary = CartSummaryModel.fromJson(raw);
    MarketplaceSync.cart.value = summary;
    return summary;
  }

  static Future<CartSummaryModel> updateCartItem({
    required String itemId,
    required int quantity,
  }) async {
    final res = await ApiService.patch(
      '${ApiConstants.marketplaceCartItems}/${Uri.encodeComponent(itemId)}',
      {'quantity': quantity},
      auth: true,
    );
    final raw = res['cart'] is Map
        ? Map<String, dynamic>.from(res['cart'] as Map)
        : <String, dynamic>{};
    final summary = CartSummaryModel.fromJson(raw);
    MarketplaceSync.cart.value = summary;
    return summary;
  }

  static Future<CartSummaryModel> removeCartItem(String itemId) async {
    final res = await ApiService.delete(
      '${ApiConstants.marketplaceCartItems}/${Uri.encodeComponent(itemId)}',
      auth: true,
    );
    final raw = res['cart'] is Map
        ? Map<String, dynamic>.from(res['cart'] as Map)
        : <String, dynamic>{};
    final summary = CartSummaryModel.fromJson(raw);
    MarketplaceSync.cart.value = summary;
    return summary;
  }

  static Future<CartSummaryModel> clearCart() async {
    final res = await ApiService.delete(ApiConstants.marketplaceCart, auth: true);
    final raw = res['cart'] is Map
        ? Map<String, dynamic>.from(res['cart'] as Map)
        : <String, dynamic>{};
    final summary = CartSummaryModel.fromJson(raw);
    MarketplaceSync.cart.value = summary;
    return summary;
  }

  static Future<Map<String, dynamic>> checkoutCartWithCredits({
    required String idempotencyKey,
    List<String>? selectedItemIds,
    Map<String, dynamic>? directItem,
  }) async {
    final res = await ApiService.post(
      ApiConstants.marketplaceCheckoutCredits,
      {
        'termsAccepted': true,
        'idempotencyKey': idempotencyKey,
        if (selectedItemIds != null && selectedItemIds.isNotEmpty)
          'selectedItemIds': selectedItemIds,
        if (directItem != null && directItem.isNotEmpty) 'directItem': directItem,
      },
      auth: true,
    );
    try {
      await getCart();
    } catch (_) {
      if (directItem == null && selectedItemIds == null) {
        MarketplaceSync.cart.value = CartSummaryModel.empty();
      }
    }
    MarketplaceSync.bumpFinancialRevision();
    return res;
  }

  static Future<Map<String, dynamic>> checkoutCartWithSafepay({
    required String idempotencyKey,
    List<String>? selectedItemIds,
    Map<String, dynamic>? directItem,
  }) {
    return ApiService.post(
      ApiConstants.marketplaceCheckoutSafepay,
      {
        'termsAccepted': true,
        'idempotencyKey': idempotencyKey,
        if (selectedItemIds != null && selectedItemIds.isNotEmpty)
          'selectedItemIds': selectedItemIds,
        if (directItem != null && directItem.isNotEmpty) 'directItem': directItem,
      },
      auth: true,
    );
  }

  static Future<Map<String, dynamic>> createDirectCreditOrder(
    String productId, {
    int quantity = 1,
  }) async {
    final res = await ApiService.post(
      ApiConstants.marketplaceOrders,
      {'productId': productId, 'quantity': quantity},
      auth: true,
    );
    MarketplaceSync.bumpFinancialRevision();
    return res;
  }

  static Future<Map<String, dynamic>> getMyOrders() {
    return ApiService.get(ApiConstants.marketplaceMyOrders, auth: true);
  }

  static Future<Map<String, dynamic>> getOrderById(
    String id, {
    bool masked = true,
  }) {
    final suffix = masked ? '?masked=1' : '';
    return ApiService.get(
      '${ApiConstants.marketplaceOrders}/${Uri.encodeComponent(id)}$suffix',
      auth: true,
    );
  }

  static Future<Map<String, dynamic>> revealOrderDeliveredItem(
    String orderId,
    String itemId,
  ) {
    return ApiService.post(
      '${ApiConstants.marketplaceOrders}/${Uri.encodeComponent(orderId)}/delivered/${Uri.encodeComponent(itemId)}/reveal',
      {},
      auth: true,
    );
  }

  static Future<Map<String, dynamic>> verifyOrderPayment(String id) async {
    final res = await ApiService.post(
      '${ApiConstants.marketplaceOrders}/${Uri.encodeComponent(id)}/verify',
      {},
      auth: true,
    );
    try {
      await getCart();
    } catch (_) {}
    MarketplaceSync.bumpFinancialRevision();
    return res;
  }

  static Future<Map<String, dynamic>> retryOrderPayment(String id) {
    return ApiService.post(
      '${ApiConstants.marketplaceOrders}/${Uri.encodeComponent(id)}/retry',
      {},
      auth: true,
    );
  }

  static Future<Map<String, dynamic>> cancelOrder(String id) {
    return ApiService.post(
      '${ApiConstants.marketplaceOrders}/${Uri.encodeComponent(id)}/cancel',
      {},
      auth: true,
    );
  }

  static Future<String> downloadOrderReceiptText(String id) {
    return ApiService.getText(
      '${ApiConstants.marketplaceOrders}/${Uri.encodeComponent(id)}/receipt',
      auth: true,
    );
  }
}

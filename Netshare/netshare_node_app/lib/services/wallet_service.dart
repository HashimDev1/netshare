import '../core/constants/api_constants.dart';
import 'api_service.dart';

class WalletService {
  static Future<Map<String, dynamic>> getWallet() {
    return ApiService.get(ApiConstants.wallet, auth: true);
  }

  static Future<Map<String, dynamic>> getTransactions({
    int? page,
    int? limit,
    String? type,
    String? category,
    String? status,
    String? search,
    DateTime? from,
    DateTime? to,
  }) {
    final params = <String, String>{};
    if (page != null) params['page'] = '$page';
    if (limit != null) params['limit'] = '$limit';
    if (type != null && type.isNotEmpty && type != 'all') params['type'] = type;
    if (category != null && category.isNotEmpty && category != 'all') {
      params['category'] = category;
    }
    if (status != null && status.isNotEmpty && status != 'all') {
      params['status'] = status;
    }
    if (search != null && search.trim().isNotEmpty) {
      params['search'] = search.trim();
    }
    if (from != null) params['from'] = from.toUtc().toIso8601String();
    if (to != null) params['to'] = to.toUtc().toIso8601String();

    final query = Uri(queryParameters: params.isEmpty ? null : params).query;
    final endpoint = query.isEmpty
        ? ApiConstants.transactions
        : '${ApiConstants.transactions}?$query';
    return ApiService.get(endpoint, auth: true);
  }

  static Future<Map<String, dynamic>> getTransactionById(String id) {
    return ApiService.get(
      '${ApiConstants.transactions}/${Uri.encodeComponent(id)}',
      auth: true,
    );
  }

  static Future<List<Map<String, dynamic>>> getWithdrawals() async {
    final data = await ApiService.get('${ApiConstants.wallet}/withdrawals', auth: true);
    final list = (data['withdrawals'] ?? data['requests']) as List? ?? [];
    return list.map((item) => Map<String, dynamic>.from(item as Map)).toList();
  }

  static Future<Map<String, dynamic>> submitWithdrawal({
    required int amount,
    required String method,
    required String accountDetails,
    required String requestId,
  }) {
    return ApiService.post(
      '${ApiConstants.wallet}/withdrawals',
      {
        'amount': amount,
        'method': method,
        'accountDetails': accountDetails,
        'requestId': requestId,
      },
      auth: true,
    );
  }

  static Future<Map<String, dynamic>> getTopUpConfig() {
    return ApiService.get(ApiConstants.topUpConfig, auth: true);
  }

  static Future<Map<String, dynamic>> createTopUpQuote({
    required int creditsRequested,
    required String paymentMethod,
  }) {
    return ApiService.post(
      ApiConstants.topUpQuote,
      {
        'creditsRequested': creditsRequested,
        'paymentMethod': paymentMethod,
      },
      auth: true,
    );
  }

  static Future<Map<String, dynamic>> initiateSafepayTopUp({
    String? quoteReference,
    required int creditsRequested,
    num? expectedAmountPkr,
    required String idempotencyKey,
  }) {
    return ApiService.post(
      ApiConstants.topUpSafepay,
      {
        'quoteReference': ?quoteReference,
        'creditsRequested': creditsRequested,
        'expectedAmountPkr': ?expectedAmountPkr,
        'idempotencyKey': idempotencyKey,
      },
      auth: true,
    );
  }

  static Future<Map<String, dynamic>> submitManualTopUp({
    required int creditsRequested,
    String? quoteReference,
    num? expectedAmountPkr,
    required String paymentMethod,
    required String referenceNumber,
    required String proofMime,
    required String proofBase64,
  }) {
    return ApiService.post(
      ApiConstants.topUps,
      {
        'amount': creditsRequested,
        'creditsRequested': creditsRequested,
        'quoteReference': ?quoteReference,
        'expectedAmountPkr': ?expectedAmountPkr,
        'paymentMethod': paymentMethod,
        'referenceNumber': referenceNumber,
        'proofMime': proofMime,
        'proofBase64': proofBase64,
      },
      auth: true,
    );
  }

  static Future<Map<String, dynamic>> verifyTopUp(String idOrRef) {
    return ApiService.post(
      '${ApiConstants.topUps}/${Uri.encodeComponent(idOrRef)}/verify',
      {},
      auth: true,
    );
  }

  static Future<List<Map<String, dynamic>>> getTopUps() async {
    final data = await ApiService.get(ApiConstants.topUps, auth: true);
    final list = data['requests'] as List? ?? [];
    return list.map((item) => Map<String, dynamic>.from(item as Map)).toList();
  }
}

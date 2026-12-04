import '../core/constants/api_constants.dart';
import 'api_service.dart';

class WalletService {
  static Future<Map<String, dynamic>> getWallet() {
    return ApiService.get(ApiConstants.wallet, auth: true);
  }

  static Future<Map<String, dynamic>> getTransactions() {
    return ApiService.get(ApiConstants.transactions, auth: true);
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
}

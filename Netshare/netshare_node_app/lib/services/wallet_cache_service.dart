import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';

class CachedWalletSnapshot {
  final num eligibleWithdrawalBalance;
  final num balance;
  final num earnedCredits;
  final num spentCredits;
  final num pendingWithdrawalCredits;
  final num processedWithdrawalCredits;
  final DateTime savedAt;

  const CachedWalletSnapshot({
    required this.eligibleWithdrawalBalance,
    required this.balance,
    required this.earnedCredits,
    required this.spentCredits,
    required this.pendingWithdrawalCredits,
    required this.processedWithdrawalCredits,
    required this.savedAt,
  });

  Map<String, dynamic> toJson() => {
    'eligibleWithdrawalBalance': eligibleWithdrawalBalance,
    'balance': balance,
    'earnedCredits': earnedCredits,
    'spentCredits': spentCredits,
    'pendingWithdrawalCredits': pendingWithdrawalCredits,
    'processedWithdrawalCredits': processedWithdrawalCredits,
    'savedAt': savedAt.toIso8601String(),
  };

  factory CachedWalletSnapshot.fromJson(Map<String, dynamic> json) {
    return CachedWalletSnapshot(
      eligibleWithdrawalBalance: json['eligibleWithdrawalBalance'] as num? ?? 0,
      balance: json['balance'] as num? ?? 0,
      earnedCredits: json['earnedCredits'] as num? ?? 0,
      spentCredits: json['spentCredits'] as num? ?? 0,
      pendingWithdrawalCredits: json['pendingWithdrawalCredits'] as num? ?? 0,
      processedWithdrawalCredits: json['processedWithdrawalCredits'] as num? ?? 0,
      savedAt: DateTime.tryParse(json['savedAt']?.toString() ?? '') ?? DateTime.now(),
    );
  }
}

class WalletCacheService {
  static const String _cacheKey = 'netshare_wallet_cache_v1';

  static Future<void> save(CachedWalletSnapshot snapshot) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_cacheKey, jsonEncode(snapshot.toJson()));
    } catch (_) {
      // Cache persistence is best-effort.
    }
  }

  static Future<CachedWalletSnapshot?> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_cacheKey);
      if (raw == null || raw.isEmpty) return null;
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return null;
      return CachedWalletSnapshot.fromJson(decoded);
    } catch (_) {
      return null;
    }
  }

  static Future<void> clear() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_cacheKey);
    } catch (_) {}
  }
}

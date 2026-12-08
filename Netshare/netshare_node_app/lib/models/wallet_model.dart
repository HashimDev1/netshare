String formatCredits(num? value) {
  if (value == null || !value.isFinite) return '0';
  final subunits = (value * 100).round();
  final normalized = subunits / 100.0;
  if (subunits % 100 == 0) {
    return (subunits ~/ 100).toString();
  }
  final text = normalized.toStringAsFixed(2);
  return text.replaceFirst(RegExp(r'0+$'), '').replaceFirst(RegExp(r'\.$'), '');
}

class WalletModel {
  final String id;
  final String userId;
  final num balance;
  final num earnedCredits;
  final num withdrawableCredits;
  final num spentCredits;
  final num purchasedCredits;
  final num promotionalCredits;

  WalletModel({
    required this.id,
    required this.userId,
    required this.balance,
    required this.earnedCredits,
    this.withdrawableCredits = 0,
    required this.spentCredits,
    this.purchasedCredits = 0,
    this.promotionalCredits = 0,
  });

  factory WalletModel.fromJson(Map<String, dynamic> json) {
    return WalletModel(
      id: json['_id']?.toString() ?? '',
      userId: json['userId']?.toString() ?? '',
      balance: json['balance'] as num? ?? 0,
      earnedCredits: json['earnedCredits'] as num? ?? 0,
      withdrawableCredits: json['withdrawableCredits'] as num? ?? 0,
      spentCredits: json['spentCredits'] as num? ?? 0,
      purchasedCredits: json['purchasedCredits'] as num? ?? 0,
      promotionalCredits: json['promotionalCredits'] as num? ?? 0,
    );
  }
}

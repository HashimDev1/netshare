import 'package:flutter/material.dart';

import '../core/theme/app_theme.dart';
import '../models/credit_transaction_model.dart';
import '../models/wallet_model.dart';
import '../services/wallet_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/status_badge.dart';
import 'withdrawals_screen.dart';

class WalletScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? walletLoader;
  final Future<List<Map<String, dynamic>>> Function()? withdrawalsLoader;
  final Future<Map<String, dynamic>> Function()? transactionsLoader;

  const WalletScreen({
    super.key,
    this.walletLoader,
    this.withdrawalsLoader,
    this.transactionsLoader,
  });

  @override
  State<WalletScreen> createState() => _WalletScreenState();
}

class _WalletScreenState extends State<WalletScreen> {
  WalletModel? wallet;
  num eligibleBalance = 0;
  List<CreditTransactionModel> transactions = [];
  List<Map<String, dynamic>> withdrawals = [];
  bool isLoading = true;
  String? errorMessage;

  @override
  void initState() {
    super.initState();
    loadWallet();
  }

  Future<void> loadWallet() async {
    setState(() {
      isLoading = true;
      errorMessage = null;
    });

    try {
      final walletData = await (widget.walletLoader ?? WalletService.getWallet)();
      final withdrawalsData = await (widget.withdrawalsLoader ?? WalletService.getWithdrawals)();
      final txData = await (widget.transactionsLoader ?? WalletService.getTransactions)();

      wallet = WalletModel.fromJson(walletData['wallet']);
      eligibleBalance = walletData['eligibleWithdrawalBalance'] ??
          walletData['wallet']?['withdrawableCredits'] ??
          wallet?.balance ??
          0;

      withdrawals = List<Map<String, dynamic>>.from(withdrawalsData);

      final txList = txData['transactions'] as List? ?? [];
      transactions = txList.map((e) => CreditTransactionModel.fromJson(e)).toList();
    } catch (e) {
      errorMessage = e.toString().replaceAll('Exception:', '').trim();
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  Color txColor(String type) {
    return type == 'credit' ? AppColors.emerald : AppColors.rose;
  }

  num get pendingWithdrawalCredits {
    num total = 0;
    for (final w in withdrawals) {
      final status = w['status']?.toString().toLowerCase();
      if (status == 'pending' || status == 'approved') {
        total += (w['amount'] as num? ?? 0);
      }
    }
    return total;
  }

  num get processedWithdrawalCredits {
    num total = 0;
    for (final w in withdrawals) {
      final status = w['status']?.toString().toLowerCase();
      if (status == 'processed') {
        total += (w['amount'] as num? ?? 0);
      }
    }
    return total;
  }

  Widget _buildStatBox({
    required String label,
    required String value,
    required IconData icon,
    required Color color,
  }) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text(
                  label.toUpperCase(),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: AppColors.textMuted,
                    fontSize: 10,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 0.5,
                  ),
                ),
              ),
              const SizedBox(width: 4),
              Container(
                width: 26,
                height: 26,
                decoration: BoxDecoration(
                  color: AppColors.surfaceElevated,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: AppColors.border),
                ),
                child: Icon(icon, color: color, size: 14),
              ),
            ],
          ),
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              color: AppColors.textPrimary,
              fontSize: 18,
              fontWeight: FontWeight.w900,
              letterSpacing: -0.3,
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'NETSHARE  /  FINANCE',
              style: TextStyle(
                color: AppColors.cyan.withValues(alpha: 0.8),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            const Text(
              'Earnings & Wallet',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w800,
                color: AppColors.textPrimary,
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            onPressed: loadWallet,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: isLoading
          ? const Center(child: CircularProgressIndicator(color: AppColors.cyan))
          : RefreshIndicator(
              color: AppColors.cyan,
              backgroundColor: AppColors.surface,
              onRefresh: loadWallet,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
                children: [
                  if (errorMessage != null)
                    Container(
                      margin: const EdgeInsets.only(bottom: 14),
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppColors.rose.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: AppColors.rose.withValues(alpha: 0.3)),
                      ),
                      child: Text(
                        errorMessage!,
                        style: const TextStyle(color: AppColors.rose, fontSize: 12),
                      ),
                    ),

                  // Hero: Available Withdrawable Balance Card
                  Container(
                    padding: const EdgeInsets.all(18),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            const Expanded(
                              child: Text(
                                'AVAILABLE WITHDRAWABLE CREDITS',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  color: AppColors.textMuted,
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: 0.8,
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            const StatusBadge(
                              text: 'WITHDRAWABLE',
                            ),
                          ],
                        ),
                        const SizedBox(height: 12),
                        Text(
                          '$eligibleBalance Credits',
                          style: const TextStyle(
                            color: AppColors.textPrimary,
                            fontSize: 32,
                            fontWeight: FontWeight.w900,
                            letterSpacing: -0.8,
                          ),
                        ),
                        const SizedBox(height: 4),
                        const Text(
                          'Accrued from node bandwidth contribution and verified task executions',
                          style: TextStyle(
                            color: AppColors.textMuted,
                            fontSize: 11.5,
                          ),
                        ),
                        const SizedBox(height: 18),
                        CustomButton(
                          text: 'Request Withdrawal',
                          icon: Icons.payments_outlined,
                          onPressed: () async {
                            await Navigator.push(
                              context,
                              MaterialPageRoute(
                                builder: (_) => const WithdrawalsScreen(),
                              ),
                            );
                            if (mounted) await loadWallet();
                          },
                        ),
                      ],
                    ),
                  ),

                  const SizedBox(height: 14),

                  // 2x2 Financial Metrics Grid
                  GridView.count(
                    crossAxisCount: 2,
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    crossAxisSpacing: 10,
                    mainAxisSpacing: 10,
                    childAspectRatio: 1.6,
                    children: [
                      _buildStatBox(
                        label: 'Total Earned',
                        value: '${wallet?.earnedCredits ?? 0}',
                        icon: Icons.trending_up_rounded,
                        color: AppColors.emerald,
                      ),
                      _buildStatBox(
                        label: 'Wallet Balance',
                        value: '${wallet?.balance ?? 0} credits',
                        icon: Icons.account_balance_wallet_rounded,
                        color: AppColors.cyan,
                      ),
                      _buildStatBox(
                        label: 'Pending Payouts',
                        value: '$pendingWithdrawalCredits credits',
                        icon: Icons.hourglass_top_rounded,
                        color: AppColors.amber,
                      ),
                      _buildStatBox(
                        label: 'Settled Payouts',
                        value: '$processedWithdrawalCredits credits',
                        icon: Icons.check_circle_outline_rounded,
                        color: AppColors.violet,
                      ),
                    ],
                  ),

                  const SizedBox(height: 14),

                  // Policy Notice Box
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: AppColors.surfaceElevated,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: const Row(
                      children: [
                        Icon(Icons.shield_outlined, color: AppColors.cyan, size: 16),
                        SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'Withdrawals require administrator review and manual disbursement to your designated account. Earned credits are reserved pending review.',
                            style: TextStyle(
                              color: AppColors.textMuted,
                              fontSize: 11,
                              height: 1.35,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),

                  // Recent Withdrawal Requests
                  if (withdrawals.isNotEmpty) ...[
                    const SizedBox(height: 24),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Expanded(
                          child: Text(
                            'Recent Cash-out Requests',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: AppColors.textPrimary,
                              fontSize: 15,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.2,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        GestureDetector(
                          onTap: () => Navigator.push(
                            context,
                            MaterialPageRoute(builder: (_) => const WithdrawalsScreen()),
                          ),
                          child: const Text(
                            'View All',
                            style: TextStyle(
                              color: AppColors.cyan,
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    ...withdrawals.take(3).map((w) {
                      final status = (w['status'] ?? 'pending').toString();
                      return Container(
                        margin: const EdgeInsets.only(bottom: 8),
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                        decoration: BoxDecoration(
                          color: AppColors.surface,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(color: AppColors.border),
                        ),
                        child: Row(
                          children: [
                            Container(
                              width: 32,
                              height: 32,
                              decoration: BoxDecoration(
                                color: AppColors.surfaceElevated,
                                borderRadius: BorderRadius.circular(8),
                                border: Border.all(color: AppColors.border),
                              ),
                              child: const Icon(Icons.payment_rounded, color: AppColors.cyan, size: 16),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    '${w['amount']} credits via ${(w['method'] ?? 'bank').toString().replaceAll('_', ' ')}',
                                    style: const TextStyle(
                                      color: AppColors.textPrimary,
                                      fontWeight: FontWeight.w700,
                                      fontSize: 13,
                                    ),
                                  ),
                                  if (w['adminNote'] != null && w['adminNote'].toString().isNotEmpty)
                                    Text(
                                      w['adminNote'].toString(),
                                      style: const TextStyle(color: AppColors.textMuted, fontSize: 11),
                                    ),
                                ],
                              ),
                            ),
                            StatusBadge(
                              text: status.toUpperCase(),
                            ),
                          ],
                        ),
                      );
                    }),
                  ],

                  const SizedBox(height: 24),

                  // Transaction History
                  const Text(
                    'Transaction History',
                    style: TextStyle(
                      color: AppColors.textPrimary,
                      fontSize: 15,
                      fontWeight: FontWeight.w800,
                      letterSpacing: -0.2,
                    ),
                  ),
                  const SizedBox(height: 10),
                  if (transactions.isEmpty)
                    Container(
                      padding: const EdgeInsets.all(24),
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: const Center(
                        child: Text(
                          'No transactions recorded yet.',
                          style: TextStyle(
                            color: AppColors.textMuted,
                            fontSize: 12.5,
                          ),
                        ),
                      ),
                    )
                  else
                    ...transactions.take(10).map((tx) {
                      final isCredit = tx.type == 'credit';
                      return Container(
                        margin: const EdgeInsets.only(bottom: 8),
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                        decoration: BoxDecoration(
                          color: AppColors.surface,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(color: AppColors.border),
                        ),
                        child: Row(
                          children: [
                            Container(
                              width: 32,
                              height: 32,
                              decoration: BoxDecoration(
                                color: (isCredit ? AppColors.emerald : AppColors.rose).withValues(alpha: 0.1),
                                borderRadius: BorderRadius.circular(8),
                                border: Border.all(
                                  color: (isCredit ? AppColors.emerald : AppColors.rose).withValues(alpha: 0.25),
                                ),
                              ),
                              child: Icon(
                                isCredit ? Icons.arrow_downward_rounded : Icons.arrow_upward_rounded,
                                color: isCredit ? AppColors.emerald : AppColors.rose,
                                size: 16,
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    tx.description.isNotEmpty ? tx.description : (isCredit ? 'Task Reward' : 'Withdrawal'),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      color: AppColors.textPrimary,
                                      fontWeight: FontWeight.w700,
                                      fontSize: 13,
                                    ),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    tx.status.toUpperCase(),
                                    style: const TextStyle(
                                      color: AppColors.textMuted,
                                      fontSize: 10,
                                      fontWeight: FontWeight.w600,
                                      letterSpacing: 0.5,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            Text(
                              '${isCredit ? '+' : '-'}${tx.amount} credits',
                              style: TextStyle(
                                color: isCredit ? AppColors.emerald : AppColors.rose,
                                fontWeight: FontWeight.w900,
                                fontSize: 14,
                              ),
                            ),
                          ],
                        ),
                      );
                    }),
                ],
              ),
            ),
    );
  }
}

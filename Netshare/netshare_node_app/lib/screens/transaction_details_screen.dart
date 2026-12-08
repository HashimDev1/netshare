import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/credit_transaction_model.dart';
import '../models/wallet_model.dart';
import '../services/wallet_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/netshare_ui.dart';
import '../widgets/status_badge.dart';
import 'orders_screen.dart';
import 'profile_subscreens.dart';
import 'withdrawals_screen.dart';

class TransactionDetailsScreen extends StatefulWidget {
  final String transactionId;
  final CreditTransactionModel? initialTransaction;
  final Future<Map<String, dynamic>> Function(String id)? transactionLoader;
  final Future<Map<String, dynamic>> Function(String id)? orderLoader;

  const TransactionDetailsScreen({
    super.key,
    required this.transactionId,
    this.initialTransaction,
    this.transactionLoader,
    this.orderLoader,
  });

  @override
  State<TransactionDetailsScreen> createState() => _TransactionDetailsScreenState();
}

class _TransactionDetailsScreenState extends State<TransactionDetailsScreen> {
  CreditTransactionModel? _transaction;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _transaction = widget.initialTransaction;
    _loadDetails();
  }

  Future<void> _loadDetails() async {
    if (widget.transactionId.isEmpty) {
      setState(() {
        _loading = false;
        if (_transaction == null) _error = 'Transaction identifier unavailable.';
      });
      return;
    }

    setState(() {
      _loading = _transaction == null;
      _error = null;
    });

    try {
      final res = await (widget.transactionLoader ?? WalletService.getTransactionById)(
        widget.transactionId,
      );
      final raw = res['transaction'];
      if (raw is Map) {
        final hydrated = CreditTransactionModel.fromJson(
          Map<String, dynamic>.from(raw),
        );
        if (!mounted) return;
        setState(() {
          _transaction = hydrated;
          _loading = false;
        });
      } else {
        if (!mounted) return;
        setState(() {
          _loading = false;
          if (_transaction == null) _error = 'Transaction details not found.';
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        if (_transaction == null) {
          _error = userFriendlyError(
            e,
            fallback: 'Unable to load transaction details.',
          );
        }
      });
    }
  }

  String _formatDateTime(String raw) {
    final parsed = DateTime.tryParse(raw)?.toLocal();
    if (parsed == null) return raw.isNotEmpty ? raw : 'Unavailable';
    final mm = parsed.month.toString().padLeft(2, '0');
    final dd = parsed.day.toString().padLeft(2, '0');
    final hh = parsed.hour.toString().padLeft(2, '0');
    final min = parsed.minute.toString().padLeft(2, '0');
    return '${parsed.year}-$mm-$dd $hh:$min';
  }

  Future<void> _copyReference(String value) async {
    await Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Transaction reference copied.')),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final tx = _transaction;

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Transaction details',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            onPressed: _loadDetails,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: SafeArea(
        child: _loading
            ? Center(child: CircularProgressIndicator(color: p.cyan))
            : tx == null
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: NetShareSurfaceBox(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              _error ?? 'Unable to load transaction details.',
                              textAlign: TextAlign.center,
                              style: TextStyle(color: p.textPrimary, fontSize: 14),
                            ),
                            const SizedBox(height: 16),
                            CustomButton(
                              text: 'Retry',
                              onPressed: _loadDetails,
                            ),
                          ],
                        ),
                      ),
                    ),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(20, 14, 20, 32),
                    children: [
                      NetShareSurfaceBox(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Text(
                                  tx.friendlyTypeLabel,
                                  style: TextStyle(
                                    color: p.textSecondary,
                                    fontSize: 13.5,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                StatusBadge(text: tx.status.toUpperCase()),
                              ],
                            ),
                            const SizedBox(height: 10),
                            Text(
                              '${tx.signedAmountText} credits',
                              style: TextStyle(
                                color: tx.isCredit ? p.emerald : p.textPrimary,
                                fontSize: 30,
                                fontWeight: FontWeight.w800,
                                letterSpacing: -0.5,
                              ),
                            ),
                            const SizedBox(height: 6),
                            Text(
                              tx.isCredit ? 'Credit received' : 'Credit deduction',
                              style: TextStyle(color: p.textMuted, fontSize: 12.5),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 18),
                      const NetShareSectionLabel('Ledger record'),
                      NetShareSurfaceBox(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                        child: Column(
                          children: [
                            NetShareListRow(
                              title: 'Description',
                              subtitle: tx.friendlyTitle,
                              showChevron: false,
                            ),
                            NetShareListRow(
                              title: 'Transaction reference',
                              subtitle: tx.id.isNotEmpty ? tx.id : 'Unavailable',
                              valueText: tx.id.isNotEmpty ? 'Copy' : null,
                              valueColor: p.cyan,
                              showChevron: false,
                              onTap: tx.id.isNotEmpty ? () => _copyReference(tx.id) : null,
                            ),
                            NetShareListRow(
                              title: 'Date & time',
                              valueText: _formatDateTime(tx.createdAt),
                              showChevron: false,
                            ),
                            NetShareListRow(
                              title: 'Status',
                              valueText: tx.status.isNotEmpty
                                  ? '${tx.status[0].toUpperCase()}${tx.status.substring(1)}'
                                  : 'Completed',
                              showChevron: false,
                              showDivider: tx.balanceBefore != null ||
                                  tx.balanceAfter != null ||
                                  tx.taskReference != null,
                            ),
                            if (tx.balanceBefore != null)
                              NetShareListRow(
                                title: 'Balance before',
                                valueText: '${formatCredits(tx.balanceBefore)} credits',
                                showChevron: false,
                                showDivider: tx.balanceAfter != null || tx.taskReference != null,
                              ),
                            if (tx.balanceAfter != null)
                              NetShareListRow(
                                title: 'Balance after',
                                valueText: '${formatCredits(tx.balanceAfter)} credits',
                                showChevron: false,
                                showDivider: tx.taskReference != null,
                              ),
                            if (tx.taskReference != null && tx.taskReference!.isNotEmpty)
                              NetShareListRow(
                                title: 'Related task reference',
                                subtitle: tx.taskReference,
                                showChevron: false,
                                showDivider: false,
                              ),
                          ],
                        ),
                      ),
                      if (tx.settlement != null || tx.metadata?['eligibleExecutionChargeCredits'] != null) ...[
                        const SizedBox(height: 18),
                        const NetShareSectionLabel('Revenue share breakdown'),
                        NetShareSurfaceBox(
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                          child: Column(
                            children: [
                              NetShareListRow(
                                title: 'Eligible execution charge',
                                valueText:
                                    '${formatCredits((tx.settlement?['eligibleExecutionChargeCredits'] ?? tx.metadata?['eligibleExecutionChargeCredits']) as num?)} credits',
                                showChevron: false,
                              ),
                              NetShareListRow(
                                title: 'Node revenue share',
                                valueText:
                                    '${tx.settlement?['nodeRevenueSharePercent'] ?? tx.metadata?['nodeRevenueSharePercent'] ?? 70}%',
                                showChevron: false,
                              ),
                              NetShareListRow(
                                title: 'Node reward',
                                valueText:
                                    '${formatCredits((tx.settlement?['nodeRewardCredits'] ?? tx.amount) as num?)} credits',
                                valueColor: p.emerald,
                                showChevron: false,
                              ),
                              NetShareListRow(
                                title: 'Platform allocation',
                                valueText:
                                    '${formatCredits((tx.settlement?['platformAllocationCredits'] ?? tx.metadata?['platformAllocationCredits']) as num?)} credits',
                                showChevron: false,
                              ),
                              NetShareListRow(
                                title: 'Settlement status',
                                valueText:
                                    (tx.settlement?['settlementStatus']?.toString() ?? tx.status).toUpperCase(),
                                valueColor: p.cyan,
                                showChevron: false,
                                showDivider: false,
                              ),
                            ],
                          ),
                        ),
                      ],
                      if (tx.relatedOrder != null || (tx.orderId != null && tx.orderId!.isNotEmpty)) ...[
                        const SizedBox(height: 18),
                        const NetShareSectionLabel('Related marketplace order'),
                        NetShareSurfaceBox(
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                          child: NetShareListRow(
                            title: tx.relatedOrder?['productName']?.toString() ?? 'Marketplace order',
                            subtitle:
                                'Order ${tx.relatedOrder?['orderNumber'] ?? tx.orderId} · ${tx.relatedOrder?['orderStatus'] ?? tx.relatedOrder?['paymentStatus'] ?? 'View details'}',
                            valueText: 'Open',
                            valueColor: p.cyan,
                            showDivider: false,
                            onTap: () {
                              final oid = tx.orderId ?? tx.relatedOrder?['_id']?.toString() ?? '';
                              if (oid.isEmpty) return;
                              Navigator.push(
                                context,
                                MaterialPageRoute(
                                  builder: (_) => OrderDetailsScreen(
                                    orderId: oid,
                                    orderLoader: widget.orderLoader,
                                  ),
                                ),
                              );
                            },
                          ),
                        ),
                      ],
                      if (tx.relatedWithdrawal != null) ...[
                        const SizedBox(height: 18),
                        const NetShareSectionLabel('Related withdrawal request'),
                        NetShareSurfaceBox(
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                          child: NetShareListRow(
                            title:
                                '${tx.relatedWithdrawal!['amount'] ?? tx.amount} credits · ${tx.relatedWithdrawal!['method'] ?? 'Payout'}',
                            subtitle:
                                'Status: ${tx.relatedWithdrawal!['status'] ?? 'pending'}',
                            valueText: 'Withdrawals',
                            valueColor: p.cyan,
                            showDivider: false,
                            onTap: () {
                              Navigator.push(
                                context,
                                MaterialPageRoute(
                                  builder: (_) => const WithdrawalsScreen(),
                                ),
                              );
                            },
                          ),
                        ),
                      ],
                      const SizedBox(height: 22),
                      if (tx.id.isNotEmpty) ...[
                        CustomButton(
                          text: 'Copy transaction reference',
                          outlined: true,
                          icon: Icons.copy_rounded,
                          onPressed: () => _copyReference(tx.id),
                        ),
                        const SizedBox(height: 10),
                      ],
                      CustomButton(
                        text: 'Contact support',
                        outlined: true,
                        icon: Icons.help_outline_rounded,
                        onPressed: () {
                          Navigator.push(
                            context,
                            MaterialPageRoute(builder: (_) => const HelpSupportScreen()),
                          );
                        },
                      ),
                    ],
                  ),
      ),
    );
  }
}

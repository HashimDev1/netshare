import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../models/credit_transaction_model.dart';
import '../models/wallet_model.dart';
import '../services/marketplace_service.dart';
import '../services/wallet_cache_service.dart';
import '../services/wallet_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/netshare_ui.dart';
import '../widgets/status_badge.dart';
import 'add_funds_screen.dart';
import 'marketplace_screen.dart';
import 'transaction_details_screen.dart';
import 'transaction_history_screen.dart';
import 'withdrawals_screen.dart';

enum WalletViewState {
  loading,
  verified,
  verifiedZero,
  cachedStale,
  unavailable,
}

class WalletScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? walletLoader;
  final Future<List<Map<String, dynamic>>> Function()? withdrawalsLoader;
  final Future<Map<String, dynamic>> Function()? transactionsLoader;
  final Future<CachedWalletSnapshot?> Function()? cacheLoader;
  final Future<void> Function(CachedWalletSnapshot snapshot)? cacheSaver;
  final VoidCallback? onOpenMarketplace;
  final bool embedded;

  const WalletScreen({
    super.key,
    this.walletLoader,
    this.withdrawalsLoader,
    this.transactionsLoader,
    this.cacheLoader,
    this.cacheSaver,
    this.onOpenMarketplace,
    this.embedded = false,
  });

  @override
  State<WalletScreen> createState() => _WalletScreenState();
}

class _WalletScreenState extends State<WalletScreen> {
  WalletViewState _state = WalletViewState.loading;
  WalletModel? _wallet;
  num? _eligibleWithdrawalBalance;
  num? _reservedCredits;
  num? _pendingWithdrawalCredits;
  num? _processedWithdrawalCredits;
  num? _pkrPerCredit;
  num? _estimatedPkrValue;
  CachedWalletSnapshot? _cachedSnapshot;
  List<Map<String, dynamic>> _withdrawals = [];
  bool _withdrawalsFailed = false;

  // Collapsible Transactions section state: collapsed by default on initial open.
  bool _transactionsExpanded = false;
  bool _loadingTransactions = false;
  bool _transactionsFailed = false;
  bool _transactionsLoadedOnce = false;
  List<CreditTransactionModel> _recentTransactions = [];
  int? _totalTransactionsCount;

  @override
  void initState() {
    super.initState();
    MarketplaceSync.financialRevision.addListener(_onFinancialRevision);
    loadWallet();
  }

  @override
  void dispose() {
    MarketplaceSync.financialRevision.removeListener(_onFinancialRevision);
    super.dispose();
  }

  void _onFinancialRevision() {
    if (mounted) loadWallet();
  }

  Future<void> loadWallet() async {
    setState(() {
      _state = WalletViewState.loading;
    });

    final cacheReader = widget.cacheLoader ?? WalletCacheService.load;
    final cached = await cacheReader();

    try {
      final walletRes = await (widget.walletLoader ?? WalletService.getWallet)();
      final walletRaw = walletRes['wallet'];
      if (walletRaw is! Map) {
        throw Exception('Wallet response incomplete');
      }

      final parsedWallet = WalletModel.fromJson(Map<String, dynamic>.from(walletRaw));
      final num eligible = (walletRes['eligibleWithdrawalBalance'] ??
              walletRaw['withdrawableCredits'] ??
              parsedWallet.balance) as num;

      num pendingSum = (walletRes['pendingWithdrawalCredits'] ??
              walletRaw['pendingWithdrawalCredits'] ??
              0) as num;
      num processedSum = (walletRes['processedWithdrawalCredits'] ??
              walletRaw['processedWithdrawalCredits'] ??
              0) as num;
      num reserved = (walletRes['reservedCredits'] ??
              walletRaw['reservedCredits'] ??
              pendingSum) as num;
      final num pkrRate = walletRes['pkrPerCredit'] as num? ?? 1;
      final num estPkr = walletRes['estimatedPkrValue'] as num? ?? (eligible * pkrRate);

      List<Map<String, dynamic>> withdrawals = [];
      bool wdFailed = false;
      try {
        withdrawals = await (widget.withdrawalsLoader ?? WalletService.getWithdrawals)();
        if (withdrawals.isNotEmpty) {
          final calcPending = withdrawals
              .where((w) => w['status'] == 'pending' || w['status'] == 'approved')
              .fold<num>(0, (sum, w) => sum + (w['amount'] as num? ?? 0));
          final calcProcessed = withdrawals
              .where((w) => w['status'] == 'processed' || w['status'] == 'settled')
              .fold<num>(0, (sum, w) => sum + (w['amount'] as num? ?? 0));
          if (pendingSum == 0) pendingSum = calcPending;
          if (processedSum == 0) processedSum = calcProcessed;
          if (reserved == 0) reserved = pendingSum;
        }
      } catch (_) {
        wdFailed = true;
      }

      final snapshot = CachedWalletSnapshot(
        eligibleWithdrawalBalance: eligible,
        balance: parsedWallet.balance,
        earnedCredits: parsedWallet.earnedCredits,
        spentCredits: parsedWallet.spentCredits,
        pendingWithdrawalCredits: pendingSum,
        processedWithdrawalCredits: processedSum,
        savedAt: DateTime.now(),
      );

      if (widget.cacheSaver != null || widget.walletLoader == null) {
        await (widget.cacheSaver ?? WalletCacheService.save)(snapshot);
      }

      if (!mounted) return;
      setState(() {
        _wallet = parsedWallet;
        _eligibleWithdrawalBalance = eligible;
        _reservedCredits = reserved;
        _pendingWithdrawalCredits = pendingSum;
        _processedWithdrawalCredits = processedSum;
        _pkrPerCredit = pkrRate;
        _estimatedPkrValue = estPkr;
        _withdrawals = withdrawals;
        _withdrawalsFailed = wdFailed;
        _cachedSnapshot = snapshot;
        _state = eligible > 0 ? WalletViewState.verified : WalletViewState.verifiedZero;
      });

      // Preserve expanded state across data refreshes and refresh recent 10 preview.
      if (_transactionsExpanded) {
        await _loadRecentTransactions();
      }
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _cachedSnapshot = cached;
        _withdrawalsFailed = true;
        _state = cached != null ? WalletViewState.cachedStale : WalletViewState.unavailable;
      });
    }
  }

  Future<void> _loadRecentTransactions() async {
    setState(() {
      _loadingTransactions = true;
      _transactionsFailed = false;
    });
    try {
      final txRes = await (widget.transactionsLoader ??
          (() => WalletService.getTransactions(page: 1, limit: 10)))();
      final rawList = (txRes['transactions'] as List? ?? [])
          .whereType<Map>()
          .map((e) => CreditTransactionModel.fromJson(Map<String, dynamic>.from(e)))
          .toList()
        ..sort((a, b) => b.createdAt.compareTo(a.createdAt));

      final preview = rawList.take(10).toList();
      final totalCount = (txRes['total'] as num?)?.toInt() ?? rawList.length;

      if (!mounted) return;
      setState(() {
        _recentTransactions = preview;
        _totalTransactionsCount = totalCount;
        _transactionsLoadedOnce = true;
        _loadingTransactions = false;
        _transactionsFailed = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loadingTransactions = false;
        _transactionsFailed = true;
      });
    }
  }

  Future<void> _toggleTransactions() async {
    final nextExpanded = !_transactionsExpanded;
    setState(() => _transactionsExpanded = nextExpanded);
    if (nextExpanded && (!_transactionsLoadedOnce || _transactionsFailed)) {
      await _loadRecentTransactions();
    }
  }

  String _formatDateTime(DateTime dt) {
    final local = dt.toLocal();
    final hh = local.hour.toString().padLeft(2, '0');
    final mm = local.minute.toString().padLeft(2, '0');
    final mon = local.month.toString().padLeft(2, '0');
    final day = local.day.toString().padLeft(2, '0');
    return '${local.year}-$mon-$day $hh:$mm';
  }

  String _formatRawDate(dynamic raw) {
    final parsed = DateTime.tryParse(raw?.toString() ?? '');
    if (parsed == null) return 'Recent';
    return _formatDateTime(parsed);
  }

  IconData _transactionIcon(CreditTransactionModel tx) {
    switch (tx.category.toLowerCase()) {
      case 'marketplace_order':
        return Icons.shopping_bag_outlined;
      case 'withdrawal':
        return tx.isCredit ? Icons.south_west_rounded : Icons.north_east_rounded;
      case 'refund':
        return Icons.replay_rounded;
      default:
        return tx.isCredit ? Icons.south_west_rounded : Icons.north_east_rounded;
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final body = SafeArea(
      child: _state == WalletViewState.loading
          ? Center(child: CircularProgressIndicator(color: p.cyan))
          : RefreshIndicator(
              color: p.cyan,
              backgroundColor: p.surface,
              onRefresh: loadWallet,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(20, 14, 20, 28),
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'Wallet',
                        style: TextStyle(
                          color: p.textPrimary,
                          fontSize: 24,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.4,
                        ),
                      ),
                      IconButton(
                        onPressed: loadWallet,
                        icon: Icon(Icons.refresh_rounded, color: p.textSecondary, size: 20),
                        tooltip: 'Refresh',
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  _buildHeroBalance(p),
                  const SizedBox(height: 20),
                  Divider(height: 1, color: p.borderSubtle),
                  _buildMetricsRows(p),
                  const SizedBox(height: 8),
                  _buildAddFundsRow(p),
                  _buildMarketplaceRow(p),
                  if (!_withdrawalsFailed && _withdrawals.isNotEmpty) ...[
                    const SizedBox(height: 18),
                    _buildWithdrawalRequestsSection(p),
                  ],
                  const SizedBox(height: 18),
                  _buildCollapsibleTransactionsSection(p),
                ],
              ),
            ),
    );

    if (widget.embedded) return body;
    return Scaffold(backgroundColor: p.canvas, body: body);
  }

  Widget _buildHeroBalance(NetSharePalette p) {
    final String amountText;
    final String statusText;
    final Color statusColor;
    final bool canWithdraw;

    switch (_state) {
      case WalletViewState.loading:
        amountText = '— credits';
        statusText = 'Loading balance...';
        statusColor = p.textMuted;
        canWithdraw = false;
      case WalletViewState.verified:
        amountText = '${formatCredits(_eligibleWithdrawalBalance)} credits';
        statusText = _pkrPerCredit != null && _estimatedPkrValue != null
            ? 'Verified withdrawable earnings (est. ~${formatCredits(_estimatedPkrValue)} PKR @ ${formatCredits(_pkrPerCredit)} PKR/cr)'
            : 'Verified withdrawable earnings';
        statusColor = p.textSecondary;
        canWithdraw = (_eligibleWithdrawalBalance ?? 0) >= 1;
      case WalletViewState.verifiedZero:
        amountText = '0 credits';
        statusText = 'No withdrawable earnings yet';
        statusColor = p.textMuted;
        canWithdraw = false;
      case WalletViewState.cachedStale:
        amountText = '${formatCredits(_cachedSnapshot?.eligibleWithdrawalBalance)} credits';
        final savedLabel = _cachedSnapshot != null
            ? _formatDateTime(_cachedSnapshot!.savedAt)
            : '';
        statusText = 'Last known balance ($savedLabel). Live sync unavailable.';
        statusColor = p.amber;
        canWithdraw = false;
      case WalletViewState.unavailable:
        amountText = '— credits';
        statusText = 'Balance currently unavailable';
        statusColor = p.textMuted;
        canWithdraw = false;
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Flexible(
              child: Text(
                'Available for withdrawal',
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: p.textMuted,
                  fontSize: 13.5,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
            if (_state == WalletViewState.cachedStale) ...[
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(
                  color: p.amber.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  'CACHED',
                  style: TextStyle(
                    color: p.amber,
                    fontSize: 10,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            ],
          ],
        ),
        const SizedBox(height: 8),
        Text(
          amountText,
          style: TextStyle(
            color: p.textPrimary,
            fontSize: 32,
            fontWeight: FontWeight.w800,
            letterSpacing: -0.6,
          ),
        ),
        const SizedBox(height: 6),
        Text(
          statusText,
          style: TextStyle(
            color: statusColor,
            fontSize: 13,
          ),
        ),
        const SizedBox(height: 16),
        CustomButton(
          text: 'Request withdrawal',
          onPressed: canWithdraw
              ? () async {
                  await Navigator.push(
                    context,
                    MaterialPageRoute(builder: (_) => const WithdrawalsScreen()),
                  );
                  loadWallet();
                }
              : null,
        ),
        if (_state == WalletViewState.verified) ...[
          const SizedBox(height: 8),
          Text(
            'Withdrawals require administrator review and manual disbursement.',
            style: TextStyle(color: p.textMuted, fontSize: 11.5),
          ),
        ],
      ],
    );
  }

  Widget _buildMetricsRows(NetSharePalette p) {
    final isVerified =
        _state == WalletViewState.verified || _state == WalletViewState.verifiedZero;
    final isCached = _state == WalletViewState.cachedStale && _cachedSnapshot != null;

    final String earned = isVerified
        ? '${formatCredits(_wallet?.earnedCredits)} credits'
        : (isCached ? '${formatCredits(_cachedSnapshot!.earnedCredits)} credits' : '—');
    final String spendable = isVerified
        ? '${formatCredits(_wallet?.balance)} credits'
        : (isCached ? '${formatCredits(_cachedSnapshot!.balance)} credits' : '—');
    final String reserved = isVerified
        ? '${formatCredits(_reservedCredits ?? _pendingWithdrawalCredits)} credits'
        : (isCached ? '${formatCredits(_cachedSnapshot!.pendingWithdrawalCredits)} credits' : '—');
    final String pending = isVerified
        ? '${formatCredits(_pendingWithdrawalCredits)} credits'
        : (isCached ? '${formatCredits(_cachedSnapshot!.pendingWithdrawalCredits)} credits' : '—');
    final String settled = isVerified
        ? '${formatCredits(_processedWithdrawalCredits)} credits'
        : (isCached ? '${formatCredits(_cachedSnapshot!.processedWithdrawalCredits)} credits' : '—');

    return Column(
      children: [
        NetShareListRow(
          title: 'Total earned',
          valueText: earned,
          showChevron: false,
        ),
        NetShareListRow(
          title: 'Purchased credits',
          valueText: isVerified ? '${formatCredits(_wallet?.purchasedCredits)} credits' : '—',
          showChevron: false,
        ),
        NetShareListRow(
          title: 'Spendable balance',
          valueText: spendable,
          showChevron: false,
        ),
        NetShareListRow(
          title: 'Reserved credits',
          valueText: reserved,
          valueColor: (isVerified && (_reservedCredits ?? 0) > 0) ? p.amber : p.textPrimary,
          showChevron: false,
        ),
        NetShareListRow(
          title: 'Pending payouts',
          valueText: pending,
          valueColor: (isVerified && (_pendingWithdrawalCredits ?? 0) > 0)
              ? p.amber
              : p.textPrimary,
          showChevron: false,
        ),
        NetShareListRow(
          title: 'Settled payouts',
          valueText: settled,
          valueColor: (isVerified && (_processedWithdrawalCredits ?? 0) > 0)
              ? p.emerald
              : p.textPrimary,
          showChevron: false,
        ),
      ],
    );
  }

  Widget _buildAddFundsRow(NetSharePalette p) {
    return InkWell(
      onTap: () async {
        final changed = await Navigator.push<bool>(
          context,
          MaterialPageRoute(
            builder: (_) => AddFundsScreen(
              currentBalance: _wallet?.balance ?? 0,
            ),
          ),
        );
        if (changed == true) {
          loadWallet();
        }
      },
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 14),
            child: Row(
              children: [
                Icon(Icons.add_card_outlined, size: 19, color: p.cyan),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    'Add funds',
                    style: TextStyle(
                      color: p.textPrimary,
                      fontSize: 15,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ),
                Icon(Icons.chevron_right_rounded, size: 18, color: p.textMuted),
              ],
            ),
          ),
          Divider(height: 1, color: p.borderSubtle),
        ],
      ),
    );
  }

  Widget _buildMarketplaceRow(NetSharePalette p) {
    return InkWell(
      onTap: widget.onOpenMarketplace ??
          () {
            Navigator.push(
              context,
              MaterialPageRoute(builder: (_) => const MarketplaceScreen()),
            );
          },
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 14),
            child: Row(
              children: [
                Icon(Icons.storefront_outlined, size: 19, color: p.textSecondary),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    'Browse marketplace',
                    style: TextStyle(
                      color: p.textPrimary,
                      fontSize: 15,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ),
                Icon(Icons.chevron_right_rounded, size: 18, color: p.textMuted),
              ],
            ),
          ),
          Divider(height: 1, color: p.borderSubtle),
        ],
      ),
    );
  }

  Widget _buildWithdrawalRequestsSection(NetSharePalette p) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Withdrawal requests',
          style: TextStyle(
            color: p.textPrimary,
            fontSize: 16,
            fontWeight: FontWeight.w700,
          ),
        ),
        const SizedBox(height: 8),
        ..._withdrawals.take(3).map((item) {
          final status = item['status']?.toString() ?? 'pending';
          final method = item['method']?.toString() ?? 'payout';
          final amount = item['amount'] ?? 0;
          return Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: NetShareSurfaceBox(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              radius: 10,
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '$amount credits · $method',
                          style: TextStyle(
                            color: p.textPrimary,
                            fontSize: 14,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          _formatRawDate(item['createdAt']),
                          style: TextStyle(color: p.textMuted, fontSize: 12),
                        ),
                      ],
                    ),
                  ),
                  StatusBadge(text: status.toUpperCase()),
                ],
              ),
            ),
          );
        }),
      ],
    );
  }

  Widget _buildCollapsibleTransactionsSection(NetSharePalette p) {
    final subtitleText = _transactionsExpanded
        ? 'Latest 10 transactions'
        : (_totalTransactionsCount != null
            ? '$_totalTransactionsCount transactions'
            : 'Recent account activity');

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        InkWell(
          onTap: _toggleTransactions,
          borderRadius: BorderRadius.circular(8),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Transactions',
                        style: TextStyle(
                          color: p.textPrimary,
                          fontSize: 18,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        subtitleText,
                        style: TextStyle(color: p.textMuted, fontSize: 12.5),
                      ),
                    ],
                  ),
                ),
                Icon(
                  _transactionsExpanded
                      ? Icons.keyboard_arrow_up_rounded
                      : Icons.keyboard_arrow_down_rounded,
                  color: p.textSecondary,
                  size: 22,
                ),
              ],
            ),
          ),
        ),
        if (_transactionsExpanded) ...[
          const SizedBox(height: 6),
          if (_loadingTransactions)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 22),
              child: Center(child: CircularProgressIndicator(color: p.cyan)),
            )
          else if (_transactionsFailed)
            NetShareSurfaceBox(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Unable to load transactions.',
                    style: TextStyle(color: p.textPrimary, fontSize: 14, fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(height: 6),
                  InkWell(
                    onTap: _loadRecentTransactions,
                    child: Text(
                      'Retry connection',
                      style: TextStyle(
                        color: p.cyan,
                        fontSize: 13.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            )
          else if (_recentTransactions.isEmpty)
            NetShareSurfaceBox(
              padding: const EdgeInsets.all(16),
              child: Text(
                'No transactions recorded yet.',
                style: TextStyle(color: p.textMuted, fontSize: 13.5),
              ),
            )
          else
            Column(
              children: _recentTransactions.map((tx) {
                return Column(
                  children: [
                    InkWell(
                      onTap: () {
                        Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => TransactionDetailsScreen(
                              transactionId: tx.id,
                              initialTransaction: tx,
                            ),
                          ),
                        );
                      },
                      child: Padding(
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        child: Row(
                          children: [
                            Container(
                              width: 34,
                              height: 34,
                              decoration: BoxDecoration(
                                color: p.surfaceElevated,
                                borderRadius: BorderRadius.circular(9),
                                border: Border.all(color: p.borderSubtle),
                              ),
                              child: Icon(
                                _transactionIcon(tx),
                                size: 16,
                                color: p.textSecondary,
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    tx.friendlyTypeLabel,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      color: p.textPrimary,
                                      fontSize: 14.5,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    '${_formatRawDate(tx.createdAt)} · ${tx.status}',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(color: p.textMuted, fontSize: 12),
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(width: 10),
                            Text(
                              tx.signedAmountText,
                              style: TextStyle(
                                color: tx.isCredit ? p.emerald : p.textPrimary,
                                fontSize: 15,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            const SizedBox(width: 6),
                            Icon(Icons.chevron_right_rounded, size: 18, color: p.textMuted),
                          ],
                        ),
                      ),
                    ),
                    Divider(height: 1, color: p.borderSubtle),
                  ],
                );
              }).toList(),
            ),
          const SizedBox(height: 14),
          CustomButton(
            text: 'View all transactions →',
            outlined: true,
            onPressed: () {
              Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => const TransactionHistoryScreen()),
              );
            },
          ),
        ],
      ],
    );
  }
}

import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/credit_transaction_model.dart';
import '../services/wallet_service.dart';
import '../widgets/netshare_ui.dart';
import 'transaction_details_screen.dart';

class TransactionHistoryScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function({
    int? page,
    int? limit,
    String? type,
    String? category,
    String? status,
    String? search,
    DateTime? from,
    DateTime? to,
  })? transactionsPageLoader;

  const TransactionHistoryScreen({
    super.key,
    this.transactionsPageLoader,
  });

  @override
  State<TransactionHistoryScreen> createState() => _TransactionHistoryScreenState();
}

class _TransactionHistoryScreenState extends State<TransactionHistoryScreen> {
  static const int _pageSize = 10;

  final TextEditingController _searchController = TextEditingController();
  final ScrollController _scrollController = ScrollController();

  final List<CreditTransactionModel> _items = [];
  final Set<String> _seenIds = <String>{};

  int _page = 1;
  int _total = 0;
  bool _hasMore = false;
  bool _loadingInitial = true;
  bool _loadingMore = false;
  String? _error;

  String _directionFilter = 'all'; // all | credit | debit
  String _categoryFilter = 'all'; // all | node_reward | marketplace_order | withdrawal | refund
  String _statusFilter = 'all'; // all | completed | pending | failed
  String _dateRangeFilter = 'all'; // all | today | 7d | 30d

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
    _loadPage(reset: true);
  }

  @override
  void dispose() {
    _searchController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (_scrollController.hasClients &&
        _scrollController.position.pixels >=
            _scrollController.position.maxScrollExtent - 180 &&
        _hasMore &&
        !_loadingMore &&
        !_loadingInitial) {
      _loadPage(reset: false);
    }
  }

  DateTime? _fromCutoff() {
    final now = DateTime.now();
    switch (_dateRangeFilter) {
      case 'today':
        return DateTime(now.year, now.month, now.day);
      case '7d':
        return now.subtract(const Duration(days: 7));
      case '30d':
        return now.subtract(const Duration(days: 30));
      default:
        return null;
    }
  }

  Future<void> _loadPage({required bool reset}) async {
    if (reset) {
      setState(() {
        _loadingInitial = true;
        _error = null;
        _page = 1;
        _items.clear();
        _seenIds.clear();
      });
    } else {
      if (_loadingMore || !_hasMore) return;
      setState(() {
        _loadingMore = true;
      });
    }

    final targetPage = reset ? 1 : _page + 1;

    try {
      final loader = widget.transactionsPageLoader ?? WalletService.getTransactions;
      final res = await loader(
        page: targetPage,
        limit: _pageSize,
        type: _directionFilter,
        category: _categoryFilter,
        status: _statusFilter,
        search: _searchController.text.trim(),
        from: _fromCutoff(),
      );

      final rawList = (res['transactions'] as List? ?? [])
          .whereType<Map>()
          .map((e) => CreditTransactionModel.fromJson(Map<String, dynamic>.from(e)))
          .toList();

      final total = (res['total'] as num?)?.toInt() ?? rawList.length;
      final serverHasMore = res['hasMore'] as bool?;

      if (!mounted) return;
      setState(() {
        for (final tx in rawList) {
          final dedupeKey = tx.id.isNotEmpty
              ? tx.id
              : '${tx.createdAt}:${tx.type}:${tx.amount}:${tx.description}';
          if (_seenIds.add(dedupeKey)) {
            _items.add(tx);
          }
        }
        _page = targetPage;
        _total = total;
        _hasMore = serverHasMore ?? (rawList.length >= _pageSize && _items.length < total);
        _loadingInitial = false;
        _loadingMore = false;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingInitial = false;
        _loadingMore = false;
        _error = userFriendlyError(
          e,
          fallback: 'Unable to load transaction history.',
        );
      });
    }
  }

  String _formatDate(String raw) {
    final parsed = DateTime.tryParse(raw)?.toLocal();
    if (parsed == null) return 'Recent';
    final mon = parsed.month.toString().padLeft(2, '0');
    final day = parsed.day.toString().padLeft(2, '0');
    final hh = parsed.hour.toString().padLeft(2, '0');
    final mm = parsed.minute.toString().padLeft(2, '0');
    return '${parsed.year}-$mon-$day $hh:$mm';
  }

  IconData _iconForTransaction(CreditTransactionModel tx) {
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

  Widget _buildFilterChipRow({
    required NetSharePalette p,
    required List<(String value, String label)> options,
    required String selectedValue,
    required ValueChanged<String> onSelected,
  }) {
    return SizedBox(
      height: 34,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: options.length,
        separatorBuilder: (_, _) => const SizedBox(width: 8),
        itemBuilder: (context, idx) {
          final (value, label) = options[idx];
          final active = selectedValue == value;
          return InkWell(
            onTap: () => onSelected(value),
            borderRadius: BorderRadius.circular(8),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: active ? p.buttonPrimaryBg : p.surfaceElevated,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(
                  color: active ? p.buttonPrimaryBg : p.borderSubtle,
                ),
              ),
              child: Text(
                label,
                style: TextStyle(
                  color: active ? p.buttonPrimaryFg : p.textSecondary,
                  fontSize: 12,
                  fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Transaction History',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            onPressed: _loadingInitial ? null : () => _loadPage(reset: true),
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  TextField(
                    controller: _searchController,
                    textInputAction: TextInputAction.search,
                    onSubmitted: (_) => _loadPage(reset: true),
                    style: TextStyle(color: p.textPrimary, fontSize: 14),
                    decoration: InputDecoration(
                      hintText: 'Search transactions',
                      prefixIcon: Icon(Icons.search_rounded, color: p.textMuted, size: 19),
                      suffixIcon: _searchController.text.isNotEmpty
                          ? IconButton(
                              onPressed: () {
                                _searchController.clear();
                                _loadPage(reset: true);
                              },
                              icon: Icon(Icons.close_rounded, color: p.textMuted, size: 18),
                            )
                          : null,
                    ),
                  ),
                  const SizedBox(height: 10),
                  _buildFilterChipRow(
                    p: p,
                    options: const [
                      ('all', 'All types'),
                      ('node_reward', 'Task rewards'),
                      ('marketplace_order', 'Purchases'),
                      ('withdrawal', 'Withdrawals'),
                      ('refund', 'Refunds'),
                    ],
                    selectedValue: _categoryFilter,
                    onSelected: (val) {
                      setState(() => _categoryFilter = val);
                      _loadPage(reset: true);
                    },
                  ),
                  const SizedBox(height: 8),
                  _buildFilterChipRow(
                    p: p,
                    options: const [
                      ('all', 'All entries'),
                      ('credit', 'Credits (+)'),
                      ('debit', 'Debits (-)'),
                    ],
                    selectedValue: _directionFilter,
                    onSelected: (val) {
                      setState(() => _directionFilter = val);
                      _loadPage(reset: true);
                    },
                  ),
                  const SizedBox(height: 8),
                  _buildFilterChipRow(
                    p: p,
                    options: const [
                      ('all', 'All dates'),
                      ('today', 'Today'),
                      ('7d', '7 days'),
                      ('30d', '30 days'),
                    ],
                    selectedValue: _dateRangeFilter,
                    onSelected: (val) {
                      setState(() => _dateRangeFilter = val);
                      _loadPage(reset: true);
                    },
                  ),
                  const SizedBox(height: 8),
                  _buildFilterChipRow(
                    p: p,
                    options: const [
                      ('all', 'Any status'),
                      ('completed', 'Completed'),
                      ('pending', 'Pending'),
                      ('failed', 'Failed'),
                    ],
                    selectedValue: _statusFilter,
                    onSelected: (val) {
                      setState(() => _statusFilter = val);
                      _loadPage(reset: true);
                    },
                  ),
                ],
              ),
            ),
            Divider(height: 1, color: p.borderSubtle),
            Expanded(
              child: _loadingInitial
                  ? Center(child: CircularProgressIndicator(color: p.cyan))
                  : RefreshIndicator(
                      color: p.cyan,
                      backgroundColor: p.surface,
                      onRefresh: () => _loadPage(reset: true),
                      child: _error != null && _items.isEmpty
                          ? ListView(
                              padding: const EdgeInsets.all(24),
                              children: [
                                NetShareSurfaceBox(
                                  child: Column(
                                    children: [
                                      Text(
                                        'Unable to load transactions',
                                        style: TextStyle(
                                          color: p.textPrimary,
                                          fontSize: 15,
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                      const SizedBox(height: 6),
                                      Text(
                                        _error!,
                                        textAlign: TextAlign.center,
                                        style: TextStyle(color: p.textMuted, fontSize: 13),
                                      ),
                                      const SizedBox(height: 12),
                                      TextButton(
                                        onPressed: () => _loadPage(reset: true),
                                        child: Text(
                                          'Retry connection',
                                          style: TextStyle(
                                            color: p.cyan,
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            )
                          : _items.isEmpty
                              ? ListView(
                                  padding: const EdgeInsets.all(24),
                                  children: [
                                    NetShareSurfaceBox(
                                      child: Column(
                                        children: [
                                          Text(
                                            'No transactions found',
                                            style: TextStyle(
                                              color: p.textPrimary,
                                              fontSize: 15,
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                          const SizedBox(height: 6),
                                          Text(
                                            'Ledger activity matching your filters will appear here.',
                                            textAlign: TextAlign.center,
                                            style: TextStyle(color: p.textMuted, fontSize: 13),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                )
                              : ListView.builder(
                                  controller: _scrollController,
                                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
                                  itemCount: _items.length + 1,
                                  itemBuilder: (context, index) {
                                    if (index == _items.length) {
                                      if (_loadingMore) {
                                        return Padding(
                                          padding: const EdgeInsets.symmetric(vertical: 16),
                                          child: Center(
                                            child: CircularProgressIndicator(color: p.cyan),
                                          ),
                                        );
                                      }
                                      if (_hasMore) {
                                        return Padding(
                                          padding: const EdgeInsets.only(top: 14),
                                          child: OutlinedButton(
                                            onPressed: () => _loadPage(reset: false),
                                            child: Text('Load more (${_items.length} of $_total)'),
                                          ),
                                        );
                                      }
                                      return Padding(
                                        padding: const EdgeInsets.only(top: 14),
                                        child: Center(
                                          child: Text(
                                            'Showing ${_items.length} of $_total transactions',
                                            style: TextStyle(color: p.textMuted, fontSize: 12),
                                          ),
                                        ),
                                      );
                                    }

                                    final tx = _items[index];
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
                                            padding: const EdgeInsets.symmetric(vertical: 13),
                                            child: Row(
                                              children: [
                                                Container(
                                                  width: 36,
                                                  height: 36,
                                                  decoration: BoxDecoration(
                                                    color: p.surfaceElevated,
                                                    borderRadius: BorderRadius.circular(10),
                                                    border: Border.all(color: p.borderSubtle),
                                                  ),
                                                  child: Icon(
                                                    _iconForTransaction(tx),
                                                    size: 17,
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
                                                        '${_formatDate(tx.createdAt)} · ${tx.status}',
                                                        maxLines: 1,
                                                        overflow: TextOverflow.ellipsis,
                                                        style: TextStyle(
                                                          color: p.textMuted,
                                                          fontSize: 12,
                                                        ),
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
                                                Icon(
                                                  Icons.chevron_right_rounded,
                                                  size: 18,
                                                  color: p.textMuted,
                                                ),
                                              ],
                                            ),
                                          ),
                                        ),
                                        Divider(height: 1, color: p.borderSubtle),
                                      ],
                                    );
                                  },
                                ),
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

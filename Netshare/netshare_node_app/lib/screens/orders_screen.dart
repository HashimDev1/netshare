import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/marketplace_models.dart';
import '../services/marketplace_service.dart';
import '../services/mobile_document_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/netshare_ui.dart';
import '../widgets/status_badge.dart';
import 'profile_subscreens.dart';

class MyOrdersScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? ordersLoader;
  final Future<Map<String, dynamic>> Function(String id)? orderDetailLoader;

  const MyOrdersScreen({
    super.key,
    this.ordersLoader,
    this.orderDetailLoader,
  });

  @override
  State<MyOrdersScreen> createState() => _MyOrdersScreenState();
}

class _MyOrdersScreenState extends State<MyOrdersScreen> {
  bool _loading = true;
  String? _error;
  List<MarketplaceOrderModel> _orders = [];

  @override
  void initState() {
    super.initState();
    _loadOrders();
  }

  Future<void> _loadOrders() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await (widget.ordersLoader ?? MarketplaceService.getMyOrders)();
      final rawList = (res['orders'] as List? ?? [])
          .whereType<Map>()
          .map((e) => MarketplaceOrderModel.fromJson(Map<String, dynamic>.from(e)))
          .toList();
      if (!mounted) return;
      setState(() {
        _orders = rawList;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = userFriendlyError(e, fallback: 'Unable to load your orders.');
        _loading = false;
      });
    }
  }

  String _formatDate(String raw) {
    final parsed = DateTime.tryParse(raw)?.toLocal();
    if (parsed == null) return 'Recent';
    final mon = parsed.month.toString().padLeft(2, '0');
    final day = parsed.day.toString().padLeft(2, '0');
    return '${parsed.year}-$mon-$day';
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
          'My Orders',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            onPressed: _loading ? null : _loadOrders,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: SafeArea(
        child: _loading
            ? Center(child: CircularProgressIndicator(color: p.cyan))
            : RefreshIndicator(
                color: p.cyan,
                backgroundColor: p.surface,
                onRefresh: _loadOrders,
                child: _error != null
                    ? ListView(
                        padding: const EdgeInsets.all(24),
                        children: [
                          NetShareSurfaceBox(
                            child: Column(
                              children: [
                                Text(
                                  'Unable to load orders',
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
                                const SizedBox(height: 14),
                                TextButton(
                                  onPressed: _loadOrders,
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
                    : _orders.isEmpty
                        ? ListView(
                            padding: const EdgeInsets.all(24),
                            children: [
                              NetShareSurfaceBox(
                                child: Column(
                                  children: [
                                    Text(
                                      'No orders yet',
                                      style: TextStyle(
                                        color: p.textPrimary,
                                        fontSize: 15,
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                    const SizedBox(height: 6),
                                    Text(
                                      'Your marketplace purchases and digital deliveries will appear here.',
                                      textAlign: TextAlign.center,
                                      style: TextStyle(color: p.textMuted, fontSize: 13),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          )
                        : ListView.separated(
                            padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
                            itemCount: _orders.length,
                            separatorBuilder: (_, _) => const SizedBox(height: 10),
                            itemBuilder: (context, idx) {
                              final order = _orders[idx];
                              return InkWell(
                                borderRadius: BorderRadius.circular(12),
                                onTap: () async {
                                  await Navigator.push(
                                    context,
                                    MaterialPageRoute(
                                      builder: (_) => OrderDetailsScreen(
                                        orderId: order.id,
                                        initialOrder: order,
                                        orderLoader: widget.orderDetailLoader,
                                      ),
                                    ),
                                  );
                                  _loadOrders();
                                },
                                child: NetShareSurfaceBox(
                                  padding: const EdgeInsets.all(14),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Row(
                                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                        children: [
                                          Expanded(
                                            child: Text(
                                              order.displayReference,
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: TextStyle(
                                                color: p.textMuted,
                                                fontSize: 12,
                                                fontWeight: FontWeight.w600,
                                              ),
                                            ),
                                          ),
                                          const SizedBox(width: 8),
                                          StatusBadge(
                                            text: order.fulfillmentLabel.toUpperCase(),
                                          ),
                                        ],
                                      ),
                                      const SizedBox(height: 8),
                                      Text(
                                        order.productName,
                                        maxLines: 2,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          color: p.textPrimary,
                                          fontSize: 15,
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                      const SizedBox(height: 8),
                                      Row(
                                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                        children: [
                                          Text(
                                            '${_formatDate(order.createdAt)} · Paid: ${order.paymentStatus}',
                                            style: TextStyle(color: p.textMuted, fontSize: 12),
                                          ),
                                          Text(
                                            order.amountLabel,
                                            style: TextStyle(
                                              color: p.textPrimary,
                                              fontSize: 14,
                                              fontWeight: FontWeight.w700,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ],
                                  ),
                                ),
                              );
                            },
                          ),
              ),
      ),
    );
  }
}

class OrderDetailsScreen extends StatefulWidget {
  final String orderId;
  final MarketplaceOrderModel? initialOrder;
  final bool isPurchaseSuccess;
  final Future<Map<String, dynamic>> Function(String id)? orderLoader;

  const OrderDetailsScreen({
    super.key,
    required this.orderId,
    this.initialOrder,
    this.isPurchaseSuccess = false,
    this.orderLoader,
  });

  @override
  State<OrderDetailsScreen> createState() => _OrderDetailsScreenState();
}

class _OrderDetailsScreenState extends State<OrderDetailsScreen> {
  MarketplaceOrderModel? _order;
  bool _loading = true;
  bool _busyAction = false;
  String? _error;
  final Map<int, DeliveredDigitalItemModel> _revealedCredentials = <int, DeliveredDigitalItemModel>{};
  int? _revealingIndex;

  @override
  void initState() {
    super.initState();
    _order = widget.initialOrder;
    _loadOrder();
  }

  Future<void> _loadOrder() async {
    setState(() {
      _loading = _order == null;
      _error = null;
    });
    try {
      final res = await (widget.orderLoader ?? MarketplaceService.getOrderById)(
        widget.orderId,
      );
      final raw = res['order'];
      if (raw is Map) {
        final parsed = MarketplaceOrderModel.fromJson(
          Map<String, dynamic>.from(raw),
        );
        if (!mounted) return;
        setState(() {
          _order = parsed;
          _loading = false;
        });
      } else {
        if (!mounted) return;
        setState(() {
          _loading = false;
          if (_order == null) _error = 'Order not found.';
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        if (_order == null) {
          _error = userFriendlyError(e, fallback: 'Unable to load order details.');
        }
      });
    }
  }

  Future<void> _verifyPayment() async {
    setState(() => _busyAction = true);
    try {
      await MarketplaceService.verifyOrderPayment(widget.orderId);
      await _loadOrder();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Order payment status refreshed.')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e))),
      );
    } finally {
      if (mounted) setState(() => _busyAction = false);
    }
  }

  Future<void> _retryPayment() async {
    setState(() => _busyAction = true);
    try {
      final res = await MarketplaceService.retryOrderPayment(widget.orderId);
      final url = res['checkoutUrl']?.toString() ?? '';
      if (url.isNotEmpty) {
        await MobileDocumentService.openExternalUrl(url);
      }
      await _loadOrder();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e))),
      );
    } finally {
      if (mounted) setState(() => _busyAction = false);
    }
  }

  Future<void> _cancelOrder() async {
    setState(() => _busyAction = true);
    try {
      await MarketplaceService.cancelOrder(widget.orderId);
      await _loadOrder();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Unpaid order cancelled.')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e))),
      );
    } finally {
      if (mounted) setState(() => _busyAction = false);
    }
  }

  Future<void> _toggleRevealItem(int idx, DeliveredDigitalItemModel item) async {
    if (_revealedCredentials.containsKey(idx)) {
      setState(() => _revealedCredentials.remove(idx));
      return;
    }

    if (item.code.isNotEmpty || item.loginPassword.isNotEmpty) {
      setState(() => _revealedCredentials[idx] = item);
      return;
    }

    final orderId = _order?.id ?? widget.orderId;
    if (orderId.isEmpty || item.id.isEmpty) return;

    setState(() => _revealingIndex = idx);
    try {
      final res = await MarketplaceService.revealOrderDeliveredItem(orderId, item.id);
      final raw = res['deliveredItem'];
      if (raw is Map && mounted) {
        setState(() {
          _revealedCredentials[idx] = DeliveredDigitalItemModel.fromJson(
            Map<String, dynamic>.from(raw),
          );
        });
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e, fallback: 'Unable to reveal credential.'))),
      );
    } finally {
      if (mounted) setState(() => _revealingIndex = null);
    }
  }

  Future<void> _downloadReceipt() async {
    setState(() => _busyAction = true);
    try {
      final receipt = await MarketplaceService.downloadOrderReceiptText(widget.orderId);
      final saved = await MobileDocumentService.saveText(
        'receipt-${_order?.displayReference ?? widget.orderId}.txt',
        receipt,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(saved ? 'Receipt saved.' : 'Receipt save cancelled.'),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e))),
      );
    } finally {
      if (mounted) setState(() => _busyAction = false);
    }
  }

  String _formatDate(String raw) {
    final parsed = DateTime.tryParse(raw)?.toLocal();
    if (parsed == null) return raw.isNotEmpty ? raw : 'Recent';
    final mon = parsed.month.toString().padLeft(2, '0');
    final day = parsed.day.toString().padLeft(2, '0');
    final hh = parsed.hour.toString().padLeft(2, '0');
    final mm = parsed.minute.toString().padLeft(2, '0');
    return '${parsed.year}-$mon-$day $hh:$mm';
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final order = _order;

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: Text(
          widget.isPurchaseSuccess ? 'Order Confirmation' : 'Order Details',
          style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            onPressed: _loadOrder,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: SafeArea(
        child: _loading
            ? Center(child: CircularProgressIndicator(color: p.cyan))
            : order == null
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: NetShareSurfaceBox(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              _error ?? 'Order unavailable',
                              textAlign: TextAlign.center,
                              style: TextStyle(color: p.textPrimary, fontSize: 14),
                            ),
                            const SizedBox(height: 14),
                            CustomButton(text: 'Retry', onPressed: _loadOrder),
                          ],
                        ),
                      ),
                    ),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(20, 14, 20, 32),
                    children: [
                      if (widget.isPurchaseSuccess && order.paymentStatus == 'paid') ...[
                        NetShareSurfaceBox(
                          borderColor: p.emerald.withValues(alpha: 0.45),
                          child: Row(
                            children: [
                              Icon(Icons.check_circle_rounded, color: p.emerald, size: 22),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      'Purchase Successful',
                                      style: TextStyle(
                                        color: p.textPrimary,
                                        fontSize: 15,
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      order.deliveredItems.isNotEmpty
                                          ? 'Your digital products are ready below. Tap Reveal to view and copy.'
                                          : 'Order confirmed cleanly in your NetShare account.',
                                      style: TextStyle(color: p.textSecondary, fontSize: 12.5),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 14),
                      ],
                      NetShareSurfaceBox(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Expanded(
                                  child: Text(
                                    order.displayReference,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      color: p.textMuted,
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                                StatusBadge(text: order.fulfillmentLabel.toUpperCase()),
                              ],
                            ),
                            const SizedBox(height: 10),
                            Text(
                              order.amountLabel,
                              style: TextStyle(
                                color: p.textPrimary,
                                fontSize: 28,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              'Placed ${_formatDate(order.createdAt)}',
                              style: TextStyle(color: p.textMuted, fontSize: 12.5),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 18),
                      const NetShareSectionLabel('Payment & delivery'),
                      NetShareSurfaceBox(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                        child: Column(
                          children: [
                            NetShareListRow(
                              title: 'Payment method',
                              valueText: order.paymentProvider == 'safepay'
                                  ? 'Safepay (PKR)'
                                  : 'NetShare wallet credits',
                              showChevron: false,
                            ),
                            NetShareListRow(
                              title: 'Payment confirmation',
                              valueText: order.paymentStatus,
                              valueColor: order.paymentStatus == 'paid'
                                  ? p.emerald
                                  : p.amber,
                              showChevron: false,
                            ),
                            NetShareListRow(
                              title: 'Digital delivery',
                              valueText: order.fulfillmentLabel,
                              valueColor: order.deliveryStatus == 'delivered'
                                  ? p.emerald
                                  : p.textSecondary,
                              showChevron: false,
                              showDivider: order.fulfilmentNote.isNotEmpty,
                            ),
                            if (order.fulfilmentNote.isNotEmpty)
                              NetShareListRow(
                                title: 'Fulfillment note',
                                subtitle: order.fulfilmentNote,
                                showChevron: false,
                                showDivider: false,
                              ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 18),
                      const NetShareSectionLabel('Items'),
                      NetShareSurfaceBox(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                        child: order.items.isEmpty
                            ? NetShareListRow(
                                title: order.productName,
                                valueText: order.amountLabel,
                                showChevron: false,
                                showDivider: false,
                              )
                            : Column(
                                children: order.items.asMap().entries.map((entry) {
                                  final idx = entry.key;
                                  final item = entry.value;
                                  return NetShareListRow(
                                    title: '${item['name']} × ${item['quantity'] ?? 1}',
                                    subtitle: item['category']?.toString(),
                                    valueText: order.paymentProvider == 'safepay'
                                        ? 'PKR ${item['subtotalPkr'] ?? 0}'
                                        : null,
                                    showChevron: false,
                                    showDivider: idx < order.items.length - 1,
                                  );
                                }).toList(),
                              ),
                      ),
                      if (order.paymentStatus == 'paid' &&
                          (order.deliveryStatus == 'pending_delivery' ||
                              order.deliveryStatus == 'partially_delivered')) ...[
                        const SizedBox(height: 16),
                        NetShareSurfaceBox(
                          borderColor: p.amber.withValues(alpha: 0.45),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(Icons.schedule_rounded, color: p.amber, size: 20),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      order.deliveryStatus == 'partially_delivered'
                                          ? 'Remaining Digital Items Queued'
                                          : 'Awaiting Digital Delivery',
                                      style: TextStyle(
                                        color: p.textPrimary,
                                        fontSize: 14,
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      'Your payment is verified. Remaining digital credentials or vouchers will appear under Your Digital Products once fulfilled.',
                                      style: TextStyle(color: p.textMuted, fontSize: 12.5),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                      if (order.deliveredItems.isNotEmpty) ...[
                        const SizedBox(height: 18),
                        const NetShareSectionLabel('Your digital products'),
                        ...order.deliveredItems.asMap().entries.map((entry) {
                          final idx = entry.key;
                          final item = entry.value;
                          final revealedItem = _revealedCredentials[idx];
                          final revealed = revealedItem != null;
                          final activeCode = revealedItem?.code ?? item.code;
                          final activePassword = revealedItem?.loginPassword ?? item.loginPassword;
                          final maskedCode = item.codeMasked.isNotEmpty
                              ? item.codeMasked
                              : '•••• •••• ••••';
                          final maskedPassword = item.loginPasswordMasked.isNotEmpty
                              ? item.loginPasswordMasked
                              : '••••••••••••';
                          return Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: NetShareSurfaceBox(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                    children: [
                                      Expanded(
                                        child: Text(
                                          (item.isDemo || order.isDemoOrder)
                                              ? '${item.label.isNotEmpty ? item.label : item.productName} · DEMO'
                                              : (item.label.isNotEmpty
                                                  ? item.label
                                                  : item.productName),
                                          style: TextStyle(
                                            color: p.textPrimary,
                                            fontSize: 14.5,
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                      ),
                                      if (item.hasCode || item.hasPassword)
                                        TextButton(
                                          onPressed: _revealingIndex == idx
                                              ? null
                                              : () => _toggleRevealItem(idx, item),
                                          child: Text(
                                            _revealingIndex == idx
                                                ? 'Loading...'
                                                : revealed
                                                    ? 'Hide'
                                                    : 'Reveal',
                                          ),
                                        ),
                                    ],
                                  ),
                                  if (item.subscriptionReference.isNotEmpty) ...[
                                    Text(
                                      'Ref: ${item.subscriptionReference}',
                                      style: TextStyle(
                                        color: p.textMuted,
                                        fontSize: 11.5,
                                        fontFamily: 'monospace',
                                      ),
                                    ),
                                    const SizedBox(height: 6),
                                  ],
                                  if (item.loginEmail.isNotEmpty) ...[
                                    const SizedBox(height: 4),
                                    Container(
                                      width: double.infinity,
                                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                                      decoration: BoxDecoration(
                                        color: p.surfaceElevated,
                                        borderRadius: BorderRadius.circular(8),
                                        border: Border.all(color: p.borderSubtle),
                                      ),
                                      child: Row(
                                        children: [
                                          Expanded(
                                            child: Column(
                                              crossAxisAlignment: CrossAxisAlignment.start,
                                              children: [
                                                Text(
                                                  'USERNAME / EMAIL',
                                                  style: TextStyle(color: p.textMuted, fontSize: 10.5, fontWeight: FontWeight.w600),
                                                ),
                                                const SizedBox(height: 2),
                                                SelectableText(
                                                  item.loginEmail,
                                                  style: TextStyle(
                                                    color: p.textPrimary,
                                                    fontSize: 13,
                                                    fontWeight: FontWeight.w600,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                          IconButton(
                                            tooltip: 'Copy username',
                                            onPressed: () async {
                                              await Clipboard.setData(
                                                ClipboardData(text: item.loginEmail),
                                              );
                                              if (!context.mounted) return;
                                              ScaffoldMessenger.of(context).showSnackBar(
                                                const SnackBar(
                                                  content: Text('Username copied.'),
                                                ),
                                              );
                                            },
                                            icon: Icon(Icons.copy_rounded, size: 17, color: p.cyan),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                  if (item.hasPassword) ...[
                                    const SizedBox(height: 8),
                                    Container(
                                      width: double.infinity,
                                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                                      decoration: BoxDecoration(
                                        color: p.surfaceElevated,
                                        borderRadius: BorderRadius.circular(8),
                                        border: Border.all(color: p.borderSubtle),
                                      ),
                                      child: Row(
                                        children: [
                                          Expanded(
                                            child: Column(
                                              crossAxisAlignment: CrossAxisAlignment.start,
                                              children: [
                                                Text(
                                                  'PASSWORD',
                                                  style: TextStyle(color: p.textMuted, fontSize: 10.5, fontWeight: FontWeight.w600),
                                                ),
                                                const SizedBox(height: 2),
                                                SelectableText(
                                                  revealed ? activePassword : maskedPassword,
                                                  style: TextStyle(
                                                    color: p.textPrimary,
                                                    fontSize: 13,
                                                    fontWeight: FontWeight.w600,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                          if (revealed && activePassword.isNotEmpty)
                                            IconButton(
                                              tooltip: 'Copy password',
                                              onPressed: () async {
                                                await Clipboard.setData(
                                                  ClipboardData(text: activePassword),
                                                );
                                                if (!context.mounted) return;
                                                ScaffoldMessenger.of(context).showSnackBar(
                                                  const SnackBar(
                                                    content: Text('Password copied securely.'),
                                                  ),
                                                );
                                              },
                                              icon: Icon(Icons.copy_rounded, size: 17, color: p.cyan),
                                            ),
                                        ],
                                      ),
                                    ),
                                  ],
                                  if (item.hasCode) ...[
                                    const SizedBox(height: 8),
                                    Container(
                                      width: double.infinity,
                                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                                      decoration: BoxDecoration(
                                        color: p.surfaceElevated,
                                        borderRadius: BorderRadius.circular(8),
                                        border: Border.all(color: p.borderSubtle),
                                      ),
                                      child: Row(
                                        children: [
                                          Expanded(
                                            child: Column(
                                              crossAxisAlignment: CrossAxisAlignment.start,
                                              children: [
                                                Text(
                                                  'VOUCHER / LICENSE CODE',
                                                  style: TextStyle(color: p.textMuted, fontSize: 10.5, fontWeight: FontWeight.w600),
                                                ),
                                                const SizedBox(height: 2),
                                                SelectableText(
                                                  revealed ? activeCode : maskedCode,
                                                  style: TextStyle(
                                                    color: p.emerald,
                                                    fontSize: 13,
                                                    fontWeight: FontWeight.w600,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                          if (revealed && activeCode.isNotEmpty)
                                            IconButton(
                                              tooltip: 'Copy code',
                                              onPressed: () async {
                                                await Clipboard.setData(
                                                  ClipboardData(text: activeCode),
                                                );
                                                if (!context.mounted) return;
                                                ScaffoldMessenger.of(context).showSnackBar(
                                                  const SnackBar(
                                                    content: Text('Voucher / license code copied.'),
                                                  ),
                                                );
                                              },
                                              icon: Icon(Icons.copy_rounded, size: 17, color: p.cyan),
                                            ),
                                        ],
                                      ),
                                    ),
                                  ],
                                  if (item.accessUrl.isNotEmpty) ...[
                                    const SizedBox(height: 8),
                                    TextButton.icon(
                                      onPressed: () => MobileDocumentService.openExternalUrl(item.accessUrl),
                                      icon: const Icon(Icons.open_in_new_rounded, size: 16),
                                      label: const Text('Open Access Link'),
                                    ),
                                  ],
                                  if (item.expiryDate.isNotEmpty) ...[
                                    const SizedBox(height: 4),
                                    Text(
                                      'Valid until: ${_formatDate(item.expiryDate)}',
                                      style: TextStyle(color: p.textSecondary, fontSize: 12),
                                    ),
                                  ],
                                  if (item.licenseTerms.isNotEmpty) ...[
                                    const SizedBox(height: 4),
                                    Text(
                                      'License terms: ${item.licenseTerms}',
                                      style: TextStyle(color: p.textSecondary, fontSize: 12),
                                    ),
                                  ],
                                  if (item.notes.isNotEmpty) ...[
                                    const SizedBox(height: 6),
                                    Text(
                                      'Instructions: ${item.notes}',
                                      style: TextStyle(color: p.textMuted, fontSize: 12),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          );
                        }),
                      ],
                      if (order.paymentProvider == 'safepay' &&
                          order.paymentStatus == 'pending') ...[
                        const SizedBox(height: 16),
                        CustomButton(
                          text: 'Verify payment status',
                          isLoading: _busyAction,
                          onPressed: _verifyPayment,
                        ),
                        const SizedBox(height: 10),
                        CustomButton(
                          text: 'Resume Safepay checkout',
                          outlined: true,
                          onPressed: _busyAction ? null : _retryPayment,
                        ),
                        const SizedBox(height: 10),
                        CustomButton(
                          text: 'Cancel unpaid order',
                          outlined: true,
                          textColor: p.rose,
                          onPressed: _busyAction ? null : _cancelOrder,
                        ),
                      ],
                      const SizedBox(height: 16),
                      CustomButton(
                        text: 'Download receipt',
                        outlined: true,
                        icon: Icons.download_rounded,
                        onPressed: _busyAction ? null : _downloadReceipt,
                      ),
                      const SizedBox(height: 10),
                      if (widget.isPurchaseSuccess) ...[
                        CustomButton(
                          text: 'View my orders',
                          outlined: true,
                          icon: Icons.receipt_long_rounded,
                          onPressed: () {
                            Navigator.pushReplacement(
                              context,
                              MaterialPageRoute(builder: (_) => const MyOrdersScreen()),
                            );
                          },
                        ),
                        const SizedBox(height: 10),
                        CustomButton(
                          text: 'Continue shopping',
                          outlined: true,
                          icon: Icons.storefront_rounded,
                          onPressed: () => Navigator.of(context).popUntil((r) => r.isFirst),
                        ),
                        const SizedBox(height: 10),
                      ],
                      CustomButton(
                        text: 'Order support',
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

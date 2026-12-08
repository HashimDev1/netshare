import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/marketplace_models.dart';
import '../services/marketplace_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/netshare_ui.dart';
import 'checkout_screen.dart';

class ShoppingCartScreen extends StatefulWidget {
  final Future<CartSummaryModel> Function()? cartLoader;

  const ShoppingCartScreen({
    super.key,
    this.cartLoader,
  });

  @override
  State<ShoppingCartScreen> createState() => _ShoppingCartScreenState();
}

class _ShoppingCartScreenState extends State<ShoppingCartScreen> {
  CartSummaryModel _cart = MarketplaceSync.cart.value;
  bool _loading = true;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        ScaffoldMessenger.maybeOf(context)?.clearSnackBars();
      }
    });
    _loadCart();
  }

  Future<void> _loadCart() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final loaded = await (widget.cartLoader ?? MarketplaceService.getCart)();
      if (!mounted) return;
      setState(() {
        _cart = loaded;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = userFriendlyError(e, fallback: 'Unable to load shopping cart.');
        _loading = false;
      });
    }
  }

  Future<void> _updateQuantity(CartItemModel item, int nextQty) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      final updated = nextQty <= 0
          ? await MarketplaceService.removeCartItem(item.itemId)
          : await MarketplaceService.updateCartItem(
              itemId: item.itemId,
              quantity: nextQty,
            );
      if (!mounted) return;
      setState(() => _cart = updated);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e))),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _clearCart() async {
    if (_busy || _cart.items.isEmpty) return;
    setState(() => _busy = true);
    try {
      final cleared = await MarketplaceService.clearCart();
      if (!mounted) return;
      setState(() => _cart = cleared);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e))),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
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
          'Shopping Cart',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
        actions: [
          if (_cart.items.isNotEmpty)
            TextButton(
              onPressed: _busy ? null : _clearCart,
              child: Text(
                'Clear',
                style: TextStyle(color: p.rose, fontWeight: FontWeight.w600),
              ),
            ),
        ],
      ),
      body: SafeArea(
        child: _loading
            ? Center(child: CircularProgressIndicator(color: p.cyan))
            : _error != null
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: NetShareSurfaceBox(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              _error!,
                              textAlign: TextAlign.center,
                              style: TextStyle(color: p.textPrimary, fontSize: 14),
                            ),
                            const SizedBox(height: 14),
                            CustomButton(text: 'Retry', onPressed: _loadCart),
                          ],
                        ),
                      ),
                    ),
                  )
                : _cart.items.isEmpty
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: NetShareSurfaceBox(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(Icons.shopping_cart_outlined, size: 34, color: p.textMuted),
                                const SizedBox(height: 10),
                                Text(
                                  'Your cart is empty',
                                  style: TextStyle(
                                    color: p.textPrimary,
                                    fontSize: 16,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  'Add products from the NetShare Marketplace to checkout.',
                                  textAlign: TextAlign.center,
                                  style: TextStyle(color: p.textMuted, fontSize: 13),
                                ),
                              ],
                            ),
                          ),
                        ),
                      )
                    : Column(
                        children: [
                          Expanded(
                            child: ListView.separated(
                              padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                              itemCount: _cart.items.length,
                              separatorBuilder: (_, _) => const SizedBox(height: 10),
                              itemBuilder: (context, idx) {
                                final item = _cart.items[idx];
                                return NetShareSurfaceBox(
                                  padding: const EdgeInsets.all(14),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Row(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Expanded(
                                            child: Column(
                                              crossAxisAlignment: CrossAxisAlignment.start,
                                              children: [
                                                Text(
                                                  item.name,
                                                  maxLines: 2,
                                                  overflow: TextOverflow.ellipsis,
                                                  style: TextStyle(
                                                    color: p.textPrimary,
                                                    fontSize: 15,
                                                    fontWeight: FontWeight.w600,
                                                  ),
                                                ),
                                                const SizedBox(height: 3),
                                                Text(
                                                  '${item.requiredCredits} cr · PKR ${item.unitPricePkr.round()} each',
                                                  style: TextStyle(
                                                    color: p.textMuted,
                                                    fontSize: 12.5,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                          IconButton(
                                            onPressed: _busy
                                                ? null
                                                : () => _updateQuantity(item, 0),
                                            icon: Icon(
                                              Icons.delete_outline_rounded,
                                              color: p.textMuted,
                                              size: 20,
                                            ),
                                            tooltip: 'Remove item',
                                          ),
                                        ],
                                      ),
                                      if (!item.available && item.unavailableReason != null) ...[
                                        const SizedBox(height: 6),
                                        Text(
                                          item.unavailableReason!,
                                          style: TextStyle(color: p.rose, fontSize: 12),
                                        ),
                                      ],
                                      const SizedBox(height: 10),
                                      Row(
                                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                        children: [
                                          Row(
                                            children: [
                                              _qtyBtn(
                                                p,
                                                Icons.remove_rounded,
                                                (!_busy && item.allowsQuantity && item.quantity > 1)
                                                    ? () => _updateQuantity(item, item.quantity - 1)
                                                    : null,
                                              ),
                                              Padding(
                                                padding: const EdgeInsets.symmetric(horizontal: 12),
                                                child: Text(
                                                  '${item.quantity}',
                                                  style: TextStyle(
                                                    color: p.textPrimary,
                                                    fontSize: 14.5,
                                                    fontWeight: FontWeight.w700,
                                                  ),
                                                ),
                                              ),
                                              _qtyBtn(
                                                p,
                                                Icons.add_rounded,
                                                (!_busy &&
                                                        item.allowsQuantity &&
                                                        item.quantity < item.maxQuantity)
                                                    ? () => _updateQuantity(item, item.quantity + 1)
                                                    : null,
                                              ),
                                            ],
                                          ),
                                          Text(
                                            '${item.subtotalCredits} cr · PKR ${item.subtotalPkr.round()}',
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
                                );
                              },
                            ),
                          ),
                          Container(
                            padding: const EdgeInsets.fromLTRB(20, 14, 20, 20),
                            decoration: BoxDecoration(
                              color: p.surface,
                              border: Border(top: BorderSide(color: p.borderSubtle)),
                            ),
                            child: Column(
                              children: [
                                NetShareListRow(
                                  title: 'Subtotal (${_cart.itemCount} items)',
                                  valueText: '${_cart.totalCredits} cr · PKR ${_cart.subtotalPkr.round()}',
                                  showChevron: false,
                                ),
                                if (_cart.discountPkr > 0)
                                  NetShareListRow(
                                    title: 'Discount',
                                    valueText: '-PKR ${_cart.discountPkr.round()}',
                                    valueColor: p.emerald,
                                    showChevron: false,
                                  ),
                                NetShareListRow(
                                  title: 'Total',
                                  valueText: '${_cart.totalCredits} cr · PKR ${_cart.totalPkr.round()}',
                                  showChevron: false,
                                  showDivider: false,
                                ),
                                const SizedBox(height: 10),
                                CustomButton(
                                  text: 'Proceed to Checkout',
                                  onPressed: _cart.hasUnavailableItems || _busy
                                      ? null
                                      : () async {
                                          await Navigator.push(
                                            context,
                                            MaterialPageRoute(
                                              builder: (_) => CheckoutScreen(cartSummary: _cart),
                                            ),
                                          );
                                          _loadCart();
                                        },
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
      ),
    );
  }

  Widget _qtyBtn(NetSharePalette p, IconData icon, VoidCallback? onTap) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        width: 30,
        height: 30,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: p.surfaceElevated,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: p.border),
        ),
        child: Icon(
          icon,
          size: 16,
          color: onTap != null ? p.textPrimary : p.textMuted,
        ),
      ),
    );
  }
}

import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/marketplace_models.dart';
import '../services/marketplace_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/netshare_ui.dart';
import '../widgets/status_badge.dart';
import 'checkout_screen.dart';
import 'shopping_cart_screen.dart';

class ProductDetailsScreen extends StatefulWidget {
  final String productId;
  final MarketplaceProductModel? initialProduct;
  final Future<Map<String, dynamic>> Function(String id)? productLoader;

  const ProductDetailsScreen({
    super.key,
    required this.productId,
    this.initialProduct,
    this.productLoader,
  });

  @override
  State<ProductDetailsScreen> createState() => _ProductDetailsScreenState();
}

class _ProductDetailsScreenState extends State<ProductDetailsScreen> {
  MarketplaceProductModel? _product;
  bool _loading = true;
  bool _addingToCart = false;
  bool _addedToCartBanner = false;
  int _quantity = 1;
  String? _error;

  @override
  void initState() {
    super.initState();
    _product = widget.initialProduct;
    _loadProduct();
  }

  Future<void> _loadProduct() async {
    setState(() {
      _loading = _product == null;
      _error = null;
    });
    try {
      final res = await (widget.productLoader ?? MarketplaceService.getProductById)(
        widget.productId,
      );
      final raw = res['product'];
      if (raw is Map) {
        final parsed = MarketplaceProductModel.fromJson(
          Map<String, dynamic>.from(raw),
        );
        if (!mounted) return;
        setState(() {
          _product = parsed;
          _loading = false;
        });
      } else {
        if (!mounted) return;
        setState(() {
          _loading = false;
          if (_product == null) _error = 'Product unavailable.';
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        if (_product == null) {
          _error = userFriendlyError(e, fallback: 'Unable to load product details.');
        }
      });
    }
  }

  @override
  void deactivate() {
    ScaffoldMessenger.maybeOf(context)?.clearSnackBars();
    super.deactivate();
  }

  Future<void> _addToCart() async {
    final product = _product;
    if (product == null || !product.isAvailable || _addingToCart) return;
    setState(() => _addingToCart = true);
    try {
      await MarketplaceService.addCartItem(
        productId: product.id,
        quantity: product.allowsQuantity ? _quantity : 1,
      );
      if (!mounted) return;
      ScaffoldMessenger.maybeOf(context)?.clearSnackBars();
      setState(() => _addedToCartBanner = true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e, fallback: 'Could not add item to cart.'))),
      );
    } finally {
      if (mounted) setState(() => _addingToCart = false);
    }
  }

  void _buyNow() {
    final product = _product;
    if (product == null || !product.isAvailable) return;
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => CheckoutScreen(
          directProduct: product,
          directQuantity: product.allowsQuantity ? _quantity : 1,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final product = _product;

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Product Details',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: _loading
            ? Center(child: CircularProgressIndicator(color: p.cyan))
            : product == null
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: NetShareSurfaceBox(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              _error ?? 'Product not found',
                              style: TextStyle(color: p.textPrimary, fontSize: 14),
                            ),
                            const SizedBox(height: 14),
                            CustomButton(text: 'Retry', onPressed: _loadProduct),
                          ],
                        ),
                      ),
                    ),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(20, 14, 20, 32),
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(14),
                        child: Container(
                          height: 180,
                          width: double.infinity,
                          decoration: BoxDecoration(
                            color: p.surfaceElevated,
                            border: Border.all(color: p.border),
                            borderRadius: BorderRadius.circular(14),
                          ),
                          child: product.imageUrl.isNotEmpty
                              ? Image.network(
                                  product.imageUrl,
                                  fit: BoxFit.cover,
                                  errorBuilder: (_, _, _) => Icon(
                                    Icons.inventory_2_outlined,
                                    size: 46,
                                    color: p.textMuted,
                                  ),
                                )
                              : Icon(
                                  Icons.inventory_2_outlined,
                                  size: 46,
                                  color: p.textMuted,
                                ),
                        ),
                      ),
                      const SizedBox(height: 16),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(
                            product.categoryLabel,
                            style: TextStyle(
                              color: p.cyan,
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          StatusBadge(
                            text: product.isAvailable
                                ? 'IN STOCK (${product.stock})'
                                : 'OUT OF STOCK',
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Text(
                        product.name,
                        style: TextStyle(
                          color: p.textPrimary,
                          fontSize: 22,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 10),
                      Text(
                        '${product.requiredCredits} credits  ·  PKR ${product.pricePkr.round()}',
                        style: TextStyle(
                          color: p.textPrimary,
                          fontSize: 18,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 16),
                      Text(
                        product.description,
                        style: TextStyle(
                          color: p.textSecondary,
                          fontSize: 14,
                          height: 1.5,
                        ),
                      ),
                      const SizedBox(height: 18),
                      NetShareSurfaceBox(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                        child: Column(
                          children: [
                            NetShareListRow(
                              title: 'Fulfillment',
                              subtitle: product.deliveryModeLabel,
                              showChevron: false,
                              showDivider: product.deliveryInstructions.isNotEmpty,
                            ),
                            if (product.deliveryInstructions.isNotEmpty)
                              NetShareListRow(
                                title: 'Redemption notes',
                                subtitle: product.deliveryInstructions,
                                showChevron: false,
                                showDivider: false,
                              ),
                          ],
                        ),
                      ),
                      if (product.allowsQuantity && product.isAvailable) ...[
                        const SizedBox(height: 16),
                        NetShareSurfaceBox(
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                'Quantity',
                                style: TextStyle(
                                  color: p.textPrimary,
                                  fontSize: 14.5,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              Row(
                                children: [
                                  IconButton(
                                    onPressed: _quantity > 1
                                        ? () => setState(() => _quantity--)
                                        : null,
                                    icon: const Icon(Icons.remove_circle_outline_rounded),
                                  ),
                                  Text(
                                    '$_quantity',
                                    style: TextStyle(
                                      color: p.textPrimary,
                                      fontSize: 15,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                  IconButton(
                                    onPressed: _quantity <
                                            (product.stock < product.maxQuantity
                                                ? product.stock
                                                : product.maxQuantity)
                                        ? () => setState(() => _quantity++)
                                        : null,
                                    icon: const Icon(Icons.add_circle_outline_rounded),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ],
                      if (_addedToCartBanner) ...[
                        const SizedBox(height: 16),
                        NetShareSurfaceBox(
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                          borderColor: p.emerald.withValues(alpha: 0.45),
                          child: Row(
                            children: [
                              Icon(Icons.check_circle_outline_rounded, color: p.emerald, size: 18),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  'Added to shopping cart.',
                                  style: TextStyle(
                                    color: p.textPrimary,
                                    fontSize: 13.5,
                                    fontWeight: FontWeight.w500,
                                  ),
                                ),
                              ),
                              TextButton(
                                onPressed: () {
                                  Navigator.push(
                                    context,
                                    MaterialPageRoute(builder: (_) => const ShoppingCartScreen()),
                                  );
                                },
                                child: Text(
                                  'View Cart',
                                  style: TextStyle(color: p.cyan, fontWeight: FontWeight.w600),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                      const SizedBox(height: 22),
                      CustomButton(
                        text: 'Add to Cart',
                        isLoading: _addingToCart,
                        onPressed: product.isAvailable && !product.requiresTargetConfig
                            ? _addToCart
                            : null,
                      ),
                      const SizedBox(height: 10),
                      CustomButton(
                        text: 'Buy Now (${product.requiredCredits * (product.allowsQuantity ? _quantity : 1)} credits)',
                        outlined: true,
                        onPressed: product.isAvailable && !product.requiresTargetConfig
                            ? _buyNow
                            : null,
                      ),
                      if (product.requiresTargetConfig) ...[
                        const SizedBox(height: 10),
                        Text(
                          'This monitoring/testing service requires full URL target configuration on the NetShare Web Console.',
                          style: TextStyle(color: p.textMuted, fontSize: 12),
                        ),
                      ],
                    ],
                  ),
      ),
    );
  }
}

import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/marketplace_models.dart';
import '../services/marketplace_service.dart';
import '../services/wallet_service.dart';
import '../widgets/netshare_ui.dart';
import 'orders_screen.dart';
import 'product_details_screen.dart';
import 'shopping_cart_screen.dart';

class MarketplaceScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function({String? search, String? category})?
      productsLoader;
  final Future<Map<String, dynamic>> Function()? walletLoader;
  final Future<CartSummaryModel> Function()? cartLoader;
  final bool embedded;

  const MarketplaceScreen({
    super.key,
    this.productsLoader,
    this.walletLoader,
    this.cartLoader,
    this.embedded = false,
  });

  @override
  State<MarketplaceScreen> createState() => _MarketplaceScreenState();
}

class _MarketplaceScreenState extends State<MarketplaceScreen> {
  final TextEditingController _searchController = TextEditingController();

  List<MarketplaceProductModel> _products = [];
  int? _spendableCredits;
  bool _loading = true;
  String? _error;
  String _selectedCategory = 'all';

  static const List<(String id, String label)> _categories = [
    ('all', 'All'),
    ('subscription', 'Subscriptions'),
    ('voucher', 'Vouchers'),
    ('digital_tool', 'Digital tools'),
    ('software', 'Software'),
    ('other', 'Other'),
  ];

  @override
  void initState() {
    super.initState();
    MarketplaceSync.financialRevision.addListener(_onFinancialRevision);
    _loadData();
  }

  @override
  void dispose() {
    MarketplaceSync.financialRevision.removeListener(_onFinancialRevision);
    _searchController.dispose();
    super.dispose();
  }

  void _onFinancialRevision() {
    if (mounted) _loadData();
  }

  Future<void> _loadData() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final prodFuture = (widget.productsLoader ?? MarketplaceService.getProducts)(
        search: _searchController.text.trim(),
        category: _selectedCategory,
      );
      final walletFuture = (widget.walletLoader ?? WalletService.getWallet)()
          .then<int?>((res) => (res['wallet']?['balance'] as num?)?.round())
          .catchError((_) => null);
      final cartFuture = (widget.cartLoader ?? MarketplaceService.getCart)()
          .catchError((_) => MarketplaceSync.cart.value);

      final prodRes = await prodFuture;
      final balance = await walletFuture;
      await cartFuture;

      final rawProducts = (prodRes['products'] as List? ?? [])
          .whereType<Map>()
          .map((e) => MarketplaceProductModel.fromJson(Map<String, dynamic>.from(e)))
          .toList();

      if (!mounted) return;
      setState(() {
        _products = rawProducts;
        _spendableCredits = balance;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = userFriendlyError(e, fallback: 'Unable to load marketplace products.');
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final body = SafeArea(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 14, 12, 8),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  'Marketplace',
                  style: TextStyle(
                    color: p.textPrimary,
                    fontSize: 24,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.4,
                  ),
                ),
                Row(
                  children: [
                    IconButton(
                      onPressed: () {
                        Navigator.push(
                          context,
                          MaterialPageRoute(builder: (_) => const MyOrdersScreen()),
                        );
                      },
                      icon: Icon(Icons.receipt_long_outlined, color: p.textSecondary, size: 21),
                      tooltip: 'My Orders',
                    ),
                    ValueListenableBuilder<CartSummaryModel>(
                      valueListenable: MarketplaceSync.cart,
                      builder: (context, cart, _) {
                        return IconButton(
                          onPressed: () {
                            Navigator.push(
                              context,
                              MaterialPageRoute(builder: (_) => const ShoppingCartScreen()),
                            );
                          },
                          tooltip: 'Shopping Cart',
                          icon: Badge(
                            isLabelVisible: cart.itemCount > 0,
                            label: Text('${cart.itemCount}'),
                            child: Icon(
                              Icons.shopping_cart_outlined,
                              color: p.textSecondary,
                              size: 21,
                            ),
                          ),
                        );
                      },
                    ),
                  ],
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 20),
            child: Column(
              children: [
                NetShareSurfaceBox(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                  radius: 10,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'Spendable credits',
                        style: TextStyle(color: p.textMuted, fontSize: 13),
                      ),
                      Text(
                        _spendableCredits != null ? '$_spendableCredits credits' : '—',
                        style: TextStyle(
                          color: p.textPrimary,
                          fontSize: 14.5,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _searchController,
                  textInputAction: TextInputAction.search,
                  onSubmitted: (_) => _loadData(),
                  style: TextStyle(color: p.textPrimary, fontSize: 14),
                  decoration: InputDecoration(
                    hintText: 'Search products',
                    prefixIcon: Icon(Icons.search_rounded, color: p.textMuted, size: 19),
                    suffixIcon: _searchController.text.isNotEmpty
                        ? IconButton(
                            onPressed: () {
                              _searchController.clear();
                              _loadData();
                            },
                            icon: Icon(Icons.close_rounded, color: p.textMuted, size: 18),
                          )
                        : null,
                  ),
                ),
                const SizedBox(height: 10),
                SizedBox(
                  height: 34,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    itemCount: _categories.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 8),
                    itemBuilder: (context, idx) {
                      final (id, label) = _categories[idx];
                      final active = _selectedCategory == id;
                      return InkWell(
                        onTap: () {
                          setState(() => _selectedCategory = id);
                          _loadData();
                        },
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
                ),
                const SizedBox(height: 10),
              ],
            ),
          ),
          Expanded(
            child: _loading
                ? Center(child: CircularProgressIndicator(color: p.cyan))
                : RefreshIndicator(
                    color: p.cyan,
                    backgroundColor: p.surface,
                    onRefresh: _loadData,
                    child: _error != null
                        ? ListView(
                            padding: const EdgeInsets.all(24),
                            children: [
                              NetShareSurfaceBox(
                                child: Column(
                                  children: [
                                    Text(
                                      'Unable to load marketplace',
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
                                      onPressed: _loadData,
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
                        : _products.isEmpty
                            ? ListView(
                                padding: const EdgeInsets.all(24),
                                children: [
                                  NetShareSurfaceBox(
                                    child: Column(
                                      children: [
                                        Text(
                                          'No products available',
                                          style: TextStyle(
                                            color: p.textPrimary,
                                            fontSize: 15,
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                        const SizedBox(height: 6),
                                        Text(
                                          'Check back shortly or adjust your category filter.',
                                          textAlign: TextAlign.center,
                                          style: TextStyle(color: p.textMuted, fontSize: 13),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              )
                            : LayoutBuilder(
                                builder: (context, constraints) {
                                  final crossAxisCount = constraints.maxWidth >= 560 ? 2 : 1;
                                  if (crossAxisCount == 1) {
                                    return ListView.separated(
                                      padding: const EdgeInsets.fromLTRB(20, 4, 20, 24),
                                      itemCount: _products.length,
                                      separatorBuilder: (_, _) => const SizedBox(height: 10),
                                      itemBuilder: (context, idx) =>
                                          _productCard(p, _products[idx]),
                                    );
                                  }
                                  return GridView.builder(
                                    padding: const EdgeInsets.fromLTRB(20, 4, 20, 24),
                                    gridDelegate:
                                        const SliverGridDelegateWithFixedCrossAxisCount(
                                      crossAxisCount: 2,
                                      mainAxisSpacing: 12,
                                      crossAxisSpacing: 12,
                                      mainAxisExtent: 158,
                                    ),
                                    itemCount: _products.length,
                                    itemBuilder: (context, idx) =>
                                        _productCard(p, _products[idx]),
                                  );
                                },
                              ),
                  ),
          ),
        ],
      ),
    );

    if (widget.embedded) return body;
    return Scaffold(backgroundColor: p.canvas, body: body);
  }

  Widget _productCard(NetSharePalette p, MarketplaceProductModel product) {
    return InkWell(
      borderRadius: BorderRadius.circular(12),
      onTap: () {
        Navigator.push(
          context,
          MaterialPageRoute(
            builder: (_) => ProductDetailsScreen(
              productId: product.id,
              initialProduct: product,
            ),
          ),
        );
      },
      child: NetShareSurfaceBox(
        padding: const EdgeInsets.all(14),
        child: Row(
          children: [
            Container(
              width: 56,
              height: 56,
              decoration: BoxDecoration(
                color: p.surfaceElevated,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: p.borderSubtle),
              ),
              clipBehavior: Clip.antiAlias,
              child: product.imageUrl.isNotEmpty
                  ? Image.network(
                      product.imageUrl,
                      fit: BoxFit.cover,
                      errorBuilder: (_, _, _) => Icon(
                        Icons.inventory_2_outlined,
                        size: 24,
                        color: p.textMuted,
                      ),
                    )
                  : Icon(
                      Icons.inventory_2_outlined,
                      size: 24,
                      color: p.textMuted,
                    ),
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Flexible(
                        child: Text(
                          product.isDemo
                              ? '${product.categoryLabel} · DEMO'
                              : product.categoryLabel,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: product.isDemo ? p.amber : p.cyan,
                            fontSize: 11.5,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        product.isAvailable ? '${product.stock} left' : 'Out of stock',
                        style: TextStyle(
                          color: product.isAvailable ? p.textMuted : p.rose,
                          fontSize: 11.5,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 3),
                  Text(
                    product.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: p.textPrimary,
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 3),
                  Text(
                    product.description,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.textMuted, fontSize: 12.5),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    '${product.requiredCredits} credits · PKR ${product.pricePkr.round()}',
                    style: TextStyle(
                      color: p.textPrimary,
                      fontSize: 13.5,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

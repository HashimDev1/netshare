import 'dart:math';

import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/marketplace_models.dart';
import '../services/marketplace_service.dart';
import '../services/mobile_document_service.dart';
import '../services/wallet_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/netshare_ui.dart';
import 'orders_screen.dart';

enum CheckoutMethod { credits, safepay }

class CheckoutScreen extends StatefulWidget {
  final CartSummaryModel? cartSummary;
  final MarketplaceProductModel? directProduct;
  final int directQuantity;
  final List<String>? selectedItemIds;
  final Future<Map<String, dynamic>> Function()? walletLoader;
  final Future<Map<String, dynamic>> Function(String idempotencyKey)? creditCheckoutRunner;
  final Future<Map<String, dynamic>> Function(String idempotencyKey)? safepayCheckoutRunner;

  const CheckoutScreen({
    super.key,
    this.cartSummary,
    this.directProduct,
    this.directQuantity = 1,
    this.selectedItemIds,
    this.walletLoader,
    this.creditCheckoutRunner,
    this.safepayCheckoutRunner,
  });

  @override
  State<CheckoutScreen> createState() => _CheckoutScreenState();
}

class _CheckoutScreenState extends State<CheckoutScreen> {
  CheckoutMethod _method = CheckoutMethod.credits;
  bool _loadingWallet = true;
  bool _submitting = false;
  bool _confirmed = false;
  int? _spendableBalance;
  String? _walletError;
  late final String _idempotencyKey;

  @override
  void initState() {
    super.initState();
    final rand = Random.secure();
    final bytes = List<int>.generate(12, (_) => rand.nextInt(256));
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    _idempotencyKey = 'ns_chk_$hex';
    _loadWallet();
  }

  Future<void> _loadWallet() async {
    setState(() {
      _loadingWallet = true;
      _walletError = null;
    });
    try {
      final res = await (widget.walletLoader ?? WalletService.getWallet)();
      final wallet = res['wallet'] as Map?;
      final balance = (wallet?['balance'] as num?)?.round();
      if (!mounted) return;
      setState(() {
        _spendableBalance = balance;
        _loadingWallet = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _walletError = userFriendlyError(e, fallback: 'Unable to check wallet balance.');
        _loadingWallet = false;
      });
    }
  }

  int get _creditsTotal {
    if (widget.directProduct != null) {
      return widget.directProduct!.requiredCredits * widget.directQuantity;
    }
    return widget.cartSummary?.totalCredits ?? MarketplaceSync.cart.value.totalCredits;
  }

  double get _pkrTotal {
    if (widget.directProduct != null) {
      return widget.directProduct!.pricePkr * widget.directQuantity;
    }
    return widget.cartSummary?.totalPkr ?? MarketplaceSync.cart.value.totalPkr;
  }

  bool get _hasUnavailable {
    if (widget.directProduct != null) return !widget.directProduct!.isAvailable;
    final cart = widget.cartSummary ?? MarketplaceSync.cart.value;
    return cart.hasUnavailableItems || cart.items.isEmpty;
  }

  Future<void> _placeOrder() async {
    if (_submitting) return;
    if (_hasUnavailable) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Resolve unavailable items before checkout.')),
      );
      return;
    }

    if (_method == CheckoutMethod.credits) {
      if (!_confirmed) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Please confirm the credit deduction first.')),
        );
        return;
      }
      if (_spendableBalance == null || _spendableBalance! < _creditsTotal) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Insufficient spendable credits for this purchase.')),
        );
        return;
      }

      setState(() => _submitting = true);
      try {
        final Map<String, dynamic> res;
        if (widget.creditCheckoutRunner != null) {
          res = await widget.creditCheckoutRunner!(_idempotencyKey);
        } else if (widget.directProduct != null) {
          res = await MarketplaceService.createDirectCreditOrder(
            widget.directProduct!.id,
            quantity: widget.directQuantity,
          );
        } else {
          res = await MarketplaceService.checkoutCartWithCredits(
            idempotencyKey: _idempotencyKey,
            selectedItemIds: widget.selectedItemIds,
          );
        }

        final rawOrder = res['order'];
        final order = rawOrder is Map
            ? MarketplaceOrderModel.fromJson(Map<String, dynamic>.from(rawOrder))
            : null;
        if (!mounted) return;
        if (order != null) {
          Navigator.pushReplacement(
            context,
            MaterialPageRoute(
              builder: (_) => OrderDetailsScreen(
                orderId: order.id,
                initialOrder: order,
                isPurchaseSuccess: true,
              ),
            ),
          );
        } else {
          Navigator.pop(context, true);
        }
      } catch (e) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(userFriendlyError(e, fallback: 'Purchase could not be completed.'))),
        );
      } finally {
        if (mounted) setState(() => _submitting = false);
      }
      return;
    }

    // Safepay PKR hosted checkout
    setState(() => _submitting = true);
    try {
      final res = await (widget.safepayCheckoutRunner ??
          ((key) => MarketplaceService.checkoutCartWithSafepay(
                idempotencyKey: key,
                selectedItemIds: widget.selectedItemIds,
                directItem: widget.directProduct != null
                    ? {
                        'productId': widget.directProduct!.id,
                        'quantity': widget.directQuantity,
                      }
                    : null,
              )))(
        _idempotencyKey,
      );
      final url = res['checkoutUrl']?.toString() ?? '';
      final rawOrder = res['order'];
      final order = rawOrder is Map
          ? MarketplaceOrderModel.fromJson(Map<String, dynamic>.from(rawOrder))
          : null;

      if (url.isNotEmpty) {
        try {
          await MobileDocumentService.openExternalUrl(url);
        } catch (_) {}
      }

      if (!mounted) return;
      if (order != null) {
        Navigator.pushReplacement(
          context,
          MaterialPageRoute(
            builder: (_) => OrderDetailsScreen(
              orderId: order.id,
              initialOrder: order,
            ),
          ),
        );
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e, fallback: 'Unable to initialize Safepay checkout.'))),
      );
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final creditsRequired = _creditsTotal;
    final hasEnoughCredits =
        _spendableBalance != null && _spendableBalance! >= creditsRequired;
    final supportsSafepay = true;

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Checkout',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 14, 20, 32),
          children: [
            const NetShareSectionLabel('Order summary'),
            NetShareSurfaceBox(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
              child: Column(
                children: [
                  if (widget.directProduct != null)
                    NetShareListRow(
                      title: '${widget.directProduct!.name} × ${widget.directQuantity}',
                      subtitle: widget.directProduct!.deliveryModeLabel,
                      valueText: '$creditsRequired cr · PKR ${_pkrTotal.round()}',
                      showChevron: false,
                      showDivider: false,
                    )
                  else ...[
                    ...(widget.cartSummary ?? MarketplaceSync.cart.value)
                        .items
                        .asMap()
                        .entries
                        .map((entry) {
                          final idx = entry.key;
                          final item = entry.value;
                          final items = (widget.cartSummary ?? MarketplaceSync.cart.value).items;
                          return NetShareListRow(
                            title: '${item.name} × ${item.quantity}',
                            subtitle: 'PKR ${item.subtotalPkr.round()}',
                            valueText: '${item.subtotalCredits} cr',
                            showChevron: false,
                            showDivider: idx < items.length - 1,
                          );
                        }),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 18),
            const NetShareSectionLabel('Payment method'),
            NetShareSurfaceBox(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  InkWell(
                    onTap: () => setState(() => _method = CheckoutMethod.credits),
                    child: Row(
                      children: [
                        Icon(
                          _method == CheckoutMethod.credits
                              ? Icons.radio_button_checked_rounded
                              : Icons.radio_button_off_rounded,
                          color: _method == CheckoutMethod.credits ? p.cyan : p.textMuted,
                          size: 20,
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'NetShare wallet credits',
                                style: TextStyle(
                                  color: p.textPrimary,
                                  fontSize: 14.5,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                _loadingWallet
                                    ? 'Checking spendable balance...'
                                    : (_walletError != null
                                        ? _walletError!
                                        : 'Available: $_spendableBalance credits'),
                                style: TextStyle(
                                  color: _walletError != null ? p.rose : p.textMuted,
                                  fontSize: 12.5,
                                ),
                              ),
                            ],
                          ),
                        ),
                        Text(
                          '$creditsRequired cr',
                          style: TextStyle(
                            color: p.textPrimary,
                            fontSize: 14.5,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (supportsSafepay) ...[
                    Divider(height: 24, color: p.borderSubtle),
                    InkWell(
                      onTap: () => setState(() => _method = CheckoutMethod.safepay),
                      child: Row(
                        children: [
                          Icon(
                            _method == CheckoutMethod.safepay
                                ? Icons.radio_button_checked_rounded
                                : Icons.radio_button_off_rounded,
                            color: _method == CheckoutMethod.safepay ? p.cyan : p.textMuted,
                            size: 20,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'Safepay hosted checkout (PKR)',
                                  style: TextStyle(
                                    color: p.textPrimary,
                                    fontSize: 14.5,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  'Verified server-side after checkout; cards are never stored in app.',
                                  style: TextStyle(color: p.textMuted, fontSize: 12),
                                ),
                              ],
                            ),
                          ),
                          Text(
                            'PKR ${_pkrTotal.round()}',
                            style: TextStyle(
                              color: p.textPrimary,
                              fontSize: 14.5,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
            if (_method == CheckoutMethod.credits) ...[
              const SizedBox(height: 16),
              if (!_loadingWallet && _spendableBalance != null && !hasEnoughCredits)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Text(
                    'Insufficient spendable credits ($creditsRequired required, $_spendableBalance available).',
                    style: TextStyle(color: p.rose, fontSize: 13),
                  ),
                ),
              CheckboxListTile(
                value: _confirmed,
                onChanged: (val) => setState(() => _confirmed = val == true),
                contentPadding: EdgeInsets.zero,
                activeColor: p.cyan,
                controlAffinity: ListTileControlAffinity.leading,
                title: Text(
                  'Confirm spending $creditsRequired credits for this order.',
                  style: TextStyle(color: p.textSecondary, fontSize: 13),
                ),
              ),
            ],
            const SizedBox(height: 16),
            CustomButton(
              text: _method == CheckoutMethod.credits
                  ? 'Confirm & pay $creditsRequired credits'
                  : 'Continue to Safepay (PKR ${_pkrTotal.round()})',
              isLoading: _submitting,
              onPressed: (_hasUnavailable ||
                      (_method == CheckoutMethod.credits &&
                          (!hasEnoughCredits || !_confirmed)))
                  ? null
                  : _placeOrder,
            ),
          ],
        ),
      ),
    );
  }
}

import 'dart:math';
import 'package:flutter/material.dart';

import '../core/theme/app_theme.dart';
import '../services/wallet_service.dart';
import '../widgets/client_widgets.dart';
import '../widgets/custom_button.dart';
import '../widgets/status_badge.dart';

class WithdrawalsScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? walletLoader;
  final Future<List<Map<String, dynamic>>> Function()? withdrawalsLoader;
  final Future<Map<String, dynamic>> Function({
    required int amount,
    required String method,
    required String accountDetails,
    required String requestId,
  })? withdrawalSubmitter;

  const WithdrawalsScreen({
    super.key,
    this.walletLoader,
    this.withdrawalsLoader,
    this.withdrawalSubmitter,
  });

  @override
  State<WithdrawalsScreen> createState() => _WithdrawalsScreenState();
}

class _WithdrawalsScreenState extends State<WithdrawalsScreen> {
  late Future<List<dynamic>> _data;
  final _form = GlobalKey<FormState>();
  final _amount = TextEditingController();
  final _account = TextEditingController();
  String _method = 'bank_transfer';
  String? _error;
  bool _busy = false;

  // Retained on ambiguous failures: retrying cannot reserve funds twice.
  String _requestId = _newKey();
  static String _newKey() => List.generate(
    24,
    (_) => Random.secure().nextInt(256).toRadixString(16).padLeft(2, '0'),
  ).join();

  @override
  void initState() {
    super.initState();
    _data = load();
  }

  Future<List<dynamic>> load() => Future.wait([
        (widget.walletLoader ?? WalletService.getWallet)(),
        (widget.withdrawalsLoader ?? WalletService.getWithdrawals)(),
      ]);

  void refresh() => setState(() => _data = load());

  @override
  void dispose() {
    _amount.dispose();
    _account.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final submitter = widget.withdrawalSubmitter ?? WalletService.submitWithdrawal;
      await submitter(
        amount: int.parse(_amount.text),
        method: _method,
        accountDetails: _account.text.trim(),
        requestId: _requestId,
      );
      if (!mounted) return;
      _requestId = _newKey();
      _amount.clear();
      _account.clear();
      refresh();
      mobileMessage(
        context,
        'Withdrawal submitted. Earned credits are reserved pending administrator review.',
      );
    } catch (error) {
      if (mounted) setState(() => _error = error.toString().replaceAll('Exception:', '').trim());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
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
              'NETSHARE  /  WITHDRAWALS',
              style: TextStyle(
                color: AppColors.cyan.withValues(alpha: 0.8),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            const Text(
              'Withdraw Earnings',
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
            onPressed: _busy ? null : refresh,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: AsyncPanel(
        future: _data,
        retry: refresh,
        builder: (data) {
          final walletData = data[0] as Map<String, dynamic>;
          final dynamic rawWithdrawals = data[1];
          final List<dynamic> withdrawals = rawWithdrawals is List
              ? rawWithdrawals
              : (rawWithdrawals is Map
                  ? (rawWithdrawals['withdrawals'] ?? rawWithdrawals['requests']) as List? ?? []
                  : []);
          final eligible = walletData['eligibleWithdrawalBalance'] ??
              walletData['wallet']?['withdrawableCredits'] ??
              walletData['wallet']?['balance'] ??
              0;

          return RefreshIndicator(
            color: AppColors.cyan,
            backgroundColor: AppColors.surface,
            onRefresh: () async => refresh(),
            child: ListView(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              children: [
                // Available Balance Card
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                  decoration: BoxDecoration(
                    color: AppColors.surface,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'ELIGIBLE WITHDRAWAL BALANCE',
                            style: TextStyle(
                              color: AppColors.textMuted,
                              fontSize: 9.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.8,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.baseline,
                            textBaseline: TextBaseline.alphabetic,
                            children: [
                              Text(
                                '$eligible',
                                style: const TextStyle(
                                  color: AppColors.textPrimary,
                                  fontSize: 22,
                                  fontWeight: FontWeight.w900,
                                  letterSpacing: -0.5,
                                ),
                              ),
                              const SizedBox(width: 4),
                              const Text(
                                'credits',
                                style: TextStyle(
                                  color: AppColors.textSecondary,
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                      const StatusBadge(text: 'WITHDRAWABLE'),
                    ],
                  ),
                ),
                const SizedBox(height: 6),
                const Text(
                  'Manual admin processing only (separate from Safepay client checkout). Top-up credits cannot be withdrawn.',
                  style: TextStyle(
                    color: AppColors.textMuted,
                    fontSize: 11,
                  ),
                ),
                const SizedBox(height: 10),

                // Form Container
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  decoration: BoxDecoration(
                    color: AppColors.surface,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: Form(
                    key: _form,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        TextFormField(
                          controller: _amount,
                          enabled: !_busy,
                          keyboardType: TextInputType.number,
                          style: const TextStyle(
                            color: AppColors.textPrimary,
                            fontSize: 13.5,
                            fontWeight: FontWeight.w500,
                          ),
                          decoration: InputDecoration(
                            labelText: 'Amount',
                            labelStyle: const TextStyle(color: AppColors.textSecondary, fontSize: 12),
                            isDense: true,
                            filled: true,
                            fillColor: AppColors.surfaceElevated,
                            contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                            border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.border)),
                            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.border)),
                            focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.cyan, width: 1.5)),
                          ),
                          validator: (value) {
                            final amount = int.tryParse(value ?? '');
                            if (amount == null || amount < 1 || amount > 1000000) {
                              return 'Enter a whole amount from 1 to 1000000.';
                            }
                            if (amount > (walletData['eligibleWithdrawalBalance'] as num? ?? (eligible as num? ?? 0))) {
                              return 'Insufficient eligible earnings.';
                            }
                            return null;
                          },
                        ),
                        const SizedBox(height: 8),
                        DropdownButtonFormField<String>(
                          initialValue: _method,
                          isDense: true,
                          dropdownColor: AppColors.surfaceElevated,
                          style: const TextStyle(
                            color: AppColors.textPrimary,
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                          ),
                          decoration: InputDecoration(
                            labelText: 'Withdrawal channel',
                            labelStyle: const TextStyle(color: AppColors.textSecondary, fontSize: 12),
                            isDense: true,
                            filled: true,
                            fillColor: AppColors.surfaceElevated,
                            contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                            border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.border)),
                            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.border)),
                            focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.cyan, width: 1.5)),
                          ),
                          items: const [
                            DropdownMenuItem(
                              value: 'bank_transfer',
                              child: Text('Bank transfer'),
                            ),
                            DropdownMenuItem(
                              value: 'easypaisa',
                              child: Text('Easypaisa'),
                            ),
                            DropdownMenuItem(
                              value: 'jazzcash',
                              child: Text('JazzCash'),
                            ),
                          ],
                          onChanged: _busy ? null : (value) => setState(() => _method = value!),
                        ),
                        const SizedBox(height: 8),
                        TextFormField(
                          controller: _account,
                          enabled: !_busy,
                          maxLength: 120,
                          buildCounter: (context, {required currentLength, required isFocused, maxLength}) => null,
                          style: const TextStyle(
                            color: AppColors.textPrimary,
                            fontSize: 13.5,
                            fontWeight: FontWeight.w500,
                          ),
                          decoration: InputDecoration(
                            labelText: 'Account holder and account number',
                            labelStyle: const TextStyle(color: AppColors.textSecondary, fontSize: 12),
                            isDense: true,
                            filled: true,
                            fillColor: AppColors.surfaceElevated,
                            contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                            border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.border)),
                            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.border)),
                            focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: AppColors.cyan, width: 1.5)),
                          ),
                          validator: (value) =>
                              (value ?? '').trim().length < 5 ||
                                      RegExp(r'[\r\n<>]').hasMatch(value ?? '')
                                  ? 'Enter valid account details (5–120 characters).'
                                  : null,
                        ),
                        if (_error != null) ...[
                          const SizedBox(height: 6),
                          Text(
                            _error!,
                            style: const TextStyle(color: AppColors.rose, fontSize: 11.5),
                          ),
                        ],
                        const SizedBox(height: 10),
                        CustomButton(
                          text: 'Submit withdrawal',
                          icon: Icons.send_rounded,
                          isLoading: _busy,
                          height: 40,
                          onPressed: _busy ? null : submit,
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 14),

                // History Section
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'WITHDRAWAL HISTORY (${withdrawals.length})',
                      style: TextStyle(
                        color: AppColors.textMuted.withValues(alpha: 0.8),
                        fontSize: 10,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.8,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),

                if (withdrawals.isEmpty)
                  Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: const Center(
                      child: Text(
                        'No withdrawal requests submitted.',
                        style: TextStyle(
                          color: AppColors.textMuted,
                          fontSize: 12,
                        ),
                      ),
                    ),
                  )
                else
                  ...withdrawals.map((item) {
                    final map = item is Map ? item : {};
                    final status = (map['status'] ?? 'pending').toString();
                    return Container(
                      margin: const EdgeInsets.only(bottom: 8),
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                '${map['amount'] ?? 0} credits — $status',
                                style: const TextStyle(
                                  color: AppColors.textPrimary,
                                  fontWeight: FontWeight.w700,
                                  fontSize: 13.5,
                                ),
                              ),
                              StatusBadge(
                                text: status.toUpperCase(),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(
                            'Channel: ${(map['method'] ?? 'bank').toString().replaceAll('_', ' ').toUpperCase()}',
                            style: const TextStyle(
                              color: AppColors.textSecondary,
                              fontSize: 11.5,
                            ),
                          ),
                          if (map['accountDetails'] != null && map['accountDetails'].toString().isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Text(
                              'Account: ${map['accountDetails']}',
                              style: const TextStyle(
                                color: AppColors.textMuted,
                                fontSize: 11,
                              ),
                            ),
                          ],
                          if (map['adminNote'] != null && map['adminNote'].toString().isNotEmpty) ...[
                            const SizedBox(height: 4),
                            Text(
                              'Note: ${map['adminNote']}',
                              style: const TextStyle(
                                color: AppColors.textSecondary,
                                fontSize: 11,
                              ),
                            ),
                          ],
                        ],
                      ),
                    );
                  }),
              ],
            ),
          );
        },
      ),
    );
  }
}

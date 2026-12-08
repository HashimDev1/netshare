import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/wallet_model.dart';
import '../services/mobile_document_service.dart';
import '../services/wallet_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/netshare_ui.dart';

class AddFundsScreen extends StatefulWidget {
  final num currentBalance;
  final Future<Map<String, dynamic>> Function()? configLoader;
  final Future<Map<String, dynamic>> Function(int credits, String method)? quoteLoader;

  const AddFundsScreen({
    super.key,
    this.currentBalance = 0,
    this.configLoader,
    this.quoteLoader,
  });

  @override
  State<AddFundsScreen> createState() => _AddFundsScreenState();
}

class _AddFundsScreenState extends State<AddFundsScreen> {
  final TextEditingController _creditsController = TextEditingController(text: '500');
  final TextEditingController _referenceController = TextEditingController();
  Timer? _debounce;

  bool _loadingConfig = true;
  bool _loadingQuote = false;
  bool _submitting = false;
  String? _error;
  String? _statusMessage;

  Map<String, dynamic>? _config;
  Map<String, dynamic>? _quote;
  String _paymentMethod = 'safepay';
  String? _proofMime;
  String? _proofBase64;
  String? _proofName;
  String? _pendingSafepayTopUpId;
  late final String _idempotencyKey = 'mob_topup_${DateTime.now().millisecondsSinceEpoch}';

  @override
  void initState() {
    super.initState();
    _loadConfig();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _creditsController.dispose();
    _referenceController.dispose();
    super.dispose();
  }

  Future<void> _loadConfig() async {
    setState(() {
      _loadingConfig = true;
      _error = null;
    });
    try {
      final cfg = await (widget.configLoader ?? WalletService.getTopUpConfig)();
      if (!mounted) return;
      final pkgs = (cfg['creditPackages'] as List?) ?? [];
      final initialCredits = pkgs.length > 1
          ? (pkgs[1]['credits'] ?? 500)
          : (pkgs.isNotEmpty ? pkgs[0]['credits'] ?? 500 : 500);
      final methods = Map<String, dynamic>.from(cfg['methods'] as Map? ?? {});
      final spAvail = methods['safepay']?['available'] == true;
      final mbAvail = methods['manualBank']?['available'] == true;

      setState(() {
        _config = cfg;
        _creditsController.text = '$initialCredits';
        if (spAvail) {
          _paymentMethod = 'safepay';
        } else if (mbAvail) {
          _paymentMethod = 'bank_transfer';
        }
        _loadingConfig = false;
      });
      await _fetchQuote();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingConfig = false;
        _error = userFriendlyError(e, fallback: 'Unable to load top-up configuration.');
      });
    }
  }

  Future<void> _fetchQuote() async {
    final credits = int.tryParse(_creditsController.text.trim());
    if (credits == null || credits < 1 || _config == null) {
      setState(() => _quote = null);
      return;
    }
    setState(() => _loadingQuote = true);
    try {
      final res = await (widget.quoteLoader != null
          ? widget.quoteLoader!(credits, _paymentMethod)
          : WalletService.createTopUpQuote(
              creditsRequested: credits,
              paymentMethod: _paymentMethod,
            ));
      if (!mounted) return;
      setState(() {
        _quote = Map<String, dynamic>.from(res['quote'] as Map? ?? res);
        _error = null;
        _loadingQuote = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _quote = null;
        _loadingQuote = false;
        _error = userFriendlyError(e, fallback: 'Unable to calculate top-up quote.');
      });
    }
  }

  Future<void> _pickProof() async {
    try {
      final picked = await MobileDocumentService.pickProof();
      if (!mounted || picked == null) return;
      setState(() {
        _proofMime = picked['mime']?.toString();
        _proofBase64 = picked['base64']?.toString();
        _proofName = picked['name']?.toString() ?? 'Receipt selected';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = userFriendlyError(e, fallback: 'Could not select proof file.'));
    }
  }

  Future<void> _submit() async {
    final credits = int.tryParse(_creditsController.text.trim()) ?? 0;
    if (credits < 1) {
      setState(() => _error = 'Enter a valid credit amount.');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
      _statusMessage = null;
    });
    try {
      if (_paymentMethod == 'safepay') {
        final res = await WalletService.initiateSafepayTopUp(
          quoteReference: _quote?['quoteReference']?.toString(),
          creditsRequested: credits,
          expectedAmountPkr: _quote?['totalPayablePkr'] as num?,
          idempotencyKey: _idempotencyKey,
        );
        final topUp = Map<String, dynamic>.from(res['topUp'] as Map? ?? {});
        final url = res['checkoutUrl']?.toString() ?? '';
        setState(() {
          _pendingSafepayTopUpId = topUp['_id']?.toString() ?? topUp['topUpReference']?.toString();
          _statusMessage = 'Safepay checkout opened. Complete payment, then tap Verify payment status.';
        });
        if (url.isNotEmpty) {
          try {
            await MobileDocumentService.openExternalUrl(url);
          } catch (_) {}
        }
      } else {
        final ref = _referenceController.text.trim();
        if (ref.length < 6) {
          throw Exception('Enter a valid transaction reference (6–64 characters).');
        }
        if (_proofBase64 == null || _proofMime == null) {
          throw Exception('Attach a PNG, JPEG, or PDF payment receipt.');
        }
        await WalletService.submitManualTopUp(
          creditsRequested: credits,
          quoteReference: _quote?['quoteReference']?.toString(),
          expectedAmountPkr: _quote?['totalPayablePkr'] as num?,
          paymentMethod: 'bank_transfer',
          referenceNumber: ref,
          proofMime: _proofMime!,
          proofBase64: _proofBase64!,
        );
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Your payment request has been submitted for verification.')),
        );
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = userFriendlyError(e, fallback: 'Top-up request failed.'));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _verifyPendingSafepay() async {
    if (_pendingSafepayTopUpId == null) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final res = await WalletService.verifyTopUp(_pendingSafepayTopUpId!);
      if (!mounted) return;
      if (res['verified'] == true) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Funds added successfully.')),
        );
        Navigator.pop(context, true);
      } else {
        setState(() {
          _statusMessage = 'Gateway state: ${res['state'] ?? 'pending'}. No credits added yet.';
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = userFriendlyError(e, fallback: 'Verification failed.'));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final pkgs = (_config?['creditPackages'] as List?) ?? [];
    final methods = Map<String, dynamic>.from(_config?['methods'] as Map? ?? {});
    final spInfo = Map<String, dynamic>.from(methods['safepay'] as Map? ?? {});
    final mbInfo = Map<String, dynamic>.from(methods['manualBank'] as Map? ?? {});
    final dest = mbInfo['destination'] is Map
        ? Map<String, dynamic>.from(mbInfo['destination'] as Map)
        : null;
    final methodAvailable = _paymentMethod == 'safepay'
        ? spInfo['available'] == true
        : mbInfo['available'] == true;

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        elevation: 0,
        title: const Text('Add Funds'),
      ),
      body: _loadingConfig
          ? Center(child: CircularProgressIndicator(color: p.cyan))
          : ListView(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
              children: [
                Text(
                  'Available balance: ${formatCredits(widget.currentBalance)} credits',
                  style: TextStyle(color: p.textSecondary, fontSize: 13.5),
                ),
                const SizedBox(height: 16),
                if (_error != null) ...[
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: p.rose.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: p.rose.withValues(alpha: 0.35)),
                    ),
                    child: Text(_error!, style: TextStyle(color: p.rose, fontSize: 12.5)),
                  ),
                  const SizedBox(height: 12),
                ],
                if (_statusMessage != null) ...[
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: p.cyan.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: p.cyan.withValues(alpha: 0.35)),
                    ),
                    child: Text(_statusMessage!, style: TextStyle(color: p.textPrimary, fontSize: 12.5)),
                  ),
                  const SizedBox(height: 12),
                ],
                const NetShareSectionLabel('Select package'),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: pkgs.map((raw) {
                    final pkg = Map<String, dynamic>.from(raw as Map);
                    final c = pkg['credits'] ?? 0;
                    final selected = _creditsController.text.trim() == '$c';
                    return ChoiceChip(
                      label: Text('$c cr'),
                      selected: selected,
                      onSelected: (_) {
                        _creditsController.text = '$c';
                        _fetchQuote();
                      },
                    );
                  }).toList(),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: _creditsController,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(labelText: 'Custom credits amount'),
                  onChanged: (_) {
                    _debounce?.cancel();
                    _debounce = Timer(const Duration(milliseconds: 250), _fetchQuote);
                  },
                ),
                const SizedBox(height: 16),
                const NetShareSectionLabel('Payment method'),
                SegmentedButton<String>(
                  segments: const [
                    ButtonSegment(value: 'safepay', label: Text('Safepay Online')),
                    ButtonSegment(value: 'bank_transfer', label: Text('Bank Transfer')),
                  ],
                  selected: {_paymentMethod},
                  onSelectionChanged: (set) {
                    setState(() => _paymentMethod = set.first);
                    _fetchQuote();
                  },
                ),
                const SizedBox(height: 16),
                NetShareSurfaceBox(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                  child: Column(
                    children: [
                      NetShareListRow(
                        title: 'Conversion rate',
                        valueText: '${_quote?['conversionRatePkrPerCredit'] ?? _config?['conversionRatePkrPerCredit'] ?? 1} PKR / credit',
                        showChevron: false,
                      ),
                      NetShareListRow(
                        title: 'Applicable fees',
                        valueText: '${_quote?['feePkr'] ?? 0} PKR',
                        showChevron: false,
                      ),
                      if ((_quote?['bonusCredits'] as num? ?? 0) > 0)
                        NetShareListRow(
                          title: 'Promotional bonus',
                          valueText: '+${formatCredits(_quote?['bonusCredits'] as num?)} credits',
                          valueColor: p.emerald,
                          showChevron: false,
                        ),
                      NetShareListRow(
                        title: 'Total payable (PKR)',
                        valueText: _loadingQuote ? 'Calculating...' : 'PKR ${_quote?['totalPayablePkr'] ?? '—'}',
                        showChevron: false,
                      ),
                      NetShareListRow(
                        title: 'Credits to receive',
                        valueText: '${formatCredits(_quote?['totalCreditsToReceive'] as num?)} credits',
                        valueColor: p.emerald,
                        showChevron: false,
                        showDivider: false,
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
                if (_paymentMethod == 'bank_transfer') ...[
                  if (!methodAvailable || dest == null)
                    NetShareSurfaceBox(
                      child: Text(
                        mbInfo['unavailableReason']?.toString() ??
                            'Manual bank transfer is currently unavailable.',
                        style: TextStyle(color: p.amber, fontSize: 13),
                      ),
                    )
                  else ...[
                    const NetShareSectionLabel('Bank destination'),
                    NetShareSurfaceBox(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                      child: Column(
                        children: [
                          NetShareListRow(title: 'Bank', valueText: dest['bankName']?.toString() ?? '', showChevron: false),
                          NetShareListRow(title: 'Account Title', valueText: dest['accountTitle']?.toString() ?? '', showChevron: false),
                          NetShareListRow(
                            title: 'Account Number',
                            valueText: dest['accountNumber']?.toString() ?? '',
                            showChevron: false,
                            onTap: () {
                              Clipboard.setData(ClipboardData(text: dest['accountNumber']?.toString() ?? ''));
                              ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Account number copied')));
                            },
                          ),
                          if ((dest['iban']?.toString() ?? '').isNotEmpty)
                            NetShareListRow(
                              title: 'IBAN',
                              valueText: dest['iban']?.toString() ?? '',
                              showChevron: false,
                              showDivider: false,
                              onTap: () {
                                Clipboard.setData(ClipboardData(text: dest['iban']?.toString() ?? ''));
                                ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('IBAN copied')));
                              },
                            ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _referenceController,
                      decoration: const InputDecoration(labelText: 'Bank transaction reference ID'),
                    ),
                    const SizedBox(height: 12),
                    OutlinedButton.icon(
                      onPressed: _pickProof,
                      icon: const Icon(Icons.upload_file_rounded),
                      label: Text(_proofName ?? 'Upload receipt (PNG, JPEG, PDF <= 2 MB)'),
                    ),
                  ],
                ],
                const SizedBox(height: 20),
                CustomButton(
                  text: _submitting
                      ? 'Processing...'
                      : _paymentMethod == 'safepay'
                          ? 'Continue to Safepay'
                          : 'Submit Request',
                  onPressed: (_submitting || !methodAvailable || _quote == null) ? null : _submit,
                ),
                if (_pendingSafepayTopUpId != null) ...[
                  const SizedBox(height: 10),
                  OutlinedButton(
                    onPressed: _submitting ? null : _verifyPendingSafepay,
                    child: const Text('Verify payment status'),
                  ),
                ],
              ],
            ),
    );
  }
}

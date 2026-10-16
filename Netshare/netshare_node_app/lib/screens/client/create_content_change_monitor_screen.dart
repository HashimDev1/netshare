import 'package:flutter/material.dart';
import '../../services/client_api.dart';
import '../../widgets/client_widgets.dart';

class CreateContentChangeMonitorScreen extends StatefulWidget {
  final ClientApi api;
  const CreateContentChangeMonitorScreen({super.key, required this.api});

  @override
  State<CreateContentChangeMonitorScreen> createState() =>
      _CreateContentChangeMonitorScreenState();
}

class _CreateContentChangeMonitorScreenState
    extends State<CreateContentChangeMonitorScreen> {
  final _formKey = GlobalKey<FormState>();

  final _urlController = TextEditingController();
  final _intervalController = TextEditingController(text: '15');
  final _maxRunsController = TextEditingController(text: '50');
  final _budgetController = TextEditingController(text: '500');

  String _selectedRegion = 'Pakistan';
  List<String> _regions = const ['Pakistan'];

  int _perRunCredits = 10;
  int? _walletBalance;
  bool _creationEnabled = false;
  bool _loadingInitial = true;
  bool _loadingPrice = false;
  bool _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadInitialData();
  }

  @override
  void dispose() {
    _urlController.dispose();
    _intervalController.dispose();
    _maxRunsController.dispose();
    _budgetController.dispose();
    super.dispose();
  }

  Future<void> _loadInitialData() async {
    try {
      final results = await Future.wait([
        widget.api.capabilities(),
        widget.api.regions(),
        widget.api.wallet(),
      ]);

      final capabilities = results[0];
      final regionData = results[1];
      final walletData = results[2];

      final enabled = capabilities['contentChangeMonitorEnabled'] == true &&
          capabilities['publicDataFetchEnabled'] == true;
      final rawRegions = regionData['regions'] as List? ?? [];
      final regionList = rawRegions
          .map((r) => r['region']?.toString() ?? '')
          .where((r) => r.isNotEmpty)
          .toList();

      if (mounted) {
        setState(() {
          _creationEnabled = enabled;
          if (regionList.isNotEmpty) {
            _regions = regionList;
            if (!regionList.contains(_selectedRegion)) {
              _selectedRegion = regionList.first;
            }
          }
          final balance = walletData['wallet']?['balance'];
          if (balance is num) {
            _walletBalance = balance.toInt();
          }
          _loadingInitial = false;
        });
        _fetchPriceEstimate();
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = 'Failed to load configuration: $e';
          _loadingInitial = false;
        });
      }
    }
  }

  Future<void> _fetchPriceEstimate() async {
    setState(() {
      _loadingPrice = true;
    });
    try {
      final res = await widget.api.estimate(_selectedRegion, 1);
      final cost = res['estimatedCostCredits'];
      if (cost is num && cost > 0 && mounted) {
        setState(() {
          _perRunCredits = cost.toInt();
          final runs = int.tryParse(_maxRunsController.text) ?? 50;
          _budgetController.text = '${runs * _perRunCredits}';
        });
      }
    } catch (_) {
      // Keep fallback cost
    } finally {
      if (mounted) {
        setState(() {
          _loadingPrice = false;
        });
      }
    }
  }

  void _onMaxRunsChanged(String val) {
    final runs = int.tryParse(val);
    if (runs != null && runs > 0) {
      setState(() {
        _budgetController.text = '${runs * _perRunCredits}';
      });
    }
  }

  String? _validateUrl(String? val) {
    if (val == null || val.trim().isEmpty) {
      return 'Target URL is required.';
    }
    final trimmed = val.trim();
    if (trimmed.length > 2048) {
      return 'URL exceeds 2048 characters.';
    }
    final uri = Uri.tryParse(trimmed);
    if (uri == null || !uri.hasScheme || !uri.hasAuthority) {
      return 'Please enter a valid URL.';
    }
    if (uri.scheme.toLowerCase() != 'https') {
      return 'Target URL must use https:// protocol.';
    }
    if (uri.hasPort && uri.port != 443) {
      return 'Only default HTTPS port 443 is permitted.';
    }
    if (uri.userInfo.isNotEmpty) {
      return 'URL cannot contain credentials.';
    }
    if (uri.hasFragment) {
      return 'URL fragments (#) are not allowed.';
    }
    return null;
  }

  String? _validateInterval(String? val) {
    final n = int.tryParse(val ?? '');
    if (n == null || n < 5 || n > 1440) {
      return 'Interval must be between 5 and 1440 minutes.';
    }
    return null;
  }

  String? _validateMaxRuns(String? val) {
    final n = int.tryParse(val ?? '');
    if (n == null || n < 1 || n > 500) {
      return 'Maximum runs must be between 1 and 500.';
    }
    return null;
  }

  String? _validateBudget(String? val) {
    final budget = int.tryParse(val ?? '');
    if (budget == null || budget < 1 || budget > 50000) {
      return 'Budget must be between 1 and 50,000 credits.';
    }
    if (budget < _perRunCredits) {
      return 'Budget must cover at least 1 run ($_perRunCredits credits).';
    }
    final runs = int.tryParse(_maxRunsController.text) ?? 1;
    if (budget > runs * _perRunCredits) {
      return 'Budget cannot exceed ${runs * _perRunCredits} credits.';
    }
    return null;
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;

    if (!_creationEnabled) {
      mobileMessage(context,
          'Content Change Monitoring is disabled by backend feature gating.');
      return;
    }

    final budget = int.tryParse(_budgetController.text) ?? 0;
    if (_walletBalance != null && budget > _walletBalance!) {
      mobileMessage(context,
          'Insufficient balance. Need $budget credits but have $_walletBalance.');
      return;
    }

    setState(() {
      _submitting = true;
    });

    try {
      final input = {
        'targetUrl': _urlController.text.trim(),
        'targetRegion': _selectedRegion,
        'intervalMinutes': int.parse(_intervalController.text),
        'maxRuns': int.parse(_maxRunsController.text),
        'creditBudget': budget,
      };

      await widget.api.createContentChangeMonitor(input);
      if (mounted) {
        mobileMessage(context, 'Content change monitor scheduled successfully.');
        Navigator.pop(context);
      }
    } catch (e) {
      if (mounted) {
        mobileMessage(context, 'Failed to create monitor: $e');
      }
    } finally {
      if (mounted) {
        setState(() {
          _submitting = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Create Change Monitor'),
      ),
      body: _loadingInitial
          ? const Center(child: CircularProgressIndicator())
          : Form(
              key: _formKey,
              child: ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  if (_error != null)
                    Card(
                      color: Colors.red.shade900.withAlpha(80),
                      margin: const EdgeInsets.only(bottom: 16),
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Text(_error!,
                            style: const TextStyle(color: Colors.white)),
                      ),
                    ),

                  if (!_creationEnabled)
                    Card(
                      color: Colors.red.shade900.withAlpha(50),
                      margin: const EdgeInsets.only(bottom: 16),
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Row(
                          children: [
                            Icon(Icons.shield_outlined,
                                color: Colors.red.shade300),
                            const SizedBox(width: 12),
                            const Expanded(
                              child: Text(
                                'Service Disabled: Content Change Monitoring and Public Data Fetch flags must both be enabled.',
                                style: TextStyle(fontSize: 12),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),

                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'Target & Region',
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          const SizedBox(height: 12),
                          TextFormField(
                            controller: _urlController,
                            decoration: const InputDecoration(
                              labelText: 'Target URL (HTTPS) *',
                              hintText: 'https://example.com/page',
                              helperText:
                                  'Public HTTPS, port 443. Preserves 16 KiB limit.',
                              prefixIcon: Icon(Icons.language),
                            ),
                            keyboardType: TextInputType.url,
                            validator: _validateUrl,
                          ),
                          const SizedBox(height: 16),
                          DropdownButtonFormField<String>(
                            initialValue: _selectedRegion,
                            decoration: const InputDecoration(
                              labelText: 'Geographic Region *',
                              prefixIcon: Icon(Icons.public),
                            ),
                            items: _regions
                                .map((r) => DropdownMenuItem(
                                      value: r,
                                      child: Text(r),
                                    ))
                                .toList(),
                            onChanged: (val) {
                              if (val != null) {
                                setState(() {
                                  _selectedRegion = val;
                                });
                                _fetchPriceEstimate();
                              }
                            },
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),

                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'Monitoring Schedule',
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          const SizedBox(height: 12),
                          Wrap(
                            spacing: 8,
                            children: [5, 15, 30, 60, 360, 1440]
                                .map(
                                  (mins) => ChoiceChip(
                                    label: Text(
                                        mins < 60 ? '${mins}m' : '${mins ~/ 60}h'),
                                    selected:
                                        _intervalController.text == '$mins',
                                    onSelected: (sel) {
                                      if (sel) {
                                        setState(() {
                                          _intervalController.text = '$mins';
                                        });
                                      }
                                    },
                                  ),
                                )
                                .toList(),
                          ),
                          const SizedBox(height: 12),
                          TextFormField(
                            controller: _intervalController,
                            decoration: const InputDecoration(
                              labelText: 'Interval (Minutes) *',
                              prefixIcon: Icon(Icons.timer_outlined),
                            ),
                            keyboardType: TextInputType.number,
                            validator: _validateInterval,
                          ),
                          const SizedBox(height: 16),
                          TextFormField(
                            controller: _maxRunsController,
                            decoration: const InputDecoration(
                              labelText: 'Max Runs (1–500) *',
                              prefixIcon: Icon(Icons.repeat),
                            ),
                            keyboardType: TextInputType.number,
                            onChanged: _onMaxRunsChanged,
                            validator: _validateMaxRuns,
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),

                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'Budget & Credits',
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          const SizedBox(height: 8),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                _loadingPrice
                                    ? 'Estimating cost...'
                                    : 'Cost per run: $_perRunCredits credits',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: Colors.grey.shade400,
                                ),
                              ),
                              if (_walletBalance != null)
                                Text(
                                  'Balance: $_walletBalance credits',
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                    color: _walletBalance! <
                                            (int.tryParse(_budgetController.text) ??
                                                0)
                                        ? Colors.red.shade300
                                        : Colors.green.shade300,
                                  ),
                                ),
                            ],
                          ),
                          const SizedBox(height: 12),
                          TextFormField(
                            controller: _budgetController,
                            decoration: const InputDecoration(
                              labelText: 'Total Credit Budget *',
                              prefixIcon: Icon(Icons.account_balance_wallet),
                              helperText:
                                  'Reserved atomically. Unspent credits are refunded.',
                            ),
                            keyboardType: TextInputType.number,
                            validator: _validateBudget,
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 24),

                  FilledButton(
                    onPressed: (_submitting || !_creationEnabled)
                        ? null
                        : _submit,
                    style: FilledButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 16),
                    ),
                    child: _submitting
                        ? const SizedBox(
                            height: 20,
                            width: 20,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Text(
                            'Schedule Monitor',
                            style: TextStyle(fontSize: 16),
                          ),
                  ),
                ],
              ),
            ),
    );
  }
}

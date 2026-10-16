import 'package:flutter/material.dart';
import '../../services/client_api.dart';
import '../../widgets/client_widgets.dart';

class CreateUptimeMonitorScreen extends StatefulWidget {
  final ClientApi api;
  const CreateUptimeMonitorScreen({super.key, required this.api});

  @override
  State<CreateUptimeMonitorScreen> createState() =>
      _CreateUptimeMonitorScreenState();
}

class _CreateUptimeMonitorScreenState extends State<CreateUptimeMonitorScreen> {
  final _formKey = GlobalKey<FormState>();

  final _urlController = TextEditingController();
  final _statusController = TextEditingController(text: '200');
  final _intervalController = TextEditingController(text: '15');
  final _maxRunsController = TextEditingController(text: '50');
  final _budgetController = TextEditingController(text: '500');

  String _selectedRegion = 'Pakistan';
  List<String> _regions = const ['Pakistan'];

  int _perRunCredits = 10;
  int? _walletBalance;
  bool _featureEnabled = true;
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
    _statusController.dispose();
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

      final enabled = capabilities['regionalUptimeMonitorEnabled'] == true;
      final rawRegions = regionData['regions'] as List? ?? [];
      final regionList = rawRegions
          .map((r) => r['region']?.toString() ?? '')
          .where((r) => r.isNotEmpty)
          .toList();

      if (mounted) {
        setState(() {
          _featureEnabled = enabled;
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
          _error = 'Failed to load initial configuration: $e';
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
      final cost = res['quote']?['totalCredits'];
      if (cost is num && cost > 0 && mounted) {
        setState(() {
          _perRunCredits = cost.toInt();
          final runs = int.tryParse(_maxRunsController.text) ?? 50;
          final maxAllowed = _perRunCredits * runs;
          final currentBudget = int.tryParse(_budgetController.text) ?? 0;
          if (currentBudget < _perRunCredits) {
            _budgetController.text = '$_perRunCredits';
          } else if (currentBudget > maxAllowed) {
            _budgetController.text = '$maxAllowed';
          }
        });
      }
    } catch (_) {
      /* Keep fallback perRunCredits */
    } finally {
      if (mounted) {
        setState(() {
          _loadingPrice = false;
        });
      }
    }
  }

  String? _validateUrl(String? value) {
    if (value == null || value.trim().isEmpty) {
      return 'Target URL is required.';
    }
    final trimmed = value.trim();
    if (trimmed.length > 2048) {
      return 'Target URL cannot exceed 2048 characters.';
    }
    final uri = Uri.tryParse(trimmed);
    if (uri == null || !uri.hasScheme || uri.scheme != 'https') {
      return 'Target URL must use https://';
    }
    if (uri.hasPort && uri.port != 443) {
      return 'Target URL must use port 443.';
    }
    if (uri.userInfo.isNotEmpty) {
      return 'URL credentials are not permitted.';
    }
    if (uri.hasFragment) {
      return 'URL fragments (#) are not permitted.';
    }
    return null;
  }

  Future<void> _submit() async {
    if (!_featureEnabled) {
      mobileMessage(context, 'Regional Uptime Monitoring is disabled.');
      return;
    }
    if (!_formKey.currentState!.validate()) {
      return;
    }

    final targetUrl = _urlController.text.trim();
    final expectedStatusCode = int.parse(_statusController.text);
    final intervalMinutes = int.parse(_intervalController.text);
    final maxRuns = int.parse(_maxRunsController.text);
    final creditBudget = int.parse(_budgetController.text);

    if (_walletBalance != null && _walletBalance! < creditBudget) {
      mobileMessage(
        context,
        'Insufficient balance: $_walletBalance credits available, but $creditBudget credits required.',
      );
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });

    try {
      await widget.api.createUptimeMonitor({
        'targetUrl': targetUrl,
        'targetRegion': _selectedRegion,
        'expectedStatusCode': expectedStatusCode,
        'intervalMinutes': intervalMinutes,
        'maxRuns': maxRuns,
        'creditBudget': creditBudget,
      });

      if (mounted) {
        mobileMessage(context, 'Regional Uptime Monitor created successfully.');
        Navigator.pop(context);
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString();
          _submitting = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loadingInitial) {
      return Scaffold(
        appBar: AppBar(title: const Text('Create Uptime Monitor')),
        body: const Center(child: CircularProgressIndicator()),
      );
    }

    final runs = int.tryParse(_maxRunsController.text) ?? 50;
    final maxBudget = _perRunCredits * runs;

    return Scaffold(
      appBar: AppBar(title: const Text('Create Uptime Monitor')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (!_featureEnabled)
            Card(
              color: Colors.red.shade900.withAlpha(50),
              shape: RoundedRectangleBorder(
                side: BorderSide(color: Colors.red.shade400),
                borderRadius: BorderRadius.circular(8),
              ),
              child: const Padding(
                padding: EdgeInsets.all(12),
                child: Row(
                  children: [
                    Icon(Icons.shield_outlined, color: Colors.amber),
                    SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        'Regional Uptime Monitoring is currently disabled. Submissions will be rejected by backend policy.',
                        style: TextStyle(fontSize: 13),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(
                _error!,
                style: const TextStyle(color: Colors.red, fontSize: 13),
              ),
            ),
          Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextFormField(
                  controller: _urlController,
                  decoration: const InputDecoration(
                    labelText: 'Target URL *',
                    hintText: 'https://api.example.com/health',
                    helperText: 'Must be public HTTPS (port 443)',
                    border: OutlineInputBorder(),
                  ),
                  keyboardType: TextInputType.url,
                  validator: _validateUrl,
                  enabled: _featureEnabled && !_submitting,
                ),
                const SizedBox(height: 16),
                DropdownButtonFormField<String>(
                  initialValue: _selectedRegion,
                  decoration: const InputDecoration(
                    labelText: 'Edge Region *',
                    border: OutlineInputBorder(),
                  ),
                  items: _regions
                      .map((r) => DropdownMenuItem(value: r, child: Text(r)))
                      .toList(),
                  onChanged: _featureEnabled && !_submitting
                      ? (value) {
                          if (value != null) {
                            setState(() {
                              _selectedRegion = value;
                            });
                            _fetchPriceEstimate();
                          }
                        }
                      : null,
                ),
                const SizedBox(height: 16),
                Row(
                  children: [
                    Expanded(
                      child: TextFormField(
                        controller: _statusController,
                        decoration: const InputDecoration(
                          labelText: 'Expected Status *',
                          helperText: 'e.g. 200, 204',
                          border: OutlineInputBorder(),
                        ),
                        keyboardType: TextInputType.number,
                        validator: (val) {
                          final n = int.tryParse(val ?? '');
                          if (n == null || n < 100 || n > 599) {
                            return '100 - 599';
                          }
                          return null;
                        },
                        enabled: _featureEnabled && !_submitting,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: TextFormField(
                        controller: _intervalController,
                        decoration: const InputDecoration(
                          labelText: 'Interval (min) *',
                          helperText: '5 - 1440 min',
                          border: OutlineInputBorder(),
                        ),
                        keyboardType: TextInputType.number,
                        validator: (val) {
                          final n = int.tryParse(val ?? '');
                          if (n == null || n < 5 || n > 1440) {
                            return '5 - 1440 min';
                          }
                          return null;
                        },
                        enabled: _featureEnabled && !_submitting,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  children: [5, 15, 30, 60].map((m) {
                    return ActionChip(
                      label: Text('${m}m'),
                      onPressed: _featureEnabled && !_submitting
                          ? () => setState(() => _intervalController.text = '$m')
                          : null,
                    );
                  }).toList(),
                ),
                const SizedBox(height: 16),
                Row(
                  children: [
                    Expanded(
                      child: TextFormField(
                        controller: _maxRunsController,
                        decoration: const InputDecoration(
                          labelText: 'Max Runs *',
                          helperText: '1 - 500 runs',
                          border: OutlineInputBorder(),
                        ),
                        keyboardType: TextInputType.number,
                        validator: (val) {
                          final n = int.tryParse(val ?? '');
                          if (n == null || n < 1 || n > 500) {
                            return '1 - 500';
                          }
                          return null;
                        },
                        onChanged: (val) {
                          final r = int.tryParse(val);
                          if (r != null && r > 0) {
                            final max = _perRunCredits * r;
                            final cur = int.tryParse(_budgetController.text) ?? 0;
                            if (cur > max) {
                              _budgetController.text = '$max';
                            }
                            setState(() {});
                          }
                        },
                        enabled: _featureEnabled && !_submitting,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: TextFormField(
                        controller: _budgetController,
                        decoration: InputDecoration(
                          labelText: 'Credit Budget *',
                          helperText: '$_perRunCredits - $maxBudget credits',
                          border: const OutlineInputBorder(),
                        ),
                        keyboardType: TextInputType.number,
                        validator: (val) {
                          final n = int.tryParse(val ?? '');
                          if (n == null || n < _perRunCredits) {
                            return 'Min $_perRunCredits';
                          }
                          if (n > maxBudget) {
                            return 'Max $maxBudget';
                          }
                          return null;
                        },
                        enabled: _featureEnabled && !_submitting,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 20),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Estimated Cost & Wallet',
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            const Text('Price per run:'),
                            Text(
                              _loadingPrice
                                  ? 'Estimating...'
                                  : '$_perRunCredits credits',
                              style: const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ],
                        ),
                        const SizedBox(height: 4),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            const Text('Wallet balance:'),
                            Text(
                              _walletBalance != null
                                  ? '$_walletBalance credits'
                                  : '--',
                              style: const TextStyle(
                                fontWeight: FontWeight.bold,
                                color: Colors.green,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 24),
                FilledButton.icon(
                  onPressed: _featureEnabled && !_submitting ? _submit : null,
                  icon: _submitting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.flash_on),
                  label: Text(_submitting ? 'Scheduling...' : 'Schedule Monitor'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

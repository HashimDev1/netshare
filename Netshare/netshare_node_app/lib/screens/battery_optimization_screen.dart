import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../services/vpn_service.dart';
import '../widgets/custom_button.dart';

/// Guides users (especially on OPPO ColorOS / Android 15 devices) on configuring
/// unrestricted background battery usage without silently modifying settings or
/// falsely claiming unrestricted operation when verification is incomplete.
class BatteryOptimizationScreen extends StatefulWidget {
  final Future<BatteryOptimizationStatus> Function()? statusLoader;
  final Future<Map<String, dynamic>> Function()? batterySettingsLauncher;
  final Future<Map<String, dynamic>> Function()? appInfoLauncher;

  const BatteryOptimizationScreen({
    super.key,
    this.statusLoader,
    this.batterySettingsLauncher,
    this.appInfoLauncher,
  });

  @override
  State<BatteryOptimizationScreen> createState() =>
      _BatteryOptimizationScreenState();
}

class _BatteryOptimizationScreenState extends State<BatteryOptimizationScreen>
    with WidgetsBindingObserver {
  BatteryOptimizationStatus _status = BatteryOptimizationStatus.unverified();
  bool _loading = true;
  String? _actionFeedback;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refreshStatus();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _refreshStatus();
    }
  }

  Future<void> _refreshStatus() async {
    setState(() => _loading = true);
    final loaded = await (widget.statusLoader ??
        NetShareVpnBridge.getBatteryOptimizationStatus)();
    if (!mounted) return;
    setState(() {
      _status = loaded;
      _loading = false;
    });
  }

  Future<void> _openBatteryOptimizationList() async {
    final result = await (widget.batterySettingsLauncher ??
        NetShareVpnBridge.openBatteryOptimizationSettingsWithDetails)();
    if (!mounted) return;
    final launched = result['launched'] == true;
    final fallbackUsed = result['fallbackUsed'] == true;
    setState(() {
      if (!launched) {
        _actionFeedback =
            'This device did not expose a direct battery optimization screen. Follow the manual instructions below.';
      } else if (fallbackUsed) {
        _actionFeedback =
            'Opened App Info fallback because direct battery list was unavailable.';
      } else {
        _actionFeedback = null;
      }
    });
  }

  Future<void> _openAppInfo() async {
    final result = await (widget.appInfoLauncher ??
        NetShareVpnBridge.openAppInfoSettingsWithDetails)();
    if (!mounted) return;
    if (result['launched'] != true) {
      setState(() {
        _actionFeedback =
            'Unable to launch App Info directly. Open Android Settings manually using the steps below.';
      });
    } else {
      setState(() => _actionFeedback = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final statusColor = !_status.verified
        ? p.textSecondary
        : (_status.backgroundRestricted || !_status.dozeExempt
            ? p.amber
            : (_status.requiresOemManualCheck
                ? p.cyan
                : p.emerald));

    final deviceSummary = [
      if (_status.manufacturer.isNotEmpty) _status.manufacturer.toUpperCase(),
      if (_status.model.isNotEmpty) _status.model,
      if (_status.androidRelease.isNotEmpty) 'Android ${_status.androidRelease}',
    ].join(' · ');

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        title: const Text('Background & Battery Guide'),
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        elevation: 0,
        actions: [
          IconButton(
            tooltip: 'Refresh status',
            onPressed: _refreshStatus,
            icon: Icon(Icons.refresh_rounded, color: p.cyan),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _refreshStatus,
        color: p.cyan,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: p.surface,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: statusColor.withValues(alpha: 0.45)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(
                        _status.isRestrictedOrUnverified
                            ? Icons.battery_alert_rounded
                            : Icons.verified_user_rounded,
                        color: statusColor,
                        size: 20,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          _loading ? 'Checking restriction state…' : _status.statusLabel,
                          style: TextStyle(
                            color: statusColor,
                            fontSize: 15,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ],
                  ),
                  if (deviceSummary.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      deviceSummary,
                      style: TextStyle(
                        color: p.textMuted,
                        fontSize: 12,
                      ),
                    ),
                  ],
                  const SizedBox(height: 10),
                  _statusRow(
                    p,
                    'Android Doze Exemption',
                    !_status.verified
                        ? 'Unverified'
                        : (_status.dozeExempt ? 'Granted' : 'Restricted (Not Exempt)'),
                    !_status.verified
                        ? p.textSecondary
                        : (_status.dozeExempt ? p.emerald : p.amber),
                  ),
                  const SizedBox(height: 6),
                  _statusRow(
                    p,
                    'Background Restriction Bucket',
                    !_status.verified
                        ? 'Unverified'
                        : (_status.backgroundRestricted ? 'Restricted by OS' : 'Not Restricted'),
                    !_status.verified
                        ? p.textSecondary
                        : (_status.backgroundRestricted ? p.rose : p.emerald),
                  ),
                  if (_status.verified && _status.dozeExempt && _status.requiresOemManualCheck) ...[
                    const SizedBox(height: 10),
                    Text(
                      'Note: Standard Android Doze exemption is enabled, but ColorOS / OEM battery controls cannot be verified programmatically. Confirm "Allow background activity" in App Info -> Battery usage.',
                      style: TextStyle(
                        color: p.textSecondary,
                        fontSize: 12,
                        height: 1.4,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: p.surface,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: p.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Why Unrestricted Background Usage Is Needed',
                    style: TextStyle(
                      color: p.textPrimary,
                      fontSize: 14,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    '• Keeps your 10-second Socket.IO heartbeats active when minimized or locked.\n'
                    '• Prevents Android Doze from disconnecting signaling before the 35-second timeout.\n'
                    '• Allows network switches (Wi-Fi <-> Mobile Data) to re-verify your public exit country automatically.\n'
                    '• Android 15 still enforces platform foreground-service quotas (such as 6-hour rolling limits for dataSync services) even when battery optimization is ignored.',
                    style: TextStyle(
                      color: p.textSecondary,
                      fontSize: 12.5,
                      height: 1.45,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
            if (_actionFeedback != null) ...[
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: p.amber.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: p.amber.withValues(alpha: 0.35)),
                ),
                child: Text(
                  _actionFeedback!,
                  style: TextStyle(color: p.amber, fontSize: 12.5),
                ),
              ),
              const SizedBox(height: 12),
            ],
            CustomButton(
              text: 'Open App Info & Battery Usage (Recommended on OPPO)',
              icon: Icons.tune_rounded,
              onPressed: _openAppInfo,
            ),
            const SizedBox(height: 10),
            CustomButton(
              text: 'Open System Battery Optimization List',
              icon: Icons.battery_saver_rounded,
              outlined: true,
              onPressed: _openBatteryOptimizationList,
            ),
            const SizedBox(height: 16),
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: p.surface,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: p.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Manual Configuration Steps',
                    style: TextStyle(
                      color: p.textPrimary,
                      fontSize: 14,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'OPPO / ColorOS (Android 15):\n'
                    '1. Open Settings -> Apps -> App management -> NetShare.\n'
                    '2. Tap Battery usage -> enable "Allow background activity" (or select Unrestricted).\n'
                    '3. Ensure "Pause app activity if unused" is disabled if testing long idle sessions.\n\n'
                    'Generic Android:\n'
                    '1. Open Settings -> Apps -> NetShare -> App battery usage.\n'
                    '2. Enable "Allow background usage" and select "Unrestricted".',
                    style: TextStyle(
                      color: p.textSecondary,
                      fontSize: 12.5,
                      height: 1.45,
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

  Widget _statusRow(NetSharePalette p, String label, String value, Color valueColor) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Text(
          label,
          style: TextStyle(color: p.textSecondary, fontSize: 12.5),
        ),
        Text(
          value,
          style: TextStyle(
            color: valueColor,
            fontSize: 12.5,
            fontWeight: FontWeight.w700,
          ),
        ),
      ],
    );
  }
}

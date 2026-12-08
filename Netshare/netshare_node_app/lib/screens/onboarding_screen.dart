import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../core/theme/theme_controller.dart';
import '../services/vpn_service.dart';
import '../widgets/brand_logo.dart';
import '../widgets/custom_button.dart';
import 'battery_optimization_screen.dart';
import 'node_dashboard_screen.dart';

class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key});

  static const String prefKey = 'has_completed_onboarding';

  static Future<bool> shouldShow() async {
    final prefs = await SharedPreferences.getInstance();
    return !(prefs.getBool(prefKey) ?? false);
  }

  static Future<void> markCompleted() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(prefKey, true);
  }

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final PageController _pageController = PageController();
  int _currentPage = 0;
  bool _vpnGranted = false;
  bool _externalVpnActive = false;
  bool _isCheckingVpn = false;
  bool _batteryIgnored = false;

  @override
  void initState() {
    super.initState();
    _checkPermissions();
  }

  Future<void> _checkPermissions() async {
    final netState = await NetShareVpnBridge.readNativeNetworkState();
    final externalVpn = netState['externalVpnActive'] == true ||
        netState['vpnRouted'] == true;
    final hasVpn = externalVpn ? false : await NetShareVpnBridge.checkPermission();
    final batteryIgnored = await NetShareVpnBridge.isBatteryOptimizationIgnored();
    if (mounted) {
      setState(() {
        _externalVpnActive = externalVpn;
        _vpnGranted = hasVpn;
        _batteryIgnored = batteryIgnored;
      });
    }
  }

  Future<void> _requestVpn() async {
    final netState = await NetShareVpnBridge.readNativeNetworkState();
    if (netState['externalVpnActive'] == true || netState['vpnRouted'] == true) {
      if (mounted) {
        setState(() {
          _externalVpnActive = true;
          _vpnGranted = false;
        });
      }
      return;
    }
    setState(() => _isCheckingVpn = true);
    try {
      final granted = await NetShareVpnBridge.requestPermission();
      if (mounted) {
        setState(() {
          _vpnGranted = granted;
          _isCheckingVpn = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _isCheckingVpn = false);
    }
  }

  Future<void> _openBatterySettings() async {
    await Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => const BatteryOptimizationScreen(),
      ),
    );
    await _checkPermissions();
  }

  Future<void> _finishOnboarding() async {
    await OnboardingScreen.markCompleted();
    if (!mounted) return;
    Navigator.of(context).pushAndRemoveUntil(
      MaterialPageRoute(builder: (_) => const NodeDashboardScreen()),
      (_) => false,
    );
  }

  void _nextPage() {
    if (_currentPage < 3) {
      _pageController.nextPage(
        duration: const Duration(milliseconds: 300),
        curve: Curves.easeInOut,
      );
    } else {
      _finishOnboarding();
    }
  }

  void _prevPage() {
    if (_currentPage > 0) {
      _pageController.previousPage(
        duration: const Duration(milliseconds: 300),
        curve: Curves.easeInOut,
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return Scaffold(
      backgroundColor: p.canvas,
      body: SafeArea(
        child: Column(
          children: [
            // Top Bar
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Flexible(
                    child: BrandLogo(size: 24, subtitle: 'Onboarding'),
                  ),
                  if (_currentPage < 3)
                    TextButton(
                      onPressed: _finishOnboarding,
                      child: Text(
                        'Skip',
                        style: TextStyle(
                          color: p.textSecondary,
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                ],
              ),
            ),

            // Stepper Dots
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: List.generate(4, (index) {
                  final active = index == _currentPage;
                  return AnimatedContainer(
                    duration: const Duration(milliseconds: 250),
                    margin: const EdgeInsets.symmetric(horizontal: 4),
                    width: active ? 22 : 6,
                    height: 6,
                    decoration: BoxDecoration(
                      color: active ? p.cyan : p.border,
                      borderRadius: BorderRadius.circular(3),
                    ),
                  );
                }),
              ),
            ),

            // Content Pages
            Expanded(
              child: PageView(
                controller: _pageController,
                onPageChanged: (page) {
                  setState(() => _currentPage = page);
                  _checkPermissions();
                },
                children: [
                  _buildStep1Welcome(p),
                  _buildStep2DataAndBattery(p),
                  _buildStep3VpnAndForeground(p),
                  _buildStep4Ready(p),
                ],
              ),
            ),

            // Bottom Navigation Bar
            Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                color: p.surface,
                border: Border(
                  top: BorderSide(color: p.border),
                ),
              ),
              child: Row(
                children: [
                  if (_currentPage > 0) ...[
                    OutlinedButton(
                      onPressed: _prevPage,
                      style: OutlinedButton.styleFrom(
                        foregroundColor: p.textPrimary,
                        side: BorderSide(color: p.border),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10),
                        ),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 18,
                          vertical: 12,
                        ),
                      ),
                      child: const Text('Back'),
                    ),
                    const SizedBox(width: 12),
                  ],
                  Expanded(
                    child: CustomButton(
                      text: _currentPage == 3 ? 'Get Started' : 'Continue',
                      onPressed: _nextPage,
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

  Widget _buildStep1Welcome(NetSharePalette p) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: p.cyan.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              'STEP 1 OF 4 · OVERVIEW',
              style: TextStyle(
                color: p.cyan,
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
              ),
            ),
          ),
          const SizedBox(height: 14),
          Text(
            'Welcome to NetShare Node Network',
            style: TextStyle(
              color: p.textPrimary,
              fontSize: 24,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.5,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            'You are contributing your spare mobile internet connection to help verified clients perform authorized website accessibility and latency testing.',
            style: TextStyle(
              color: p.textSecondary,
              fontSize: 14,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 24),
          _buildInfoCard(
            p,
            icon: Icons.shield_outlined,
            title: 'Privacy & Security Guarantee',
            description:
                'Only authorized, public HTTP/HTTPS testing tasks targeting whitelisted public websites are routed. Your personal data, device storage, browser history, and local network remain completely isolated.',
          ),
          const SizedBox(height: 14),
          _buildInfoCard(
            p,
            icon: Icons.monetization_on_outlined,
            title: 'Earn Credits Automatically',
            description:
                'Receive verified credit rewards for every completed task and every MB of contributed bandwidth. Withdraw credits anytime from your node wallet.',
          ),
        ],
      ),
    );
  }

  Widget _buildStep2DataAndBattery(NetSharePalette p) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: p.cyan.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              'STEP 2 OF 4 · USAGE & POWER',
              style: TextStyle(
                color: p.cyan,
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
              ),
            ),
          ),
          const SizedBox(height: 14),
          Text(
            'Bandwidth & Battery Transparency',
            style: TextStyle(
              color: p.textPrimary,
              fontSize: 24,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.5,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            'You retain full control over your bandwidth limits and device power consumption at all times.',
            style: TextStyle(
              color: p.textSecondary,
              fontSize: 14,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 20),
          _buildInfoCard(
            p,
            icon: Icons.data_usage_outlined,
            title: 'Bandwidth Safeguards',
            description:
                'NetShare stops participation automatically once your monthly quota is reached (default 2,048 MB). You can adjust this limit anytime in Node Settings.',
          ),
          const SizedBox(height: 14),
          _buildInfoCard(
            p,
            icon: Icons.battery_charging_full_outlined,
            title: 'Background Battery Optimization',
            description:
                'NetShare needs to remain active while you contribute bandwidth. Your phone may limit background activity to save battery.',
          ),
          const SizedBox(height: 16),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: p.surface,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: p.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'Background Power Optimization',
                      style: TextStyle(
                        color: p.textPrimary,
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 3,
                      ),
                      decoration: BoxDecoration(
                        color: _batteryIgnored
                            ? p.emerald.withValues(alpha: 0.15)
                            : p.amber.withValues(alpha: 0.15),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        _batteryIgnored ? 'Optimal' : 'Standard',
                        style: TextStyle(
                          color: _batteryIgnored
                              ? p.emerald
                              : p.amber,
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  'To prevent Android from killing participation when your phone is locked or minimized, you can optionally allow background execution in battery settings.',
                  style: TextStyle(
                    color: p.textSecondary,
                    fontSize: 12,
                    height: 1.4,
                  ),
                ),
                const SizedBox(height: 12),
                OutlinedButton.icon(
                  onPressed: _openBatterySettings,
                  icon: const Icon(Icons.settings, size: 15),
                  label: Text(
                    _batteryIgnored
                        ? 'Review Battery Settings'
                        : 'Configure Battery Settings (Optional)',
                  ),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: p.cyan,
                    side: BorderSide(
                      color: p.cyan.withValues(alpha: 0.3),
                    ),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(8),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildStep3VpnAndForeground(NetSharePalette p) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: p.cyan.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              'STEP 3 OF 4 · PERMISSIONS & CONSENT',
              style: TextStyle(
                color: p.cyan,
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
              ),
            ),
          ),
          const SizedBox(height: 14),
          Text(
            'Android VPN & System Consent',
            style: TextStyle(
              color: p.textPrimary,
              fontSize: 24,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.5,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            'Android requires explicit user confirmation before an application can bind the local VpnService and start controlled traffic forwarding.',
            style: TextStyle(
              color: p.textSecondary,
              fontSize: 14,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 20),
          _buildInfoCard(
            p,
            icon: Icons.vpn_lock_outlined,
            title: 'Controlled TUN Forwarding Only',
            description:
                'Unlike commercial VPNs that route all device traffic (0.0.0.0/0), NetShare binds exclusively to an internal subnet (10.254.1.0/24) for dispatched tasks. Your other apps remain completely unaffected.',
          ),
          const SizedBox(height: 14),
          _buildInfoCard(
            p,
            icon: Icons.notifications_active_outlined,
            title: 'Persistent Status Notification',
            description:
                'While participating, a persistent Android notification informs you that the node is active. You can stop participation at any time with one tap.',
          ),
          const SizedBox(height: 20),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: p.surface,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(
                color: (_externalVpnActive || _vpnGranted)
                    ? p.emerald.withValues(alpha: 0.4)
                    : p.border,
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(
                      (_externalVpnActive || _vpnGranted)
                          ? Icons.check_circle
                          : Icons.vpn_lock_outlined,
                      color: (_externalVpnActive || _vpnGranted)
                          ? p.emerald
                          : p.amber,
                      size: 20,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _externalVpnActive
                            ? 'External VPN Active — Passthrough Mode Ready'
                            : (_vpnGranted
                                ? 'Optional TUN Permission Granted'
                                : 'Optional Internal TUN Permission'),
                        style: TextStyle(
                          color: p.textPrimary,
                          fontSize: 14,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  _externalVpnActive
                      ? 'An external VPN is connected. NetShare participates safely in passthrough mode without touching or disconnecting your VPN.'
                      : (_vpnGranted
                          ? 'The system has authorized NetShare VpnService for specialized browser inspection tasks.'
                          : 'You can start node participation right away without granting Android VPN permission. Optional VPN consent is only needed later if your node executes isolated Browser Page Inspect tasks while no external VPN is connected.'),
                  style: TextStyle(
                    color: p.textSecondary,
                    fontSize: 12,
                    height: 1.4,
                  ),
                ),
                if (!_externalVpnActive && !_vpnGranted) ...[
                  const SizedBox(height: 14),
                  CustomButton(
                    text: _isCheckingVpn ? 'Prompting Android...' : 'Grant Optional TUN Consent',
                    outlined: true,
                    onPressed: _isCheckingVpn ? null : _requestVpn,
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildStep4Ready(NetSharePalette p) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: p.emerald.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              'STEP 4 OF 4 · READY',
              style: TextStyle(
                color: p.emerald,
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
              ),
            ),
          ),
          const SizedBox(height: 14),
          Text(
            'Setup Completed',
            style: TextStyle(
              color: p.textPrimary,
              fontSize: 24,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.5,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            'Your Android node participant agent is ready. You can start and stop participation anytime directly from your dashboard.',
            style: TextStyle(
              color: p.textSecondary,
              fontSize: 14,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 24),
          _buildCheckItem(
            p,
            'Node account authenticated & verified',
            completed: true,
          ),
          _buildCheckItem(
            p,
            'Task execution engine initialized',
            completed: true,
          ),
          _buildCheckItem(
            p,
            _externalVpnActive
                ? 'External VPN passthrough ready (non-intrusive)'
                : (_vpnGranted
                    ? 'Optional internal TUN consent prepared'
                    : 'Participation ready (internal TUN optional)'),
            completed: true,
          ),
          _buildCheckItem(
            p,
            'Observed public-IP country detection active',
            completed: true,
          ),
          const SizedBox(height: 24),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: p.surface,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: p.border),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(Icons.info_outline, color: p.cyan, size: 20),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    'You can review or adjust your bandwidth quota, speed caps, and maximum concurrent tasks anytime from Node Settings.',
                    style: TextStyle(
                      color: p.textSecondary,
                      fontSize: 12.5,
                      height: 1.4,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCheckItem(
    NetSharePalette p,
    String label, {
    required bool completed,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Row(
        children: [
          Container(
            width: 22,
            height: 22,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: completed
                  ? p.emerald.withValues(alpha: 0.15)
                  : p.amber.withValues(alpha: 0.15),
            ),
            child: Icon(
              completed ? Icons.check : Icons.hourglass_top,
              color: completed ? p.emerald : p.amber,
              size: 14,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              label,
              style: TextStyle(
                color: completed ? p.textPrimary : p.textSecondary,
                fontSize: 13.5,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildInfoCard(
    NetSharePalette p, {
    required IconData icon,
    required String title,
    required String description,
  }) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: p.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: p.border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: p.canvas,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: p.border),
            ),
            child: Icon(icon, color: p.cyan, size: 20),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: TextStyle(
                    color: p.textPrimary,
                    fontSize: 14,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  description,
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
    );
  }
}

import 'dart:async';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/config/backend_config.dart';
import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/marketplace_models.dart';
import '../models/node_device_model.dart';
import '../models/user_model.dart';
import '../models/wallet_model.dart';
import '../services/api_service.dart';
import '../services/auth_service.dart';
import '../services/backend_connectivity_service.dart';
import '../services/egress_probe_service.dart';
import '../services/foreground_node_service.dart';
import '../services/marketplace_service.dart';
import '../services/node_service.dart';
import '../services/user_service.dart';
import '../services/vpn_service.dart';
import '../services/wallet_service.dart';
import '../widgets/brand_logo.dart';
import '../widgets/custom_button.dart';
import '../widgets/netshare_ui.dart';
import '../widgets/node_bottom_nav.dart';
import '../widgets/notification_button.dart';
import 'assigned_task_screen.dart';
import 'battery_optimization_screen.dart';
import 'login_screen.dart';
import 'marketplace_screen.dart';
import 'node_registration_screen.dart';
import 'profile_screen.dart';
import 'profile_subscreens.dart';
import 'wallet_screen.dart';

class NodeDashboardScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? nodeLoader;
  final Future<Map<String, dynamic>> Function()? walletLoader;
  final Future<Map<String, dynamic>> Function()? taskLoader;
  final Future<Map<String, dynamic>> Function()? dashboardLoader;
  final Future<Map<String, dynamic>> Function()? evidenceLoader;
  final Future<Map<String, dynamic>> Function()? profileLoader;
  final Future<List<Map<String, dynamic>>> Function()? withdrawalsLoader;
  final Future<Map<String, dynamic>> Function()? transactionsLoader;
  final Future<Map<String, dynamic>> Function({String? search, String? category})?
      productsLoader;
  final Future<CartSummaryModel> Function()? cartLoader;

  const NodeDashboardScreen({
    super.key,
    this.nodeLoader,
    this.walletLoader,
    this.taskLoader,
    this.dashboardLoader,
    this.evidenceLoader,
    this.profileLoader,
    this.withdrawalsLoader,
    this.transactionsLoader,
    this.productsLoader,
    this.cartLoader,
  });

  @override
  State<NodeDashboardScreen> createState() => _NodeDashboardScreenState();
}

class _NodeDashboardScreenState extends State<NodeDashboardScreen>
    with WidgetsBindingObserver, SingleTickerProviderStateMixin {
  static const String _disclosurePrefKey = 'netshare_vpn_disclosure_accepted';

  int _currentTab = 0;

  NodeDeviceModel? _node;
  WalletModel? _wallet;
  UserModel? _user;
  Map<String, dynamic>? _dashboardSummary;
  Map<String, dynamic>? _evidenceSummary;

  bool _isLoading = true;
  bool _isActionBusy = false;
  bool _isStopping = false;
  bool _deviceUnregistered = false;
  bool _authRequired = false;
  bool _loadFailed = false;
  String? _statusMessage;
  String? _actionErrorMessage;

  BatteryOptimizationStatus? _batteryStatus;
  bool _isRunning = false;
  bool _isOnline = false;
  NodeConnectionState _serviceConnectionState =
      ForegroundNodeService.connectionState;
  Timer? _telemetryTimer;
  late final AnimationController _pulseController;

  bool get _isWidgetTest =>
      WidgetsBinding.instance.runtimeType.toString().contains('Test');

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _pulseController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 2200),
    );
    _isRunning = ForegroundNodeService.isRunningNotifier.value;
    _isOnline = ForegroundNodeService.isOnlineNotifier.value;
    _serviceConnectionState = ForegroundNodeService.connectionStateNotifier.value;
    ForegroundNodeService.isRunningNotifier.addListener(_onServiceStateChanged);
    ForegroundNodeService.isOnlineNotifier.addListener(_onServiceStateChanged);
    ForegroundNodeService.connectionStateNotifier.addListener(_onServiceStateChanged);
    _syncPulseAnimation();
    if (!_usesInjectedTestLoaders) {
      EgressProbeService.statusNotifier.addListener(_onLiveEgressChanged);
    }
    loadDashboard();
    _checkBatteryStatus();
    if (!_usesInjectedTestLoaders) {
      _telemetryTimer = Timer.periodic(const Duration(seconds: 30), (_) {
        if (mounted && _isRunning) {
          loadDashboard(silent: true);
        }
      });
    }
  }

  bool get _usesInjectedTestLoaders =>
      widget.nodeLoader != null ||
      widget.walletLoader != null ||
      widget.taskLoader != null ||
      widget.dashboardLoader != null ||
      widget.evidenceLoader != null;

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    ForegroundNodeService.isRunningNotifier.removeListener(_onServiceStateChanged);
    ForegroundNodeService.isOnlineNotifier.removeListener(_onServiceStateChanged);
    ForegroundNodeService.connectionStateNotifier.removeListener(_onServiceStateChanged);
    EgressProbeService.statusNotifier.removeListener(_onLiveEgressChanged);
    _pulseController.dispose();
    _telemetryTimer?.cancel();
    super.dispose();
  }

  void _syncPulseAnimation() {
    if (_isWidgetTest) return;
    final phase = _effectiveConnectionPhase();
    final shouldPulse = phase == NodeConnectionPhase.connected ||
        phase == NodeConnectionPhase.connecting ||
        phase == NodeConnectionPhase.reconnecting;
    if (shouldPulse) {
      if (!_pulseController.isAnimating) {
        _pulseController.repeat(reverse: true);
      }
    } else if (_pulseController.isAnimating) {
      _pulseController.stop();
      _pulseController.value = 0;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && mounted) {
      _checkBatteryStatus();
      if (!_usesInjectedTestLoaders) {
        loadDashboard(silent: true);
      }
    }
  }

  void _onServiceStateChanged() {
    if (!mounted) return;
    setState(() {
      _isRunning = ForegroundNodeService.isRunningNotifier.value;
      _isOnline = ForegroundNodeService.isOnlineNotifier.value;
      _serviceConnectionState = ForegroundNodeService.connectionStateNotifier.value;
    });
    _syncPulseAnimation();
  }

  void _onLiveEgressChanged() {
    if (!mounted) return;
    setState(() {});
    if (!_usesInjectedTestLoaders) {
      loadDashboard(silent: true);
    }
  }

  Future<void> _checkBatteryStatus() async {
    try {
      final status = await NetShareVpnBridge.getBatteryOptimizationStatus();
      if (!mounted) return;
      setState(() => _batteryStatus = status);
    } catch (_) {}
  }

  bool _isNotFoundError(Object error) {
    if (error is ApiException && error.statusCode == 404) return true;
    final lower = error.toString().toLowerCase();
    return lower.contains('404') || lower.contains('node not found');
  }

  Future<void> loadDashboard({bool silent = false}) async {
    if (!silent) {
      setState(() {
        _isLoading = true;
        _statusMessage = null;
      });
    }

    NodeDeviceModel? loadedNode;
    bool unregistered = false;
    bool authFailed = false;
    bool nodeErrored = false;
    String? errorMsg;

    // 1. Load node registration & current telemetry.
    try {
      final res = await (widget.nodeLoader ?? NodeService.getMyNode)();
      final rawNode = res['node'] ?? res['data'] ?? res;
      if (rawNode is Map && (rawNode['_id'] != null || rawNode['deviceId'] != null)) {
        loadedNode = NodeDeviceModel.fromJson(Map<String, dynamic>.from(rawNode));
      } else {
        unregistered = true;
      }
    } catch (e) {
      if (_isNotFoundError(e)) {
        unregistered = true;
      } else if (isAuthError(e)) {
        authFailed = true;
        errorMsg = userFriendlyError(e);
      } else {
        nodeErrored = true;
        errorMsg = userFriendlyError(e, fallback: 'Service temporarily unavailable.');
      }
    }

    // 2. Load wallet, dashboard metrics, evidence, and user avatar in parallel safely.
    WalletModel? loadedWallet = _wallet;
    Map<String, dynamic>? loadedDashboard = _dashboardSummary;
    Map<String, dynamic>? loadedEvidence = _evidenceSummary;
    UserModel? loadedUser = _user;

    if (!authFailed && !nodeErrored) {
      final futures = <Future<void>>[
        Future(() async {
          try {
            final res = await (widget.walletLoader ?? WalletService.getWallet)();
            final raw = res['wallet'];
            if (raw is Map) {
              loadedWallet = WalletModel.fromJson(Map<String, dynamic>.from(raw));
            }
          } catch (_) {}
        }),
        if (widget.dashboardLoader != null || !_usesInjectedTestLoaders)
          Future(() async {
            try {
              loadedDashboard = await (widget.dashboardLoader ?? NodeService.getNodeDashboard)();
            } catch (_) {}
          }),
        if (widget.evidenceLoader != null || !_usesInjectedTestLoaders)
          Future(() async {
            try {
              loadedEvidence = await (widget.evidenceLoader ?? NodeService.getNodeEvidence)();
            } catch (_) {}
          }),
        if (widget.profileLoader != null || !_usesInjectedTestLoaders)
          Future(() async {
            try {
              final res = await (widget.profileLoader ?? UserService.getProfile)();
              final raw = res['user'] ?? res['data'] ?? res;
              if (raw is Map) {
                loadedUser = UserModel.fromJson(Map<String, dynamic>.from(raw));
              }
            } catch (_) {}
          }),
      ];
      await Future.wait(futures);
    }

    if (!mounted) return;

    setState(() {
      if (!nodeErrored && !authFailed) {
        _node = loadedNode;
      }
      _wallet = loadedWallet;
      _dashboardSummary = loadedDashboard;
      _evidenceSummary = loadedEvidence;
      _user = loadedUser;
      _deviceUnregistered = unregistered;
      _authRequired = authFailed;
      _loadFailed = nodeErrored;
      _statusMessage = errorMsg;
      _isLoading = false;
    });

    if (!_usesInjectedTestLoaders) {
      BackendConnectivityService.instance.check(retry: false);
    }
  }

  Future<bool> _ensureDisclosureAccepted() async {
    final prefs = await SharedPreferences.getInstance();
    if (prefs.getBool(_disclosurePrefKey) == true) return true;
    if (!mounted) return false;

    final p = NetSharePalette.of(context);
    final accepted = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: p.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: p.border),
        ),
        title: Text(
          'Network participation',
          style: TextStyle(color: p.textPrimary, fontSize: 18, fontWeight: FontWeight.w700),
        ),
        content: Text(
          'Starting participation opens an Android foreground service and local routing tunnel so your device can process authorized verification tasks within your set limits.',
          style: TextStyle(color: p.textSecondary, fontSize: 13.5, height: 1.45),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text('Cancel', style: TextStyle(color: p.textMuted)),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: p.buttonPrimaryBg,
              foregroundColor: p.buttonPrimaryFg,
            ),
            child: const Text('Continue', style: TextStyle(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );

    if (accepted == true) {
      await prefs.setBool(_disclosurePrefKey, true);
      return true;
    }
    return false;
  }

  Future<void> _startStopNode() async {
    if (_isActionBusy) return;

    if (_isRunning) {
      setState(() {
        _isActionBusy = true;
        _isStopping = true;
        _actionErrorMessage = null;
      });
      _syncPulseAnimation();
      try {
        await ForegroundNodeService.stop();
        await loadDashboard(silent: true);
      } catch (e) {
        final msg = userFriendlyError(e, fallback: 'Unable to stop participation cleanly.');
        if (mounted) {
          setState(() => _actionErrorMessage = msg);
        }
      } finally {
        if (mounted) {
          setState(() {
            _isActionBusy = false;
            _isStopping = false;
          });
          _syncPulseAnimation();
        }
      }
      return;
    }

    if (_node == null) return;

    final disclosureOk = await _ensureDisclosureAccepted();
    if (!disclosureOk || !mounted) return;

    setState(() {
      _isActionBusy = true;
      _isStopping = false;
      _actionErrorMessage = null;
    });
    _syncPulseAnimation();
    try {
      await ForegroundNodeService.start(
        customServerUrl: BackendConfig.socketOrigin,
      );
      await loadDashboard(silent: true);
    } catch (e) {
      final msg = userFriendlyError(e, fallback: 'Unable to start participation.');
      if (mounted) {
        setState(() => _actionErrorMessage = msg);
      }
    } finally {
      if (mounted) {
        setState(() => _isActionBusy = false);
        _syncPulseAnimation();
      }
    }
  }

  NodeConnectionPhase _effectiveConnectionPhase() {
    if (_serviceConnectionState.phase == NodeConnectionPhase.disconnecting || _isStopping) {
      return NodeConnectionPhase.disconnecting;
    }
    if (_serviceConnectionState.phase == NodeConnectionPhase.connecting ||
        (_isActionBusy && !_isRunning)) {
      return NodeConnectionPhase.connecting;
    }
    if (_authRequired || _loadFailed || _actionErrorMessage != null ||
        _serviceConnectionState.phase == NodeConnectionPhase.error) {
      return NodeConnectionPhase.error;
    }
    if (_isRunning && (_isOnline || _serviceConnectionState.isConnected)) {
      return NodeConnectionPhase.connected;
    }
    if (_isRunning || _serviceConnectionState.phase == NodeConnectionPhase.reconnecting) {
      return NodeConnectionPhase.reconnecting;
    }
    return NodeConnectionPhase.disconnected;
  }

  Future<void> _handleSignOut() async {
    try {
      if (ForegroundNodeService.isRunning) {
        await ForegroundNodeService.stop();
      }
    } catch (_) {}
    await AuthService.logout();
    if (!mounted) return;
    Navigator.pushAndRemoveUntil(
      context,
      MaterialPageRoute(builder: (_) => const LoginScreen()),
      (_) => false,
    );
  }

  String _userInitial() {
    final name = _user?.name.trim() ?? '';
    if (name.isNotEmpty) return name[0].toUpperCase();
    final email = _user?.email.trim() ?? '';
    if (email.isNotEmpty) return email[0].toUpperCase();
    return 'H';
  }

  String _formatConnectionTime() {
    if (!_hasVerifiedMetrics) return '—';
    final session = _dashboardSummary?['currentSession'];
    if (_isRunning && session is Map && session['startTime'] != null) {
      final started = DateTime.tryParse(session['startTime'].toString());
      if (started != null) {
        final diff = DateTime.now().difference(started.toLocal());
        if (!diff.isNegative) {
          final hours = diff.inHours;
          final mins = diff.inMinutes.remainder(60);
          return hours > 0 ? '${hours}h ${mins}m' : '${mins}m';
        }
      }
    }
    return _isRunning ? 'Active' : '0m';
  }

  bool get _hasVerifiedMetrics =>
      !_loadFailed && !_authRequired && !_deviceUnregistered && _node != null;

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);

    return Scaffold(
      backgroundColor: p.canvas,
      body: IndexedStack(
        index: _currentTab,
        children: [
          _buildHomeTab(p),
          AssignedTaskScreen(
            embedded: true,
            taskLoader: widget.taskLoader,
            evidenceLoader: widget.evidenceLoader,
          ),
          MarketplaceScreen(
            embedded: true,
            productsLoader: widget.productsLoader,
            walletLoader: widget.walletLoader,
            cartLoader: widget.cartLoader,
          ),
          WalletScreen(
            embedded: true,
            walletLoader: widget.walletLoader,
            withdrawalsLoader: widget.withdrawalsLoader,
            transactionsLoader: widget.transactionsLoader,
            onOpenMarketplace: () => setState(() => _currentTab = 2),
          ),
          ProfileScreen(
            embedded: true,
            profileLoader: widget.profileLoader,
            nodeLoader: widget.nodeLoader,
            onSignedOut: _handleSignOut,
          ),
        ],
      ),
      bottomNavigationBar: ValueListenableBuilder<CartSummaryModel>(
        valueListenable: MarketplaceSync.cart,
        builder: (context, cart, _) {
          return NodeBottomNav(
            currentIndex: _currentTab,
            cartBadgeCount: cart.itemCount,
            onTap: (idx) {
              ScaffoldMessenger.maybeOf(context)?.clearSnackBars();
              setState(() => _currentTab = idx);
              if (idx == 0 && !_usesInjectedTestLoaders) {
                loadDashboard(silent: true);
              }
            },
          );
        },
      ),
    );
  }

  Widget _buildHomeTab(NetSharePalette p) {
    return SafeArea(
      child: RefreshIndicator(
        color: p.cyan,
        backgroundColor: p.surface,
        onRefresh: () => loadDashboard(),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 14, 20, 24),
          children: [
            _buildHomeHeader(p),
            const SizedBox(height: 28),
            _buildPowerControlHero(p),
            const SizedBox(height: 28),
            _buildParticipationStatusCard(p),
            if (_shouldShowBatteryBanner()) ...[
              const SizedBox(height: 12),
              _buildBatteryNotice(p),
            ],
            if (_node?.externalVpnDetected == true ||
                (!_usesInjectedTestLoaders && EgressProbeService.current.externalVpnActive)) ...[
              const SizedBox(height: 10),
              _buildExternalVpnNotice(p),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildHomeHeader(NetSharePalette p) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        const BrandLogo(size: 26),
        Row(
          children: [
            if (!_usesInjectedTestLoaders) const NotificationButton(),
            const SizedBox(width: 4),
            Tooltip(
              message: 'Profile & Settings',
              child: InkWell(
                onTap: () => setState(() => _currentTab = 4),
                borderRadius: BorderRadius.circular(999),
                child: Container(
                  width: 34,
                  height: 34,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: p.surfaceElevated,
                    border: Border.all(color: p.border, width: 1),
                  ),
                  child: Text(
                    _userInitial(),
                    style: TextStyle(
                      color: p.textSecondary,
                      fontSize: 13.5,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }

  void _handlePowerButtonTap() {
    if (_isActionBusy) return;
    if (_authRequired) {
      Navigator.pushAndRemoveUntil(
        context,
        MaterialPageRoute(builder: (_) => const LoginScreen()),
        (_) => false,
      );
      return;
    }
    if (_deviceUnregistered || _node == null) {
      if (_loadFailed) {
        loadDashboard();
      } else {
        Navigator.push(
          context,
          MaterialPageRoute(builder: (_) => const NodeRegistrationScreen()),
        ).then((_) => loadDashboard());
      }
      return;
    }
    if (_actionErrorMessage != null && !_isRunning) {
      setState(() => _actionErrorMessage = null);
    }
    _startStopNode();
  }

  Widget _buildPowerControlHero(NetSharePalette p) {
    final phase = _effectiveConnectionPhase();
    final String statusTitle;
    final String statusSubtitle;
    final Color ringColor;
    final Color iconColor;
    final Color coreFill;
    bool interactive = !_isActionBusy;

    if (_isLoading && _node == null && !_loadFailed && !_deviceUnregistered && !_authRequired) {
      statusTitle = 'Connecting';
      statusSubtitle = 'Establishing connection';
      ringColor = p.cyan.withValues(alpha: 0.7);
      iconColor = p.cyan;
      coreFill = p.surface;
      interactive = false;
    } else if (_authRequired) {
      statusTitle = 'Error';
      statusSubtitle = _statusMessage ?? 'Authentication required. Sign in again.';
      ringColor = p.rose;
      iconColor = p.rose;
      coreFill = p.surface;
    } else if (_loadFailed) {
      final isOffline =
          BackendConnectivityService.instance.status.value.state ==
              BackendConnectionState.unreachable;
      statusTitle = 'Error';
      statusSubtitle = _statusMessage ??
          (isOffline
              ? 'Network unreachable. Check your connection and retry.'
              : 'Unable to reach NetShare backend. Retry connection.');
      ringColor = p.rose;
      iconColor = p.rose;
      coreFill = p.surface;
    } else if (_deviceUnregistered || _node == null) {
      statusTitle = 'Registration required';
      statusSubtitle = 'Register this device to start sharing';
      ringColor = p.amber;
      iconColor = p.amber;
      coreFill = p.surface;
    } else {
      switch (phase) {
        case NodeConnectionPhase.connected:
          statusTitle = 'Connected';
          statusSubtitle = 'Participation Active';
          ringColor = p.cyan;
          iconColor = p.cyan;
          coreFill = p.cyan.withValues(alpha: 0.10);
          break;
        case NodeConnectionPhase.connecting:
          statusTitle = 'Connecting';
          statusSubtitle = 'Establishing connection';
          ringColor = p.cyan.withValues(alpha: 0.85);
          iconColor = p.cyan;
          coreFill = p.surfaceElevated;
          interactive = false;
          break;
        case NodeConnectionPhase.reconnecting:
          statusTitle = 'Reconnecting';
          statusSubtitle = 'Restoring connection';
          ringColor = p.amber;
          iconColor = p.amber;
          coreFill = p.surfaceElevated;
          break;
        case NodeConnectionPhase.disconnecting:
          statusTitle = 'Disconnecting';
          statusSubtitle = 'Stopping participation';
          ringColor = p.textSecondary;
          iconColor = p.textSecondary;
          coreFill = p.surfaceElevated;
          interactive = false;
          break;
        case NodeConnectionPhase.error:
          statusTitle = 'Error';
          statusSubtitle = _actionErrorMessage ??
              _serviceConnectionState.errorMessage ??
              'Unable to establish participation connection.';
          ringColor = p.rose;
          iconColor = p.rose;
          coreFill = p.surface;
          break;
        case NodeConnectionPhase.disconnected:
          statusTitle = 'Disconnected';
          statusSubtitle = 'Tap to Connect';
          ringColor = p.cyan.withValues(alpha: 0.55);
          iconColor = p.cyan;
          coreFill = p.surface;
          break;
      }
    }

    final isConnected = phase == NodeConnectionPhase.connected && _hasVerifiedMetrics;
    final isTransitioning = phase == NodeConnectionPhase.connecting ||
        phase == NodeConnectionPhase.reconnecting ||
        phase == NodeConnectionPhase.disconnecting ||
        (_isLoading && _node == null && !_loadFailed && !_deviceUnregistered && !_authRequired);

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          AnimatedBuilder(
            animation: _pulseController,
            builder: (context, child) {
              final pulse = _pulseController.value;
              final outerGlowOpacity = isConnected ? (0.20 + (0.14 * pulse)) : 0.0;
              final haloAlpha = isConnected
                  ? (0.28 + (0.18 * pulse))
                  : (isTransitioning ? (0.18 + (0.16 * pulse)) : 0.0);

              return Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: ringColor.withValues(alpha: haloAlpha),
                    width: 1.5,
                  ),
                ),
                child: Material(
                  color: Colors.transparent,
                  shape: const CircleBorder(),
                  child: InkWell(
                    onTap: interactive ? _handlePowerButtonTap : null,
                    customBorder: const CircleBorder(),
                    splashColor: p.cyan.withValues(alpha: 0.18),
                    highlightColor: p.cyan.withValues(alpha: 0.08),
                    child: Semantics(
                      button: true,
                      enabled: interactive,
                      label: '$statusTitle. $statusSubtitle',
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 260),
                        width: 148,
                        height: 148,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: coreFill,
                          border: Border.all(
                            color: ringColor,
                            width: isConnected ? 3.0 : 2.2,
                          ),
                          boxShadow: isConnected
                              ? [
                                  BoxShadow(
                                    color: p.cyan.withValues(alpha: outerGlowOpacity),
                                    blurRadius: 30,
                                    spreadRadius: 2,
                                  ),
                                ]
                              : null,
                        ),
                        child: Stack(
                          alignment: Alignment.center,
                          children: [
                            if (isTransitioning)
                              SizedBox(
                                width: 132,
                                height: 132,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  value: _isWidgetTest ? 0.65 : null,
                                  valueColor: AlwaysStoppedAnimation<Color>(
                                    ringColor.withValues(alpha: 0.55),
                                  ),
                                ),
                              ),
                            Icon(
                              Icons.power_settings_new_rounded,
                              color: iconColor,
                              size: 56,
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
          const SizedBox(height: 18),
          Text(
            statusTitle,
            textAlign: TextAlign.center,
            style: TextStyle(
              color: p.textPrimary,
              fontSize: 22,
              fontWeight: FontWeight.w700,
              letterSpacing: -0.3,
            ),
          ),
          const SizedBox(height: 5),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Text(
              statusSubtitle,
              textAlign: TextAlign.center,
              style: TextStyle(
                color: statusTitle == 'Error' ? p.rose : p.textSecondary,
                fontSize: 13.5,
                height: 1.35,
              ),
            ),
          ),
          if (_authRequired || _loadFailed || _deviceUnregistered || _node == null || phase == NodeConnectionPhase.error) ...[
            const SizedBox(height: 16),
            SizedBox(
              width: 210,
              child: _buildRecoveryActionButton(p),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildRecoveryActionButton(NetSharePalette p) {
    if (_authRequired) {
      return CustomButton(
        text: 'Sign In',
        onPressed: () {
          Navigator.pushAndRemoveUntil(
            context,
            MaterialPageRoute(builder: (_) => const LoginScreen()),
            (_) => false,
          );
        },
      );
    }

    if (_loadFailed) {
      return CustomButton(
        text: 'Retry Connection',
        outlined: true,
        isLoading: _isLoading,
        onPressed: () => loadDashboard(),
      );
    }

    if (_deviceUnregistered || _node == null) {
      return CustomButton(
        text: 'Register Node Device',
        isLoading: _isLoading,
        onPressed: _isLoading
            ? null
            : () async {
                await Navigator.push(
                  context,
                  MaterialPageRoute(builder: (_) => const NodeRegistrationScreen()),
                );
                loadDashboard();
              },
      );
    }

    return CustomButton(
      text: 'Retry',
      outlined: true,
      isLoading: _isActionBusy,
      onPressed: () {
        setState(() => _actionErrorMessage = null);
        _startStopNode();
      },
    );
  }

  Widget _buildParticipationStatusCard(NetSharePalette p) {
    final verified = _hasVerifiedMetrics;
    final todayCredits = !verified
        ? '—'
        : _dashboardSummary != null
            ? '${formatCredits(_dashboardSummary!['creditsEarned'] as num?)} cr'
            : '${formatCredits(_wallet?.earnedCredits)} cr';
    final completedTasks = !verified
        ? '—'
        : _evidenceSummary != null
            ? '${_evidenceSummary!['completedTasks'] ?? 0}'
            : '${_node!.currentActiveTasks}';
    final connectionTime = _formatConnectionTime();

    return NetShareSurfaceBox(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      radius: 14,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _buildRegionStatusLine(p),
          const SizedBox(height: 12),
          Divider(height: 1, thickness: 1, color: p.borderSubtle),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: _buildCompactCardStat(
                  p,
                  label: "Today's earnings",
                  value: todayCredits,
                  valueColor: verified ? p.emerald : p.textPrimary,
                ),
              ),
              Expanded(
                child: _buildCompactCardStat(
                  p,
                  label: 'Tasks completed',
                  value: completedTasks,
                  valueColor: p.textPrimary,
                ),
              ),
              Expanded(
                child: _buildCompactCardStat(
                  p,
                  label: 'Session',
                  value: connectionTime,
                  valueColor: p.textPrimary,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildCompactCardStat(
    NetSharePalette p, {
    required String label,
    required String value,
    required Color valueColor,
  }) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            color: p.textMuted,
            fontSize: 11.5,
            fontWeight: FontWeight.w500,
          ),
        ),
        const SizedBox(height: 3),
        Text(
          value,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            color: valueColor,
            fontSize: 15,
            fontWeight: FontWeight.w700,
          ),
        ),
      ],
    );
  }

  String _formatConnectionKind(String rawType, bool vpnActive) {
    if (vpnActive || rawType.toLowerCase() == 'vpn') {
      return 'VPN (External VPN connected)';
    }
    switch (rawType.toLowerCase()) {
      case 'wifi':
        return 'Direct connection (Wi-Fi)';
      case 'cellular':
        return 'Direct connection (Mobile Data)';
      case 'ethernet':
        return 'Direct connection (Ethernet)';
      case 'none':
        return 'Offline';
      default:
        return 'Direct connection';
    }
  }

  String _formatLastVerified(DateTime? dt) {
    if (dt == null) return '';
    final diff = DateTime.now().difference(dt);
    if (diff.inSeconds < 60) return '${diff.inSeconds < 0 ? 0 : diff.inSeconds}s ago';
    if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
    return '${diff.inHours}h ago';
  }

  Widget _buildRegionStatusLine(NetSharePalette p) {
    final String text;
    final Color color;
    final live = _usesInjectedTestLoaders ? null : EgressProbeService.current;

    final bool liveVerified = live?.verified == true;
    final bool liveVerifying = live?.verificationStatus == 'verifying';
    final bool nodeVerified = _node?.egressVerified == true;
    final bool isVerified = live != null
        ? (liveVerified || (nodeVerified && !liveVerifying && live.verificationStatus != 'failed'))
        : nodeVerified;
    final String countryName = (liveVerified && live!.countryName.isNotEmpty)
        ? live.countryName
        : (_node?.countryName ?? '');
    final String countryCode = (liveVerified && live!.countryCode.isNotEmpty)
        ? live.countryCode
        : (_node?.countryCode ?? '');
    final String flag = countryFlagFromCode(countryCode);

    if (_loadFailed || _authRequired) {
      text = 'Region: Unavailable';
      color = p.textMuted;
    } else if (_node == null) {
      text = 'Region: Waiting for verification';
      color = p.textMuted;
    } else if (liveVerifying) {
      text = 'Region: Waiting for verification';
      color = p.amber;
    } else if (isVerified && countryName.isNotEmpty && countryName != 'Unknown') {
      text = 'Region: $countryName · Verified';
      color = p.textSecondary;
    } else if (_node!.verificationStatus == 'failed' ||
        (live?.verificationStatus == 'failed')) {
      text = 'Region: Region Unverified';
      color = p.rose;
    } else {
      text = 'Region: Waiting for verification';
      color = p.textMuted;
    }

    final bool vpnActive = live?.externalVpnActive == true || _node?.externalVpnDetected == true;
    final String rawConnType = (live != null && live.networkType != 'unknown')
        ? live.networkType
        : (_node?.lastNetworkType ?? 'unknown');
    final bool isReconnecting = ForegroundNodeService.isRunning &&
        !ForegroundNodeService.isOnlineNotifier.value;
    final String connLabel = isReconnecting
        ? 'Reconnecting (${_formatConnectionKind(rawConnType, vpnActive)})'
        : _formatConnectionKind(rawConnType, vpnActive);
    final DateTime? verifiedAt = liveVerified ? live?.lastCheckedAt : _node?.egressDetectedAt;
    final String timeAgo = _formatLastVerified(verifiedAt);

    return InkWell(
      onTap: _usesInjectedTestLoaders
          ? null
          : () => Navigator.push(
              context,
              MaterialPageRoute(builder: (_) => const ConnectionStatusScreen()),
            ),
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                if (flag.isNotEmpty && isVerified) ...[
                  Text(flag, style: const TextStyle(fontSize: 15)),
                  const SizedBox(width: 6),
                ],
                Expanded(
                  child: Text(
                    text,
                    style: TextStyle(
                      color: color,
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                if (!_usesInjectedTestLoaders)
                  Icon(Icons.chevron_right_rounded, color: p.textMuted, size: 17),
              ],
            ),
            if (_node != null && !_loadFailed && !_authRequired) ...[
              const SizedBox(height: 3),
              Text(
                'Connection: $connLabel${isVerified && timeAgo.isNotEmpty ? ' · Checked $timeAgo' : ''}',
                style: TextStyle(
                  color: p.textMuted,
                  fontSize: 11.5,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  bool _shouldShowBatteryBanner() {
    final s = _batteryStatus;
    if (s == null || _usesInjectedTestLoaders) return false;
    return s.verified && !s.dozeExempt;
  }

  Widget _buildBatteryNotice(NetSharePalette p) {
    return InkWell(
      onTap: () async {
        await Navigator.push(
          context,
          MaterialPageRoute(builder: (_) => const BatteryOptimizationScreen()),
        );
        _checkBatteryStatus();
      },
      borderRadius: BorderRadius.circular(10),
      child: NetShareSurfaceBox(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
        radius: 10,
        borderColor: p.amber.withValues(alpha: 0.35),
        child: Row(
          children: [
            Icon(Icons.battery_alert_rounded, color: p.amber, size: 18),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                'Allow unrestricted battery access for reliable background uptime.',
                style: TextStyle(color: p.textSecondary, fontSize: 12.5),
              ),
            ),
            Icon(Icons.chevron_right_rounded, color: p.textMuted, size: 18),
          ],
        ),
      ),
    );
  }

  Widget _buildExternalVpnNotice(NetSharePalette p) {
    final live = _usesInjectedTestLoaders ? null : EgressProbeService.current;
    final splitTunnel = live?.splitTunnelDetected == true || _node?.splitTunnelDetected == true;
    final isVerified = live?.verified == true || _node?.egressVerified == true;
    final countryName = live?.verified == true
        ? live!.countryName
        : (_node?.countryName ?? 'VPN');
    final msg = splitTunnel
        ? 'External VPN connected, but HTTP egress did not match VPN route (split tunnel). Direct-only & browser inspect tasks remain paused.'
        : isVerified
            ? 'External VPN compatible mode active ($countryName exit verified) — passthrough active without interrupting your VPN. Browser inspect & direct-only tasks paused.'
            : 'External VPN connected — verifying exit region without disconnecting your VPN. Browser inspect & direct-only tasks unavailable.';

    return NetShareSurfaceBox(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
      radius: 10,
      borderColor: (splitTunnel ? p.rose : (isVerified ? p.emerald : p.amber)).withValues(alpha: 0.35),
      child: Row(
        children: [
          Icon(
            Icons.vpn_lock_outlined,
            color: splitTunnel ? p.rose : (isVerified ? p.emerald : p.amber),
            size: 18,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              msg,
              style: TextStyle(color: p.textSecondary, fontSize: 12.5),
            ),
          ),
        ],
      ),
    );
  }
}

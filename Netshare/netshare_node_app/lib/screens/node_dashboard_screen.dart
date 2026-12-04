import 'dart:async';
import 'package:flutter/material.dart';

import '../core/theme/app_theme.dart';
import '../models/node_device_model.dart';
import '../models/wallet_model.dart';
import '../services/auth_service.dart';
import '../services/api_service.dart';
import '../services/node_service.dart';
import '../services/egress_probe_service.dart';
import '../services/foreground_node_service.dart';
import '../services/socket_service.dart';
import '../services/vpn_service.dart';
import '../services/wallet_service.dart';
import '../widgets/notification_button.dart';
import '../widgets/status_badge.dart';
import '../widgets/brand_logo.dart';
import '../widgets/dashboard_card.dart';

import 'assigned_task_screen.dart';
import 'battery_optimization_screen.dart';
import 'login_screen.dart';
import 'node_registration_screen.dart';
import 'profile_screen.dart';
import 'wallet_screen.dart';

enum NodeOperationalState {
  offline,
  connecting,
  standby,
  active,
  stopping,
  error,
}

class NodeDashboardScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? nodeLoader;
  final Future<Map<String, dynamic>> Function()? walletLoader;
  final Future<Map<String, dynamic>> Function()? taskLoader;

  const NodeDashboardScreen({
    super.key,
    this.nodeLoader,
    this.walletLoader,
    this.taskLoader,
  });

  @override
  State<NodeDashboardScreen> createState() => _NodeDashboardScreenState();
}

class _NodeDashboardScreenState extends State<NodeDashboardScreen>
    with WidgetsBindingObserver {
  NodeDeviceModel? node;
  WalletModel? wallet;
  Map<String, dynamic>? assignedTask;
  bool hasVpnPermission = false;
  bool batteryOptimizationIgnored = false;
  bool isLoading = true;
  bool actionLoading = false;
  bool _isStopping = false;
  String? errorMessage;

  DateTime? _sessionStartTime;
  Timer? _sessionTimer;
  String _sessionDuration = '00:00:00';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    ForegroundNodeService.isRunningNotifier.addListener(_onServiceStateChanged);
    ForegroundNodeService.isOnlineNotifier.addListener(_onServiceStateChanged);
    EgressProbeService.statusNotifier.addListener(_onServiceStateChanged);
    loadDashboard();
    if (ForegroundNodeService.isRunning) {
      _sessionStartTime = DateTime.now();
      _startSessionTimer();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_refreshBatteryStatusOnly());
    }
  }

  Future<void> _refreshBatteryStatusOnly() async {
    try {
      final batteryStatus = await NetShareVpnBridge.getBatteryOptimizationStatus();
      if (!mounted) return;
      setState(() {
        batteryOptimizationIgnored = !batteryStatus.isRestrictedOrUnverified;
      });
    } catch (_) {}
  }

  void _onServiceStateChanged() {
    if (!mounted) return;
    if (ForegroundNodeService.isRunning && _sessionStartTime == null) {
      _sessionStartTime = DateTime.now();
      _startSessionTimer();
    } else if (!ForegroundNodeService.isRunning && _sessionStartTime != null) {
      _sessionStartTime = null;
      _sessionTimer?.cancel();
      _sessionDuration = '00:00:00';
    }
    setState(() {});
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    ForegroundNodeService.isRunningNotifier.removeListener(_onServiceStateChanged);
    ForegroundNodeService.isOnlineNotifier.removeListener(_onServiceStateChanged);
    EgressProbeService.statusNotifier.removeListener(_onServiceStateChanged);
    _sessionTimer?.cancel();
    super.dispose();
  }

  void _startSessionTimer() {
    _sessionTimer?.cancel();
    _sessionTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      if (_sessionStartTime == null) return;
      final elapsed = DateTime.now().difference(_sessionStartTime!);
      final hours = elapsed.inHours.toString().padLeft(2, '0');
      final minutes = (elapsed.inMinutes % 60).toString().padLeft(2, '0');
      final seconds = (elapsed.inSeconds % 60).toString().padLeft(2, '0');
      setState(() {
        _sessionDuration = '$hours:$minutes:$seconds';
      });
    });
  }

  Future<void> loadDashboard() async {
    setState(() {
      isLoading = true;
      errorMessage = null;
    });

    try {
      try {
        final nodeData = await (widget.nodeLoader ?? NodeService.getMyNode)();
        node = nodeData['node'] != null
            ? NodeDeviceModel.fromJson(nodeData['node'])
            : null;
      } on ApiException catch (error) {
        if (error.statusCode == 404) {
          node = null;
        } else {
          rethrow;
        }
      } catch (_) {
        node = null;
      }

      try {
        final walletData = await (widget.walletLoader ?? WalletService.getWallet)();
        wallet = walletData['wallet'] != null
            ? WalletModel.fromJson(walletData['wallet'])
            : null;
      } on ApiException catch (error) {
        if (error.statusCode == 404) {
          wallet = null;
        } else {
          rethrow;
        }
      } catch (_) {
        wallet = null;
      }

      try {
        final taskData = await (widget.taskLoader ?? NodeService.getAssignedTask)();
        assignedTask = taskData['assignedTask'] as Map<String, dynamic>?;
      } catch (_) {
        assignedTask = null;
      }

      try {
        hasVpnPermission = await NetShareVpnBridge.checkPermission();
      } catch (_) {
        hasVpnPermission = false;
      }
      try {
        final batteryStatus = await NetShareVpnBridge.getBatteryOptimizationStatus();
        batteryOptimizationIgnored = batteryStatus.verified
            ? !batteryStatus.isRestrictedOrUnverified
            : await NetShareVpnBridge.isBatteryOptimizationIgnored();
      } catch (_) {
        batteryOptimizationIgnored = false;
      }
    } on ApiException catch (e) {
      errorMessage = e.message;
    } catch (e) {
      errorMessage = e.toString().replaceAll('Exception:', '').trim();
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  NodeOperationalState get operationalState {
    if (_isStopping) return NodeOperationalState.stopping;
    if (actionLoading) return NodeOperationalState.connecting;
    if (errorMessage != null && errorMessage!.isNotEmpty) return NodeOperationalState.error;
    if (node == null) return NodeOperationalState.offline;

    // Reflect actual live local background service + signaling state rather than stale DB rows.
    if (ForegroundNodeService.isRunning) {
      return NodeSocketService.isConnected
          ? NodeOperationalState.active
          : NodeOperationalState.connecting;
    }
    return NodeOperationalState.standby;
  }

  String get operationalStateLabel {
    switch (operationalState) {
      case NodeOperationalState.active:
        return 'NODE STATUS: Active';
      case NodeOperationalState.connecting:
        return 'NODE STATUS: Connecting';
      case NodeOperationalState.stopping:
        return 'NODE STATUS: Stopping';
      case NodeOperationalState.standby:
        return 'NODE STATUS: Standby';
      case NodeOperationalState.error:
        return 'NODE STATUS: Error';
      case NodeOperationalState.offline:
        return 'NODE STATUS: Offline';
    }
  }

  Future<void> startStopNode() async {
    if (actionLoading) return;
    if (node == null) {
      showMessage('Please register your node device first.');
      return;
    }

    setState(() {
      actionLoading = true;
      errorMessage = null;
    });

    try {
      final isCurrentlyRunning = ForegroundNodeService.isRunning;

      if (isCurrentlyRunning) {
        setState(() => _isStopping = true);
        await ForegroundNodeService.stop();
        _sessionStartTime = null;
        _sessionTimer?.cancel();
        setState(() => _sessionDuration = '00:00:00');
      } else {
        setState(() => _isStopping = false);
        await ForegroundNodeService.start();
        _sessionStartTime = DateTime.now();
        _startSessionTimer();
      }

      await loadDashboard();
    } on StateError catch (e) {
      errorMessage = e.message;
      showMessage(e.message);
    } catch (e) {
      final msg = e.toString().replaceAll('Exception:', '').trim();
      errorMessage = msg;
      showMessage(msg);
    } finally {
      if (mounted) {
        setState(() {
          actionLoading = false;
          _isStopping = false;
        });
      }
    }
  }

  Future<void> logout() async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: const BorderSide(color: AppColors.border),
        ),
        title: const Text(
          'Sign Out',
          style: TextStyle(color: AppColors.textPrimary, fontSize: 17, fontWeight: FontWeight.w700),
        ),
        content: Text(
          ForegroundNodeService.isRunning
              ? 'Signing out will stop active node participation and disconnect the VPN tunnel. Are you sure?'
              : 'Are you sure you want to sign out of your Node Participant account?',
          style: const TextStyle(color: AppColors.textSecondary, fontSize: 13.5),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel', style: TextStyle(color: AppColors.textSecondary)),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(context, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.rose,
              foregroundColor: Colors.white,
              elevation: 0,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            child: const Text('Sign Out', style: TextStyle(fontWeight: FontWeight.w600)),
          ),
        ],
      ),
    );

    if (confirm != true) return;

    _sessionTimer?.cancel();
    await AuthService.logout();

    if (!mounted) return;

    Navigator.pushAndRemoveUntil(
      context,
      MaterialPageRoute(builder: (_) => const LoginScreen()),
      (_) => false,
    );
  }

  void showMessage(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  void openPage(int index) {
    if (index == 0) return;

    if (index == 1) {
      Navigator.push(
        context,
        MaterialPageRoute(builder: (_) => const AssignedTaskScreen()),
      );
    } else if (index == 2) {
      Navigator.push(
        context,
        MaterialPageRoute(builder: (_) => const WalletScreen()),
      );
    } else if (index == 3) {
      Navigator.push(
        context,
        MaterialPageRoute(builder: (_) => const ProfileScreen()),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final isActive = operationalState == NodeOperationalState.active;
    final isParticipating = ForegroundNodeService.isRunning;
    final egress = EgressProbeService.current;

    return PopScope(
      canPop: !isParticipating,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && isParticipating) {
          unawaited(ForegroundNodeService.moveToBackground());
        }
      },
      child: Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: const BrandLogo(size: 24),
        actions: [
          const NotificationButton(),
          IconButton(
            onPressed: loadDashboard,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
          IconButton(
            onPressed: logout,
            icon: const Icon(Icons.logout_rounded, size: 20),
            tooltip: 'Sign Out',
          ),
        ],
      ),
      body: isLoading
          ? const Center(
              child: CircularProgressIndicator(color: AppColors.cyan),
            )
          : RefreshIndicator(
              color: AppColors.cyan,
              backgroundColor: AppColors.surface,
              onRefresh: loadDashboard,
              child: SingleChildScrollView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    // Section Eyebrow (matching Web `.ps-page-header > div:first-child::before`)
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            'NETSHARE  /  NODE PARTICIPANT',
                            overflow: TextOverflow.ellipsis,
                            maxLines: 1,
                            style: TextStyle(
                              color: AppColors.cyan.withValues(alpha: 0.9),
                              fontSize: 9.5,
                              fontWeight: FontWeight.w700,
                              letterSpacing: 1.4,
                              fontFamily: 'monospace',
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),

                    // Error banner if any
                    if (errorMessage != null && errorMessage!.isNotEmpty) ...[
                      Container(
                        width: double.infinity,
                        margin: const EdgeInsets.only(bottom: 14),
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: AppColors.rose.withValues(alpha: 0.08),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(
                            color: AppColors.rose.withValues(alpha: 0.25),
                          ),
                        ),
                        child: Row(
                          children: [
                            const Icon(
                              Icons.error_outline_rounded,
                              color: AppColors.rose,
                              size: 18,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                errorMessage!,
                                style: const TextStyle(
                                  color: AppColors.rose,
                                  fontWeight: FontWeight.w600,
                                  fontSize: 12.5,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],

                    // --- Hero Participation Control Banner (matching React .node-hero-banner) ---
                    Container(
                      width: double.infinity,
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: isActive
                              ? AppColors.emerald.withValues(alpha: 0.4)
                              : AppColors.border,
                          width: 1,
                        ),
                      ),
                      padding: const EdgeInsets.all(18),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          // Status & Meta Row
                          Row(
                            children: [
                              Flexible(child: StatusBadge(text: operationalStateLabel)),
                              const SizedBox(width: 8),
                              const Spacer(),
                              if (isActive && ForegroundNodeService.isRunning) ...[
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                                  decoration: BoxDecoration(
                                    color: AppColors.surfaceElevated,
                                    borderRadius: BorderRadius.circular(6),
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      const Icon(
                                        Icons.timer_outlined,
                                        size: 11,
                                        color: AppColors.textMuted,
                                      ),
                                      const SizedBox(width: 4),
                                      Text(
                                        _sessionDuration,
                                        style: const TextStyle(
                                          color: AppColors.textPrimary,
                                          fontSize: 11,
                                          fontWeight: FontWeight.w700,
                                          fontFamily: 'monospace',
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ],
                          ),
                          const SizedBox(height: 14),

                          // Node Title & Details
                          Text(
                            node == null
                                ? 'Node Device Unregistered'
                                : 'Participant Node',
                            style: const TextStyle(
                              color: AppColors.textPrimary,
                              fontSize: 19,
                              fontWeight: FontWeight.w700,
                              letterSpacing: -0.3,
                            ),
                          ),
                          const SizedBox(height: 3),
                          if (node != null)
                            Row(
                              children: [
                                Flexible(
                                  child: Text(
                                    node!.deviceName,
                                    overflow: TextOverflow.ellipsis,
                                    maxLines: 1,
                                    style: const TextStyle(
                                      color: AppColors.cyan,
                                      fontSize: 11.5,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                                const Text(
                                  ' • ',
                                  style: TextStyle(
                                    color: AppColors.textMuted,
                                    fontSize: 11.5,
                                  ),
                                ),
                                Flexible(
                                  child: Text(
                                    egress.verified
                                        ? '${egress.countryName} (${egress.countryCode})'
                                        : (node?.countryCode != null && node!.countryCode != 'UNKNOWN' && isParticipating
                                            ? '${node!.countryName ?? node!.region} (${node!.countryCode})'
                                            : 'Exit: Unverified'),
                                    overflow: TextOverflow.ellipsis,
                                    maxLines: 1,
                                    style: TextStyle(
                                      color: egress.verified ? AppColors.emerald : AppColors.textSecondary,
                                      fontSize: 11.5,
                                      fontWeight: FontWeight.w500,
                                    ),
                                  ),
                                ),
                              ],
                            )
                          else
                            const Text(
                              'Spare Android Bandwidth Gateway',
                              style: TextStyle(
                                color: AppColors.cyan,
                                fontSize: 11.5,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          const SizedBox(height: 4),
                          Text(
                            node == null
                                ? 'Register this Android device to start contributing spare bandwidth.'
                                : (isActive
                                    ? 'Node is connected to the execution plane and actively routing verified network traffic.'
                                    : 'Node is idle. Start participation to contribute bandwidth and earn reward credits.'),
                            style: const TextStyle(
                              color: AppColors.textSecondary,
                              fontSize: 12.5,
                              height: 1.45,
                            ),
                          ),
                          const SizedBox(height: 16),

                          // Primary Action Button
                          if (node == null) ...[
                            SizedBox(
                              width: double.infinity,
                              height: 44,
                              child: ElevatedButton.icon(
                                onPressed: () async {
                                  await Navigator.push(
                                    context,
                                    MaterialPageRoute(
                                      builder: (_) => const NodeRegistrationScreen(),
                                    ),
                                  );
                                  loadDashboard();
                                },
                                icon: const Icon(Icons.add_rounded, size: 18),
                                label: const Text(
                                  'Register Node Device',
                                  style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5),
                                ),
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: AppColors.cyan,
                                  foregroundColor: const Color(0xFF070809),
                                  elevation: 0,
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ] else ...[
                            SizedBox(
                              width: double.infinity,
                              height: 46,
                              child: ElevatedButton.icon(
                                onPressed: actionLoading ? null : startStopNode,
                                icon: actionLoading
                                    ? const SizedBox(
                                        width: 17,
                                        height: 17,
                                        child: CircularProgressIndicator(
                                          strokeWidth: 2,
                                          color: Colors.white,
                                        ),
                                      )
                                    : Icon(
                                        isParticipating ? Icons.square_rounded : Icons.play_arrow_rounded,
                                        size: 18,
                                      ),
                                label: Text(
                                  actionLoading
                                      ? (_isStopping ? 'Stopping participation…' : 'Starting participation…')
                                      : (isParticipating ? 'Stop Participation' : 'Start Participation'),
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w700,
                                    fontSize: 14,
                                    letterSpacing: 0.1,
                                  ),
                                ),
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: isParticipating ? AppColors.rose : AppColors.cyan,
                                  foregroundColor: isParticipating ? Colors.white : const Color(0xFF070809),
                                  elevation: 0,
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                            if (!isLoading && !batteryOptimizationIgnored) ...[
                              const SizedBox(height: 10),
                              InkWell(
                                onTap: () async {
                                  await Navigator.push(
                                    context,
                                    MaterialPageRoute(
                                      builder: (_) => const BatteryOptimizationScreen(),
                                    ),
                                  );
                                  await loadDashboard();
                                },
                                borderRadius: BorderRadius.circular(8),
                                child: Container(
                                  width: double.infinity,
                                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                                  decoration: BoxDecoration(
                                    color: AppColors.amber.withValues(alpha: 0.08),
                                    borderRadius: BorderRadius.circular(8),
                                    border: Border.all(color: AppColors.amber.withValues(alpha: 0.3)),
                                  ),
                                  child: const Row(
                                    children: [
                                      Icon(Icons.battery_alert_rounded, color: AppColors.amber, size: 16),
                                      SizedBox(width: 8),
                                      Expanded(
                                        child: Text(
                                          'Background battery restriction active. Tap for OPPO / Android guidance.',
                                          style: TextStyle(color: AppColors.amber, fontSize: 11.5, fontWeight: FontWeight.w500),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ],
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(height: 18),

                    // --- Section Header: Network & Capacities ---
                    const Text(
                      'NETWORK & CONTRIBUTION',
                      style: TextStyle(
                        color: AppColors.textMuted,
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.6,
                      ),
                    ),
                    const SizedBox(height: 10),

                    // 2x2 Stats Card Grid (matching React StatsCard)
                    GridView.count(
                      crossAxisCount: 2,
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      crossAxisSpacing: 10,
                      mainAxisSpacing: 10,
                      childAspectRatio: 1.35,
                      children: [
                        DashboardCard(
                          title: 'Contributed',
                          value: '${node?.usedBandwidthMB ?? 0} MB',
                          icon: Icons.data_usage_rounded,
                          color: AppColors.cyan,
                          subtitle: 'Limit: ${node?.bandwidthLimitMB ?? 2048} MB',
                        ),
                        DashboardCard(
                          title: 'Speed Cap',
                          value: '${node?.speedCapMbps ?? 0} Mbps',
                          icon: Icons.speed_rounded,
                          color: AppColors.violet,
                          subtitle: 'Max tasks: ${node?.maxConcurrentTasks ?? 1}',
                        ),
                        DashboardCard(
                          title: 'Balance',
                          value: '${wallet?.balance ?? 0} credits',
                          icon: Icons.account_balance_wallet_rounded,
                          color: AppColors.emerald,
                          subtitle: 'Lifetime: ${wallet?.earnedCredits ?? 0} credits',
                        ),
                        DashboardCard(
                          title: 'Reliability',
                          value: node?.reliabilityScore == null
                              ? 'Not measured'
                              : '${node!.reliabilityScore}%',
                          icon: Icons.shield_outlined,
                          color: AppColors.amber,
                          subtitle: 'Recorded task score',
                        ),
                      ],
                    ),
                    const SizedBox(height: 18),

                    // --- Section Header: Current Activity ---
                    const Text(
                      'TASK ACTIVITY',
                      style: TextStyle(
                        color: AppColors.textMuted,
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.6,
                      ),
                    ),
                    const SizedBox(height: 10),

                    // Activity Card
                    Container(
                      width: double.infinity,
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(
                                      children: [
                                        Text(
                                          assignedTask != null
                                              ? '${(assignedTask!['taskId'] as Map?)?['serviceType'] ?? 'Network Task'}'
                                              : (isActive ? 'Waiting for Tasks' : 'Standby Mode'),
                                          style: const TextStyle(
                                            color: AppColors.textPrimary,
                                            fontSize: 14,
                                            fontWeight: FontWeight.w700,
                                          ),
                                        ),
                                        const SizedBox(width: 8),
                                        Container(
                                          width: 6,
                                          height: 6,
                                          decoration: BoxDecoration(
                                            shape: BoxShape.circle,
                                            color: assignedTask != null
                                                ? AppColors.emerald
                                                : (isActive ? AppColors.cyan : AppColors.textMuted),
                                          ),
                                        ),
                                      ],
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      assignedTask != null
                                          ? 'Status: ${assignedTask!['status'] ?? 'RUNNING'}'
                                          : (isActive
                                              ? 'Node is active and awaiting allocated tasks from clients.'
                                              : 'Start participation to begin processing distributed tasks.'),
                                      style: const TextStyle(
                                        color: AppColors.textMuted,
                                        fontSize: 12,
                                        height: 1.4,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 14),
                          const Divider(height: 1, color: AppColors.borderSubtle),
                          const SizedBox(height: 10),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.end,
                            children: [
                              Flexible(
                                child: TextButton.icon(
                                  onPressed: () {
                                    Navigator.push(
                                      context,
                                      MaterialPageRoute(builder: (_) => const AssignedTaskScreen()),
                                    );
                                  },
                                  icon: const Icon(Icons.arrow_forward_rounded, size: 14),
                                  label: const Text(
                                    'View Activity & Evidence',
                                    overflow: TextOverflow.ellipsis,
                                    maxLines: 1,
                                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                                  ),
                                  style: TextButton.styleFrom(
                                    foregroundColor: AppColors.cyan,
                                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                    minimumSize: Size.zero,
                                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
      bottomNavigationBar: Container(
        decoration: const BoxDecoration(
          color: AppColors.sidebarBg,
          border: Border(top: BorderSide(color: AppColors.borderSubtle, width: 1)),
        ),
        child: BottomNavigationBar(
          currentIndex: 0,
          selectedItemColor: AppColors.cyan,
          unselectedItemColor: AppColors.textMuted,
          backgroundColor: AppColors.sidebarBg,
          type: BottomNavigationBarType.fixed,
          elevation: 0,
          selectedLabelStyle: const TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w700,
          ),
          unselectedLabelStyle: const TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w500,
          ),
          onTap: openPage,
          items: const [
            BottomNavigationBarItem(
              icon: Icon(Icons.dashboard_outlined),
              activeIcon: Icon(Icons.dashboard_rounded),
              label: 'Home',
            ),
            BottomNavigationBarItem(
              icon: Icon(Icons.task_alt_outlined),
              activeIcon: Icon(Icons.task_alt_rounded),
              label: 'Activity',
            ),
            BottomNavigationBarItem(
              icon: Icon(Icons.account_balance_wallet_outlined),
              activeIcon: Icon(Icons.account_balance_wallet_rounded),
              label: 'Earnings',
            ),
            BottomNavigationBarItem(
              icon: Icon(Icons.person_outline_rounded),
              activeIcon: Icon(Icons.person_rounded),
              label: 'Profile',
            ),
          ],
        ),
      ),
      ),
    );
  }
}

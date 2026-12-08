import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/node_device_model.dart';
import '../models/user_model.dart';
import '../services/backend_connectivity_service.dart';
import '../services/egress_probe_service.dart';
import '../services/foreground_node_service.dart';
import '../services/mobile_document_service.dart';
import '../services/socket_service.dart';
import '../services/user_service.dart';
import '../services/vpn_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/custom_text_field.dart';
import '../widgets/netshare_ui.dart';
import 'battery_optimization_screen.dart';
import 'node_registration_screen.dart';
import 'node_settings_screen.dart';

enum DeviceRegistrationState {
  checking,
  registrationRequired,
  registered,
  unavailable,
  failed,
}

/// Dedicated personal information editor that blocks accidental empty-form
/// overwrites whenever profile loading failed.
class PersonalInfoScreen extends StatefulWidget {
  final UserModel? initialUser;
  final bool loadFailed;
  final String? initialError;
  final Future<Map<String, dynamic>> Function()? profileLoader;
  final ValueChanged<UserModel>? onProfileUpdated;

  const PersonalInfoScreen({
    super.key,
    this.initialUser,
    this.loadFailed = false,
    this.initialError,
    this.profileLoader,
    this.onProfileUpdated,
  });

  @override
  State<PersonalInfoScreen> createState() => _PersonalInfoScreenState();
}

class _PersonalInfoScreenState extends State<PersonalInfoScreen> {
  final _nameController = TextEditingController();
  final _phoneController = TextEditingController();

  UserModel? _user;
  bool _loading = false;
  bool _saving = false;
  bool _loadFailed = false;
  String? _loadError;
  Map<String, dynamic>? _pendingPhotoPayload;
  String? _pendingPhotoLabel;

  @override
  void initState() {
    super.initState();
    _user = widget.initialUser;
    _loadFailed = widget.loadFailed;
    _loadError = widget.initialError;
    if (_user != null) {
      _syncControllers(_user!);
    } else if (!widget.loadFailed) {
      _reloadProfile();
    }
  }

  @override
  void dispose() {
    _nameController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  void _syncControllers(UserModel user) {
    _nameController.text = user.name;
    _phoneController.text = user.phone;
  }

  Future<void> _reloadProfile() async {
    setState(() {
      _loading = true;
      _loadError = null;
    });
    try {
      final res = await (widget.profileLoader ?? UserService.getProfile)();
      final raw = res['user'] ?? res['data'] ?? res;
      if (raw is! Map) {
        throw Exception('Profile details missing from response');
      }
      final loaded = UserModel.fromJson(Map<String, dynamic>.from(raw));
      if (!mounted) return;
      setState(() {
        _user = loaded;
        _loadFailed = false;
        _loading = false;
      });
      _syncControllers(loaded);
      widget.onProfileUpdated?.call(loaded);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadFailed = true;
        _loadError = userFriendlyError(
          e,
          fallback: 'Unable to load personal information right now.',
        );
        _loading = false;
      });
    }
  }

  Future<void> _pickPhoto() async {
    try {
      final picked = await MobileDocumentService.pickProof();
      if (picked == null || !mounted) return;
      setState(() {
        _pendingPhotoPayload = {
          'mimeType': picked['mimeType'],
          'base64': picked['base64'],
        };
        _pendingPhotoLabel = picked['fileName']?.toString() ?? 'Photo ready';
      });
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e))),
      );
    }
  }

  Future<void> _save() async {
    // Guard against saving empty data if profile has never loaded cleanly.
    if (_user == null || _loadFailed) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Load your profile before saving changes.'),
        ),
      );
      return;
    }

    final trimmedName = _nameController.text.trim();
    final trimmedPhone = _phoneController.text.trim();
    if (trimmedName.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Name cannot be empty.')),
      );
      return;
    }

    setState(() => _saving = true);
    try {
      final res = await UserService.updateProfile(
        name: trimmedName,
        phone: trimmedPhone,
        photo: _pendingPhotoPayload,
      );
      final raw = res['user'] ?? res['data'];
      if (raw is Map) {
        final updated = UserModel.fromJson(Map<String, dynamic>.from(raw));
        if (mounted) {
          setState(() {
            _user = updated;
            _pendingPhotoPayload = null;
            _pendingPhotoLabel = null;
          });
          _syncControllers(updated);
          widget.onProfileUpdated?.call(updated);
        }
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Personal information updated.')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(userFriendlyError(e, fallback: 'Unable to save profile changes.'))),
      );
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Personal information',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: _loading
            ? Center(child: CircularProgressIndicator(color: p.cyan))
            : SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
                child: _user == null || _loadFailed
                    ? NetShareSurfaceBox(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Profile unavailable',
                              style: TextStyle(
                                color: p.textPrimary,
                                fontSize: 16,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            const SizedBox(height: 6),
                            Text(
                              _loadError ?? 'Connect to load your personal information.',
                              style: TextStyle(color: p.textSecondary, fontSize: 13.5),
                            ),
                            const SizedBox(height: 16),
                            CustomButton(
                              text: 'Retry',
                              onPressed: _reloadProfile,
                            ),
                          ],
                        ),
                      )
                    : Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          NetShareSurfaceBox(
                            child: Row(
                              children: [
                                ProfileAvatarBadge(
                                  user: _user,
                                  size: 54,
                                ),
                                const SizedBox(width: 14),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        _user!.name,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          color: p.textPrimary,
                                          fontSize: 16,
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                      const SizedBox(height: 3),
                                      Text(
                                        _user!.email.isNotEmpty
                                            ? _user!.email
                                            : _user!.phone,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          color: p.textMuted,
                                          fontSize: 13,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                TextButton(
                                  onPressed: _saving ? null : _pickPhoto,
                                  child: Text(
                                    _pendingPhotoLabel != null ? 'Selected' : 'Photo',
                                    style: TextStyle(
                                      color: p.cyan,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 20),
                          CustomTextField(
                            controller: _nameController,
                            label: 'Full name',
                            hint: 'Enter your name',
                            icon: Icons.person_outline_rounded,
                            enabled: !_saving,
                          ),
                          const SizedBox(height: 14),
                          CustomTextField(
                            controller: _phoneController,
                            label: 'Phone number',
                            hint: '+923001234567',
                            icon: Icons.phone_outlined,
                            keyboardType: TextInputType.phone,
                            enabled: !_saving,
                          ),
                          const SizedBox(height: 14),
                          NetShareSurfaceBox(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                NetShareListRow(
                                  title: 'Email address',
                                  valueText: _user!.email.isNotEmpty ? _user!.email : 'Not set',
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'Account verification',
                                  valueText: _user!.isVerified ? 'Verified' : 'Pending',
                                  valueColor: _user!.isVerified ? p.emerald : p.amber,
                                  showChevron: false,
                                  showDivider: false,
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 20),
                          CustomButton(
                            text: 'Save changes',
                            isLoading: _saving,
                            onPressed: _save,
                          ),
                        ],
                      ),
              ),
      ),
    );
  }
}

/// Reusable user avatar badge decoding real PNG/JPEG base64 profile photos
/// cleanly and falling back to clean initials without external URLs.
class ProfileAvatarBadge extends StatelessWidget {
  final UserModel? user;
  final double size;

  const ProfileAvatarBadge({
    super.key,
    required this.user,
    this.size = 44,
  });

  Uint8List? _decodeAvatarBytes(String raw) {
    if (!raw.startsWith('data:image')) return null;
    final commaIdx = raw.indexOf(',');
    if (commaIdx < 0 || commaIdx >= raw.length - 1) return null;
    try {
      return base64Decode(raw.substring(commaIdx + 1));
    } catch (_) {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final rawImg = user?.profileImage ?? '';
    final bytes = _decodeAvatarBytes(rawImg);
    if (bytes != null && bytes.isNotEmpty) {
      return CircleAvatar(
        radius: size / 2,
        backgroundColor: p.surfaceElevated,
        backgroundImage: MemoryImage(bytes),
      );
    }

    final name = user?.name.trim() ?? '';
    final email = user?.email.trim() ?? '';
    final initial = name.isNotEmpty
        ? name[0].toUpperCase()
        : (email.isNotEmpty ? email[0].toUpperCase() : '');

    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: p.surfaceElevated,
        border: Border.all(color: p.border, width: 1),
      ),
      alignment: Alignment.center,
      child: initial.isNotEmpty
          ? Text(
              initial,
              style: TextStyle(
                color: p.cyan,
                fontSize: size * 0.4,
                fontWeight: FontWeight.w700,
              ),
            )
          : Icon(Icons.person_outline_rounded, size: size * 0.5, color: p.cyan),
    );
  }
}

/// Dedicated registered device status, capacity details, and registration CTA.
class RegisteredDeviceScreen extends StatefulWidget {
  final NodeDeviceModel? initialNode;
  final DeviceRegistrationState initialState;
  final String? initialError;
  final Future<void> Function()? onRefreshRequested;

  const RegisteredDeviceScreen({
    super.key,
    required this.initialNode,
    required this.initialState,
    this.initialError,
    this.onRefreshRequested,
  });

  @override
  State<RegisteredDeviceScreen> createState() => _RegisteredDeviceScreenState();
}

class _RegisteredDeviceScreenState extends State<RegisteredDeviceScreen> {
  NodeDeviceModel? _node;
  late DeviceRegistrationState _state;
  String? _error;

  @override
  void initState() {
    super.initState();
    _node = widget.initialNode;
    _state = widget.initialState;
    _error = widget.initialError;
  }

  String _stateTitle() {
    switch (_state) {
      case DeviceRegistrationState.checking:
        return 'Checking device';
      case DeviceRegistrationState.registrationRequired:
        return 'Registration required';
      case DeviceRegistrationState.registered:
        return 'Registered';
      case DeviceRegistrationState.unavailable:
        return 'Registration unavailable';
      case DeviceRegistrationState.failed:
        return 'Registration failed';
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final node = _node;
    final regionText = node == null
        ? '—'
        : node.egressVerified && (node.countryName ?? '').isNotEmpty
            ? '${node.countryName} (Verified)'
            : (node.region.isNotEmpty && node.region != 'auto-detected'
                ? '${node.region} (Pending verification)'
                : 'Waiting for verification');

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Registered device',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              NetShareSurfaceBox(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    NetShareListRow(
                      title: 'Device status',
                      valueText: _stateTitle(),
                      valueColor: _state == DeviceRegistrationState.registered
                          ? p.emerald
                          : (_state == DeviceRegistrationState.registrationRequired
                              ? p.amber
                              : p.textPrimary),
                      showChevron: false,
                      showDivider: node != null,
                    ),
                    if (node != null) ...[
                      NetShareListRow(
                        title: 'Device name',
                        valueText: node.deviceName.isNotEmpty ? node.deviceName : '—',
                        showChevron: false,
                      ),
                      NetShareListRow(
                        title: 'Verified region',
                        valueText: regionText,
                        showChevron: false,
                      ),
                      NetShareListRow(
                        title: 'Bandwidth limit',
                        valueText: '${node.bandwidthLimitMB} MB',
                        showChevron: false,
                      ),
                      NetShareListRow(
                        title: 'Speed cap',
                        valueText: '${node.speedCapMbps} Mbps',
                        showChevron: false,
                      ),
                      NetShareListRow(
                        title: 'Concurrent task limit',
                        valueText: '${node.maxConcurrentTasks}',
                        showChevron: false,
                        showDivider: false,
                      ),
                    ],
                  ],
                ),
              ),
              if (_error != null && _error!.isNotEmpty) ...[
                const SizedBox(height: 12),
                Text(
                  _error!,
                  style: TextStyle(color: p.rose, fontSize: 13),
                ),
              ],
              const SizedBox(height: 18),
              if (_state == DeviceRegistrationState.registrationRequired || node == null)
                CustomButton(
                  text: _state == DeviceRegistrationState.unavailable
                      ? 'Retry device check'
                      : 'Register node device',
                  onPressed: () async {
                    final navigator = Navigator.of(context);
                    if (_state == DeviceRegistrationState.unavailable) {
                      await widget.onRefreshRequested?.call();
                      if (mounted) navigator.pop();
                      return;
                    }
                    await navigator.push(
                      MaterialPageRoute(builder: (_) => const NodeRegistrationScreen()),
                    );
                    await widget.onRefreshRequested?.call();
                    if (mounted) navigator.pop();
                  },
                )
              else
                CustomButton(
                  text: 'Edit participation limits',
                  outlined: true,
                  onPressed: () async {
                    final navigator = Navigator.of(context);
                    await navigator.push(
                      MaterialPageRoute(builder: (_) => NodeSettingsScreen(node: node)),
                    );
                    await widget.onRefreshRequested?.call();
                    if (mounted) navigator.pop();
                  },
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Clean connection status view hiding internal URLs/ADB commands in release builds
/// while exposing helpful troubleshooting tools in debug/dev mode only.
class ConnectionStatusScreen extends StatefulWidget {
  const ConnectionStatusScreen({super.key});

  @override
  State<ConnectionStatusScreen> createState() => _ConnectionStatusScreenState();
}

class _ConnectionStatusScreenState extends State<ConnectionStatusScreen> {
  BatteryOptimizationStatus? _batteryStatus;
  bool? _vpnConsentGranted;
  Map<String, dynamic> _nativeNetwork = const {};

  @override
  void initState() {
    super.initState();
    _loadLocalChecks();
  }

  Future<void> _loadLocalChecks() async {
    final battery = await NetShareVpnBridge.getBatteryOptimizationStatus();
    final netState = await NetShareVpnBridge.readNativeNetworkState();
    final externalVpn = netState['externalVpnActive'] == true;
    final vpn = externalVpn ? false : await NetShareVpnBridge.checkPermission();
    if (!mounted) return;
    setState(() {
      _batteryStatus = battery;
      _nativeNetwork = netState;
      _vpnConsentGranted = vpn;
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final devDiagnostics = buildDevConnectionDiagnostics();

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Connection status',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: ValueListenableBuilder<BackendConnectionSnapshot>(
          valueListenable: BackendConnectivityService.instance.status,
          builder: (context, snapshot, _) {
            final category = classifyConnection(
              snapshot,
              isSocketConnected: NodeSocketService.isConnected,
              isParticipating: ForegroundNodeService.isRunning,
            );
            final statusColor = category == NodeConnectionCategory.connected
                ? p.emerald
                : (category == NodeConnectionCategory.connecting ||
                        category == NodeConnectionCategory.reconnecting
                    ? p.amber
                    : p.rose);

            return SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  NetShareSurfaceBox(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        NetShareListRow(
                          title: 'Service status',
                          valueText: connectionCategoryLabel(category),
                          valueColor: statusColor,
                          showChevron: false,
                        ),
                        NetShareListRow(
                          title: 'Live session channel',
                          valueText: NodeSocketService.isConnected
                              ? 'Connected'
                              : (ForegroundNodeService.isRunning
                                  ? 'Reconnecting'
                                  : 'Standby'),
                          valueColor: NodeSocketService.isConnected ? p.emerald : p.textSecondary,
                          showChevron: false,
                        ),
                        NetShareListRow(
                          title: 'Internal TUN permission',
                          valueText: (_nativeNetwork['externalVpnActive'] == true ||
                                  EgressProbeService.current.externalVpnActive)
                              ? 'Paused (External VPN active)'
                              : (_vpnConsentGranted == null
                                  ? 'Checking...'
                                  : (_vpnConsentGranted!
                                      ? 'Granted (Optional)'
                                      : 'Not needed unless browser inspect')),
                          showChevron: false,
                        ),
                        NetShareListRow(
                          title: 'Background battery access',
                          valueText: _batteryStatus == null
                              ? 'Checking...'
                              : (_batteryStatus!.verified && _batteryStatus!.dozeExempt
                                  ? 'Unrestricted'
                                  : 'Review recommended'),
                          onTap: () async {
                            await Navigator.push(
                              context,
                              MaterialPageRoute(
                                builder: (_) => const BatteryOptimizationScreen(),
                              ),
                            );
                            _loadLocalChecks();
                          },
                          showDivider: false,
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    connectionCategorySubtitle(category),
                    style: TextStyle(color: p.textSecondary, fontSize: 13),
                  ),
                  const SizedBox(height: 16),
                  CustomButton(
                    text: snapshot.state == BackendConnectionState.checking
                        ? 'Checking...'
                        : 'Retry connection check',
                    isLoading: snapshot.state == BackendConnectionState.checking,
                    onPressed: () {
                      BackendConnectivityService.instance.check();
                    },
                  ),
                  const SizedBox(height: 24),
                  const NetShareSectionLabel('Network & egress details'),
                  ValueListenableBuilder<EgressVerificationStatus>(
                    valueListenable: EgressProbeService.statusNotifier,
                    builder: (context, egress, _) {
                      final decision = NetworkExecutionPolicy.resolve(
                        nativeNetwork: _nativeNetwork,
                        egressExternalVpnActive: egress.externalVpnActive,
                        verificationStatus: egress.verificationStatus,
                        verified: egress.verified,
                      );
                      final String executionModeDisplay;
                      switch (decision.mode) {
                        case NetworkExecutionMode.externalVpnPassthrough:
                          executionModeDisplay = 'External VPN passthrough';
                          break;
                        case NetworkExecutionMode.netshareManagedVpn:
                          executionModeDisplay = 'NetShare managed TUN';
                          break;
                        case NetworkExecutionMode.verifying:
                          executionModeDisplay = 'Verifying network region';
                          break;
                        case NetworkExecutionMode.unavailable:
                          executionModeDisplay = 'Network unavailable';
                          break;
                        case NetworkExecutionMode.direct:
                          executionModeDisplay = 'Direct connection';
                          break;
                      }
                      final vpnOwnershipDisplay = decision.externalVpnActive
                          ? 'External VPN (preserved)'
                          : (decision.ownTunActive ? 'NetShare TUN' : 'None (Direct)');
                      final serviceAvailabilityDisplay = decision.externalVpnActive
                          ? 'HTTP/TLS & Intelligence ready · Browser inspect & direct-only paused'
                          : (decision.mode == NetworkExecutionMode.unavailable
                              ? 'Offline'
                              : (_vpnConsentGranted == true
                                  ? 'All services available'
                                  : 'HTTP/TLS & Intelligence ready (Grant TUN for browser inspect)'));
                      final regionDisplay = egress.verified
                          ? 'Verified region: ${egress.flag.isNotEmpty ? '${egress.flag} ' : ''}${egress.countryName} (${egress.countryCode})'
                          : (egress.verificationStatus == 'verifying'
                              ? 'Verifying network region...'
                              : 'Region unverified');
                      final connDisplay = egress.externalVpnActive
                          ? (egress.splitTunnelDetected
                              ? 'External VPN (Split-tunnel mismatch)'
                              : 'External VPN connected (${egress.networkType})')
                          : 'Direct connection (${egress.networkType})';
                      final lastCheckedText = egress.lastCheckedAt != null
                          ? '${egress.lastCheckedAt!.hour.toString().padLeft(2, '0')}:${egress.lastCheckedAt!.minute.toString().padLeft(2, '0')}:${egress.lastCheckedAt!.second.toString().padLeft(2, '0')}'
                          : '—';

                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          NetShareSurfaceBox(
                            child: Column(
                              children: [
                                NetShareListRow(
                                  title: 'Execution mode',
                                  valueText: executionModeDisplay,
                                  valueColor: decision.externalVpnActive
                                      ? p.emerald
                                      : (decision.mode == NetworkExecutionMode.unavailable
                                          ? p.rose
                                          : p.textPrimary),
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'VPN ownership',
                                  valueText: vpnOwnershipDisplay,
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'Network region',
                                  valueText: regionDisplay,
                                  valueColor: egress.verified
                                      ? p.emerald
                                      : (egress.verificationStatus == 'verifying' ? p.amber : p.textSecondary),
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'Region status',
                                  valueText: egress.verified
                                      ? 'Verified (${egress.egressConnectionClass})'
                                      : (egress.verificationStatus == 'verifying'
                                          ? 'Verifying'
                                          : 'Unverified'),
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'Connection',
                                  valueText: connDisplay,
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'Service availability',
                                  subtitle: serviceAvailabilityDisplay,
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'Observed IP reference',
                                  valueText: egress.maskedIp.isNotEmpty
                                      ? egress.maskedIp
                                      : (egress.deviceObservedIp.isNotEmpty
                                          ? '${egress.deviceObservedIp} (device probe)'
                                          : '—'),
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'Verification method',
                                  valueText: egress.detectionMethod,
                                  showChevron: false,
                                ),
                                NetShareListRow(
                                  title: 'Last verified check',
                                  valueText: lastCheckedText,
                                  showChevron: false,
                                  showDivider: false,
                                ),
                              ],
                            ),
                          ),
                          if (egress.error != null && !egress.verified) ...[
                            const SizedBox(height: 8),
                            Text(
                              egress.error!,
                              style: TextStyle(color: p.textMuted, fontSize: 12),
                            ),
                          ],
                          const SizedBox(height: 12),
                          CustomButton(
                            text: egress.verificationStatus == 'verifying'
                                ? 'Verifying region...'
                                : 'Re-verify exit region',
                            outlined: true,
                            onPressed: () {
                              EgressProbeService.verifyNow(reason: 'manual_user');
                            },
                          ),
                        ],
                      );
                    },
                  ),
                  if (!kReleaseMode && devDiagnostics.isNotEmpty) ...[
                    const SizedBox(height: 24),
                    const NetShareSectionLabel('Developer diagnostics'),
                    NetShareSurfaceBox(
                      child: Column(
                        children: devDiagnostics.entries.toList().asMap().entries.map((entry) {
                          final idx = entry.key;
                          final item = entry.value;
                          return NetShareListRow(
                            title: item.key,
                            subtitle: item.value,
                            showChevron: false,
                            showDivider: idx < devDiagnostics.length - 1,
                          );
                        }).toList(),
                      ),
                    ),
                  ],
                ],
              ),
            );
          },
        ),
      ),
    );
  }
}

/// Theme selector screen supporting Dark Obsidian (default) and Light mode.
class AppearanceScreen extends StatelessWidget {
  const AppearanceScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Appearance',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: ValueListenableBuilder<ThemeMode>(
          valueListenable: ThemeController.mode,
          builder: (context, currentMode, _) {
            return Padding(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
              child: NetShareSurfaceBox(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    NetShareListRow(
                      title: 'Dark (Obsidian)',
                      subtitle: 'High-contrast dark interface',
                      valueText: currentMode != ThemeMode.light ? 'Active' : null,
                      valueColor: p.cyan,
                      showChevron: false,
                      onTap: () => ThemeController.setMode(ThemeMode.dark),
                    ),
                    NetShareListRow(
                      title: 'Light',
                      subtitle: 'Clean daylight surface contrast',
                      valueText: currentMode == ThemeMode.light ? 'Active' : null,
                      valueColor: p.cyan,
                      showChevron: false,
                      showDivider: false,
                      onTap: () => ThemeController.setMode(ThemeMode.light),
                    ),
                  ],
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}

/// Concise participant help and operational reference screen.
class HelpSupportScreen extends StatelessWidget {
  const HelpSupportScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: const Text(
          'Help & support',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
          children: [
            const NetShareSectionLabel('How participation works'),
            NetShareSurfaceBox(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '1. Keep background access unrestricted',
                    style: TextStyle(color: p.textPrimary, fontSize: 14.5, fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'NetShare runs as an Android foreground service so your connection stays stable while your screen is locked.',
                    style: TextStyle(color: p.textSecondary, fontSize: 13, height: 1.45),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    '2. Region verification',
                    style: TextStyle(color: p.textPrimary, fontSize: 14.5, fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Your device verifies its network region automatically when connected without an external third-party VPN.',
                    style: TextStyle(color: p.textSecondary, fontSize: 13, height: 1.45),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    '3. Earnings and payouts',
                    style: TextStyle(color: p.textPrimary, fontSize: 14.5, fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Credits earned from completed tasks are eligible for withdrawal. Payout requests go through manual administrator review before disbursement.',
                    style: TextStyle(color: p.textSecondary, fontSize: 13, height: 1.45),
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

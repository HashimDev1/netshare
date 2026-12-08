import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/node_device_model.dart';
import '../models/user_model.dart';
import '../services/api_service.dart';
import '../services/auth_service.dart';
import '../services/foreground_node_service.dart';
import '../services/node_service.dart';
import '../services/user_service.dart';
import '../services/wallet_cache_service.dart';
import '../widgets/custom_text_field.dart';
import '../widgets/netshare_ui.dart';
import 'battery_optimization_screen.dart';
import 'login_screen.dart';
import 'node_settings_screen.dart';
import 'notifications_screen.dart';
import 'profile_subscreens.dart';

class ProfileScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? profileLoader;
  final Future<Map<String, dynamic>> Function()? nodeLoader;
  final bool embedded;
  final VoidCallback? onSignedOut;

  const ProfileScreen({
    super.key,
    this.profileLoader,
    this.nodeLoader,
    this.embedded = false,
    this.onSignedOut,
  });

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  UserModel? _user;
  NodeDeviceModel? _node;
  bool _isLoading = true;
  bool _profileLoadFailed = false;
  String? _profileError;
  DeviceRegistrationState _deviceState = DeviceRegistrationState.checking;
  String? _deviceError;

  @override
  void initState() {
    super.initState();
    loadData();
  }

  bool _isNotFound(Object e) {
    if (e is ApiException && e.statusCode == 404) return true;
    final msg = e.toString().toLowerCase();
    return msg.contains('404') || msg.contains('node not found');
  }

  Future<void> loadData() async {
    setState(() {
      _isLoading = true;
      _profileError = null;
      _deviceError = null;
      _deviceState = DeviceRegistrationState.checking;
    });

    UserModel? loadedUser;
    bool profFailed = false;
    String? profError;

    try {
      final profileRes = await (widget.profileLoader ?? UserService.getProfile)();
      final raw = profileRes['user'] ?? profileRes['data'] ?? profileRes;
      if (raw is Map) {
        loadedUser = UserModel.fromJson(Map<String, dynamic>.from(raw));
      } else {
        profFailed = true;
        profError = 'Unable to load account details.';
      }
    } catch (e) {
      profFailed = true;
      profError = userFriendlyError(e, fallback: 'Unable to load account details.');
    }

    NodeDeviceModel? loadedNode;
    DeviceRegistrationState nextDeviceState = DeviceRegistrationState.unavailable;
    String? devError;

    try {
      final nodeRes = await (widget.nodeLoader ?? NodeService.getMyNode)();
      final rawNode = nodeRes['node'] ?? nodeRes['data'] ?? nodeRes;
      if (rawNode is Map && (rawNode['_id'] != null || rawNode['deviceId'] != null)) {
        loadedNode = NodeDeviceModel.fromJson(Map<String, dynamic>.from(rawNode));
        nextDeviceState = DeviceRegistrationState.registered;
      } else {
        nextDeviceState = DeviceRegistrationState.registrationRequired;
      }
    } catch (e) {
      if (_isNotFound(e)) {
        nextDeviceState = DeviceRegistrationState.registrationRequired;
      } else {
        nextDeviceState = DeviceRegistrationState.unavailable;
        devError = userFriendlyError(e, fallback: 'Device details currently unavailable.');
      }
    }

    if (!mounted) return;
    setState(() {
      _user = loadedUser;
      _profileLoadFailed = profFailed;
      _profileError = profError;
      _node = loadedNode;
      _deviceState = nextDeviceState;
      _deviceError = devError;
      _isLoading = false;
    });
  }

  String _deviceSummaryText() {
    switch (_deviceState) {
      case DeviceRegistrationState.checking:
        return 'Checking';
      case DeviceRegistrationState.registrationRequired:
        return 'Unregistered';
      case DeviceRegistrationState.registered:
        return _node?.deviceName.isNotEmpty == true ? _node!.deviceName : 'Registered';
      case DeviceRegistrationState.unavailable:
        return 'Unavailable';
      case DeviceRegistrationState.failed:
        return 'Failed';
    }
  }

  Future<void> _showChangePasswordDialog() async {
    final p = NetSharePalette.of(context);
    final oldCtrl = TextEditingController();
    final newCtrl = TextEditingController();
    final confirmCtrl = TextEditingController();
    bool isChanging = false;

    await showDialog(
      context: context,
      barrierDismissible: false,
      builder: (dialogCtx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          backgroundColor: p.surface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
            side: BorderSide(color: p.border),
          ),
          title: Text(
            'Password & security',
            style: TextStyle(color: p.textPrimary, fontSize: 18, fontWeight: FontWeight.w700),
          ),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                CustomTextField(
                  controller: oldCtrl,
                  label: 'Current password',
                  hint: 'Enter current password',
                  icon: Icons.lock_outline,
                  obscureText: true,
                ),
                const SizedBox(height: 12),
                CustomTextField(
                  controller: newCtrl,
                  label: 'New password',
                  hint: 'At least 8 characters',
                  icon: Icons.lock_outline,
                  obscureText: true,
                ),
                const SizedBox(height: 12),
                CustomTextField(
                  controller: confirmCtrl,
                  label: 'Confirm new password',
                  hint: 'Re-enter new password',
                  icon: Icons.lock_outline,
                  obscureText: true,
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: isChanging ? null : () => Navigator.pop(dialogCtx),
              child: Text('Cancel', style: TextStyle(color: p.textMuted)),
            ),
            ElevatedButton(
              onPressed: isChanging
                  ? null
                  : () async {
                      final oldPw = oldCtrl.text.trim();
                      final newPw = newCtrl.text.trim();
                      final confirmPw = confirmCtrl.text.trim();
                      if (oldPw.isEmpty || newPw.isEmpty || confirmPw.isEmpty) {
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text('All fields are required.')),
                        );
                        return;
                      }
                      if (newPw != confirmPw) {
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text('New passwords do not match.')),
                        );
                        return;
                      }
                      if (newPw.length < 8) {
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text('New password must be at least 8 characters.')),
                        );
                        return;
                      }

                      setDialogState(() => isChanging = true);
                      try {
                        await UserService.changePassword(oldPassword: oldPw, newPassword: newPw);
                        if (!dialogCtx.mounted) return;
                        Navigator.pop(dialogCtx);
                        if (!mounted) return;
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text('Password changed successfully.')),
                        );
                      } catch (e) {
                        if (mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text(userFriendlyError(e))),
                          );
                        }
                      } finally {
                        if (ctx.mounted) setDialogState(() => isChanging = false);
                      }
                    },
              style: ElevatedButton.styleFrom(
                backgroundColor: p.buttonPrimaryBg,
                foregroundColor: p.buttonPrimaryFg,
              ),
              child: isChanging
                  ? SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: p.buttonPrimaryFg),
                    )
                  : const Text('Update', style: TextStyle(fontWeight: FontWeight.w700)),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _confirmLogout() async {
    final p = NetSharePalette.of(context);
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: p.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: p.border),
        ),
        title: Text(
          'Sign out',
          style: TextStyle(color: p.textPrimary, fontSize: 18, fontWeight: FontWeight.w700),
        ),
        content: Text(
          'Signing out will stop active participation on this device.',
          style: TextStyle(color: p.textSecondary, fontSize: 13.5, height: 1.4),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text('Cancel', style: TextStyle(color: p.textMuted)),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(
              'Sign out',
              style: TextStyle(color: p.rose, fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ),
    );

    if (confirm != true) return;
    if (widget.onSignedOut != null) {
      widget.onSignedOut!();
      return;
    }

    try {
      if (ForegroundNodeService.isRunning) {
        await ForegroundNodeService.stop();
      }
    } catch (_) {}
    await WalletCacheService.clear();
    await AuthService.logout();
    if (!mounted) return;
    Navigator.pushAndRemoveUntil(
      context,
      MaterialPageRoute(builder: (_) => const LoginScreen()),
      (_) => false,
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final body = SafeArea(
      child: _isLoading
          ? Center(child: CircularProgressIndicator(color: p.cyan))
          : RefreshIndicator(
              color: p.cyan,
              backgroundColor: p.surface,
              onRefresh: loadData,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(20, 14, 20, 32),
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'Profile',
                        style: TextStyle(
                          color: p.textPrimary,
                          fontSize: 24,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.4,
                        ),
                      ),
                      IconButton(
                        onPressed: loadData,
                        icon: Icon(Icons.refresh_rounded, color: p.textSecondary, size: 20),
                        tooltip: 'Refresh',
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  _buildIdentityRow(p),
                  const SizedBox(height: 28),
                  const NetShareSectionLabel('Account'),
                  NetShareListRow(
                    title: 'Personal information',
                    onTap: () => Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) => PersonalInfoScreen(
                          initialUser: _user,
                          loadFailed: _profileLoadFailed,
                          initialError: _profileError,
                          profileLoader: widget.profileLoader,
                          onProfileUpdated: (updated) {
                            if (mounted) setState(() => _user = updated);
                          },
                        ),
                      ),
                    ),
                  ),
                  NetShareListRow(
                    title: 'Password & security',
                    onTap: _showChangePasswordDialog,
                  ),
                  const SizedBox(height: 22),
                  const NetShareSectionLabel('Device & network'),
                  NetShareListRow(
                    title: 'Registered device',
                    valueText: _deviceSummaryText(),
                    valueColor: p.textSecondary,
                    onTap: () => Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) => RegisteredDeviceScreen(
                          initialNode: _node,
                          initialState: _deviceState,
                          initialError: _deviceError,
                          onRefreshRequested: loadData,
                        ),
                      ),
                    ),
                  ),
                  NetShareListRow(
                    title: 'Participation settings',
                    onTap: () {
                      if (_node != null) {
                        Navigator.push(
                          context,
                          MaterialPageRoute(builder: (_) => NodeSettingsScreen(node: _node!)),
                        ).then((_) => loadData());
                      } else {
                        Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => const BatteryOptimizationScreen(),
                          ),
                        );
                      }
                    },
                  ),
                  NetShareListRow(
                    title: 'Connection status',
                    onTap: () => Navigator.push(
                      context,
                      MaterialPageRoute(builder: (_) => const ConnectionStatusScreen()),
                    ),
                  ),
                  const SizedBox(height: 22),
                  const NetShareSectionLabel('Preferences'),
                  ValueListenableBuilder<ThemeMode>(
                    valueListenable: ThemeController.mode,
                    builder: (context, themeMode, _) {
                      return NetShareListRow(
                        title: 'Appearance',
                        valueText: themeMode == ThemeMode.light ? 'Light' : 'Dark',
                        valueColor: p.textSecondary,
                        onTap: () => Navigator.push(
                          context,
                          MaterialPageRoute(builder: (_) => const AppearanceScreen()),
                        ),
                      );
                    },
                  ),
                  NetShareListRow(
                    title: 'Notifications',
                    onTap: () => Navigator.push(
                      context,
                      MaterialPageRoute(builder: (_) => const NotificationsScreen()),
                    ),
                  ),
                  NetShareListRow(
                    title: 'Help & support',
                    onTap: () => Navigator.push(
                      context,
                      MaterialPageRoute(builder: (_) => const HelpSupportScreen()),
                    ),
                  ),
                  NetShareListRow(
                    title: 'Sign out',
                    titleColor: p.rose,
                    showChevron: false,
                    showDivider: false,
                    onTap: _confirmLogout,
                  ),
                ],
              ),
            ),
    );

    if (widget.embedded) return body;
    return Scaffold(
      backgroundColor: p.canvas,
      body: body,
    );
  }

  Widget _buildIdentityRow(NetSharePalette p) {
    final displayName = _profileLoadFailed
        ? 'Profile unavailable'
        : (_user?.name.isNotEmpty == true ? _user!.name : 'Node participant');
    final displaySub = _profileLoadFailed
        ? (_profileError ?? 'Unable to load account details')
        : (_user?.email.isNotEmpty == true ? _user!.email : 'Account details');

    return Row(
      children: [
        ProfileAvatarBadge(user: _user, size: 54),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                displayName,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: p.textPrimary,
                  fontSize: 18,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 2),
              Text(
                displaySub,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.textMuted, fontSize: 13),
              ),
            ],
          ),
        ),
        if (_profileLoadFailed)
          TextButton(
            onPressed: loadData,
            child: Text(
              'Retry',
              style: TextStyle(color: p.cyan, fontWeight: FontWeight.w600),
            ),
          ),
      ],
    );
  }
}

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../core/config/backend_config.dart';
import '../core/theme/app_theme.dart';
import '../models/node_device_model.dart';
import '../models/user_model.dart';
import '../services/auth_service.dart';
import '../services/node_service.dart';
import '../services/user_service.dart';
import '../services/mobile_document_service.dart';
import '../services/egress_probe_service.dart';
import '../services/foreground_node_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/custom_text_field.dart';
import '../widgets/status_badge.dart';
import 'battery_optimization_screen.dart';
import 'login_screen.dart';
import 'node_registration_screen.dart';
import 'node_settings_screen.dart';

class ProfileScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? profileLoader;
  final Future<Map<String, dynamic>> Function()? nodeLoader;

  const ProfileScreen({
    super.key,
    this.profileLoader,
    this.nodeLoader,
  });

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  UserModel? user;
  NodeDeviceModel? node;
  bool isLoading = true;
  bool isSaving = false;
  Map<String, dynamic>? photo;

  final nameController = TextEditingController();
  final phoneController = TextEditingController();

  @override
  void initState() {
    super.initState();
    loadData();
  }

  @override
  void dispose() {
    nameController.dispose();
    phoneController.dispose();
    super.dispose();
  }

  Future<void> loadData() async {
    setState(() => isLoading = true);

    try {
      final profileData = await (widget.profileLoader ?? UserService.getProfile)();
      user = UserModel.fromJson(profileData['user']);
      nameController.text = user?.name ?? '';
      phoneController.text = user?.phone ?? '';

      try {
        final nodeData = await (widget.nodeLoader ?? NodeService.getMyNode)();
        node = NodeDeviceModel.fromJson(nodeData['node']);
      } catch (_) {
        node = null;
      }
    } catch (e) {
      showMessage(e.toString().replaceAll('Exception:', '').trim());
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  Future<void> pickPhoto() async {
    try {
      final file = await MobileDocumentService.pickProof();
      if (!mounted || file == null) return;
      if (!['image/png', 'image/jpeg'].contains(file['mime'])) {
        showMessage('Select a PNG or JPEG photo, maximum 2 MB.');
        return;
      }
      setState(() => photo = {'mimeType': file['mime'], 'base64': file['base64']});
    } catch (error) {
      showMessage('Could not select photo: $error');
    }
  }

  Future<void> updateProfile() async {
    if (nameController.text.trim().isEmpty) {
      showMessage('Name is required');
      return;
    }

    setState(() => isSaving = true);

    try {
      final data = await UserService.updateProfile(
        name: nameController.text.trim(),
        phone: phoneController.text.trim(),
        photo: photo,
      );

      user = UserModel.fromJson(data['user']);

      if (!mounted) return;
      photo = null;
      showMessage('Profile updated successfully');
      setState(() {});
    } catch (e) {
      showMessage(e.toString().replaceAll('Exception:', '').trim());
    } finally {
      if (mounted) setState(() => isSaving = false);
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
          style: TextStyle(
            color: AppColors.textPrimary,
            fontWeight: FontWeight.w800,
            fontSize: 18,
          ),
        ),
        content: const Text(
          'Are you sure you want to sign out of your Node Participant account? Signing out will stop active node participation, terminate VPN tunnels, and clear credentials.',
          style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel', style: TextStyle(color: AppColors.textMuted)),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(context, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.rose,
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            child: const Text('Sign Out'),
          ),
        ],
      ),
    );

    if (confirm != true) return;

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

  void showChangePasswordDialog() {
    final oldPasswordController = TextEditingController();
    final newPasswordController = TextEditingController();
    final confirmPasswordController = TextEditingController();
    bool isChanging = false;

    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (context) => StatefulBuilder(
        builder: (context, setStateDialog) => AlertDialog(
          backgroundColor: AppColors.surface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
            side: const BorderSide(color: AppColors.border),
          ),
          title: const Text(
            'Change Password',
            style: TextStyle(
              color: AppColors.textPrimary,
              fontWeight: FontWeight.w800,
              fontSize: 18,
            ),
          ),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                CustomTextField(
                  controller: oldPasswordController,
                  label: 'Current Password',
                  hint: 'Enter current password',
                  icon: Icons.lock_outline,
                  obscureText: true,
                ),
                const SizedBox(height: 14),
                CustomTextField(
                  controller: newPasswordController,
                  label: 'New Password',
                  hint: 'At least 8 characters',
                  icon: Icons.lock_outline,
                  obscureText: true,
                ),
                const SizedBox(height: 14),
                CustomTextField(
                  controller: confirmPasswordController,
                  label: 'Confirm New Password',
                  hint: 'Re-enter new password',
                  icon: Icons.lock_outline,
                  obscureText: true,
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: isChanging ? null : () => Navigator.pop(context),
              child: const Text('Cancel', style: TextStyle(color: AppColors.textMuted)),
            ),
            ElevatedButton(
              onPressed: isChanging
                  ? null
                  : () async {
                      final oldPw = oldPasswordController.text.trim();
                      final newPw = newPasswordController.text.trim();
                      final confirmPw = confirmPasswordController.text.trim();

                      if (oldPw.isEmpty || newPw.isEmpty || confirmPw.isEmpty) {
                        showMessage('All fields are required');
                        return;
                      }

                      if (newPw != confirmPw) {
                        showMessage('New passwords do not match');
                        return;
                      }

                      if (newPw.length < 8) {
                        showMessage('New password must be at least 8 characters');
                        return;
                      }

                      setStateDialog(() => isChanging = true);

                      try {
                        await UserService.changePassword(
                          oldPassword: oldPw,
                          newPassword: newPw,
                        );
                        if (!context.mounted) return;
                        Navigator.pop(context);
                        showMessage('Password changed successfully');
                      } catch (e) {
                        showMessage(e.toString().replaceAll('Exception:', '').trim());
                      } finally {
                        if (mounted) setStateDialog(() => isChanging = false);
                      }
                    },
              style: ElevatedButton.styleFrom(
                backgroundColor: AppColors.cyan,
                foregroundColor: const Color(0xFF070809),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
              ),
              child: isChanging
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Color(0xFF070809)),
                    )
                  : const Text('Change Password', style: TextStyle(fontWeight: FontWeight.w800)),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSectionHeader(String title, IconData icon) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Text(
        title,
        style: TextStyle(
          color: AppColors.textMuted.withValues(alpha: 0.8),
          fontSize: 10.5,
          fontWeight: FontWeight.w800,
          letterSpacing: 1.0,
        ),
      ),
    );
  }

  Widget _buildSpecItem(String label, String value, {Widget? trailing, bool showDivider = true}) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      label,
                      style: const TextStyle(
                        color: AppColors.textMuted,
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 3),
                    SelectableText(
                      value,
                      style: const TextStyle(
                        color: AppColors.textPrimary,
                        fontWeight: FontWeight.w700,
                        fontSize: 13,
                      ),
                    ),
                  ],
                ),
              ),
              ?trailing,
            ],
          ),
        ),
        if (showDivider) const Divider(color: AppColors.border, height: 1),
      ],
    );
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
              'NETSHARE  /  ACCOUNT',
              style: TextStyle(
                color: AppColors.cyan.withValues(alpha: 0.8),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            const Text(
              'Profile & Settings',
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
            onPressed: loadData,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: isLoading
          ? const Center(child: CircularProgressIndicator(color: AppColors.cyan))
          : SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Hero Header: Participant Account
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(18),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: 52,
                          height: 52,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: AppColors.surfaceElevated,
                            border: Border.all(color: AppColors.border),
                          ),
                          child: const Icon(Icons.person_rounded, size: 26, color: AppColors.cyan),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                user?.name ?? 'Node Participant',
                                style: const TextStyle(
                                  color: AppColors.textPrimary,
                                  fontSize: 17,
                                  fontWeight: FontWeight.w900,
                                  letterSpacing: -0.3,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                user?.email ?? '',
                                style: const TextStyle(
                                  color: AppColors.textMuted,
                                  fontSize: 11.5,
                                ),
                              ),
                              const SizedBox(height: 8),
                              StatusBadge(
                                text: user?.role == 'both'
                                    ? 'DUAL ROLE (NODE PARTICIPANT)'
                                    : 'NODE PARTICIPANT',
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),

                  const SizedBox(height: 22),

                  // Section 1: Account Information & Edit
                  _buildSectionHeader('OPERATOR PROFILE', Icons.badge_outlined),
                  Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        CustomTextField(
                          controller: nameController,
                          label: 'Full Name',
                          hint: 'Enter your name',
                          icon: Icons.person_outline,
                        ),
                        const SizedBox(height: 14),
                        CustomTextField(
                          controller: phoneController,
                          label: 'Phone Number (Optional)',
                          hint: 'Enter phone number',
                          icon: Icons.phone_outlined,
                          keyboardType: TextInputType.phone,
                        ),
                        const SizedBox(height: 16),
                        CustomButton(
                          text: 'Save Profile Changes',
                          isLoading: isSaving,
                          onPressed: updateProfile,
                        ),
                        const SizedBox(height: 8),
                        Center(
                          child: TextButton.icon(
                            onPressed: isSaving ? null : pickPhoto,
                            icon: const Icon(Icons.add_a_photo_outlined, size: 15, color: AppColors.cyan),
                            label: Text(
                              photo == null
                                  ? 'Upload Verification Photo (PNG/JPEG, max 2 MB)'
                                  : 'Photo selected — save changes to upload',
                              style: const TextStyle(fontSize: 11.5, color: AppColors.cyan),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),

                  const SizedBox(height: 22),

                  // Section 2: Registered Node Device
                  _buildSectionHeader('REGISTERED NODE DEVICE', Icons.devices_rounded),
                  if (node != null) ...[
                    Container(
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Column(
                        children: [
                          _buildSpecItem('Device Name', node!.deviceName),
                          _buildSpecItem('Hardware Device ID', node!.deviceId),
                          _buildSpecItem(
                            'Operational Status',
                            ForegroundNodeService.isRunning ? 'ACTIVE' : 'STANDBY',
                            trailing: StatusBadge(
                              text: ForegroundNodeService.isRunning ? 'ACTIVE' : 'STANDBY',
                            ),
                          ),
                          _buildSpecItem(
                            'Verified Exit Country',
                            EgressProbeService.current.verified
                                ? '${EgressProbeService.current.countryName} (${EgressProbeService.current.countryCode})'
                                : (node!.countryCode != null && node!.countryCode != 'UNKNOWN' && ForegroundNodeService.isRunning
                                    ? '${node!.countryName ?? node!.region} (${node!.countryCode})'
                                    : 'Unverified / Unknown'),
                            showDivider: false,
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 10),
                    CustomButton(
                      text: 'Configure Capacity Limits',
                      icon: Icons.tune_rounded,
                      outlined: true,
                      onPressed: () async {
                        await Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => NodeSettingsScreen(node: node!),
                          ),
                        );
                        loadData();
                      },
                    ),
                    const SizedBox(height: 8),
                    CustomButton(
                      text: 'Battery & Background Settings',
                      icon: Icons.battery_saver_rounded,
                      outlined: true,
                      onPressed: () async {
                        await Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => const BatteryOptimizationScreen(),
                          ),
                        );
                      },
                    ),
                  ] else ...[
                    Container(
                      padding: const EdgeInsets.all(18),
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Column(
                        children: [
                          const Text(
                            'No node device registered to this account.',
                            style: TextStyle(color: AppColors.textMuted, fontSize: 12),
                          ),
                          const SizedBox(height: 12),
                          CustomButton(
                            text: 'Register Node Device',
                            icon: Icons.add_rounded,
                            onPressed: () async {
                              await Navigator.push(
                                context,
                                MaterialPageRoute(
                                  builder: (_) => const NodeRegistrationScreen(),
                                ),
                              );
                              loadData();
                            },
                          ),
                        ],
                      ),
                    ),
                  ],

                  const SizedBox(height: 22),

                  // Section 3: Bandwidth & Speed Limits
                  if (node != null) ...[
                    _buildSectionHeader('CONTRIBUTION CAPACITIES', Icons.speed_rounded),
                    Container(
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Column(
                        children: [
                          _buildSpecItem('Monthly Bandwidth Limit', '${node!.bandwidthLimitMB} MB'),
                          _buildSpecItem('Speed Cap', '${node!.speedCapMbps} Mbps'),
                          _buildSpecItem('Max Concurrent Tasks', '${node!.maxConcurrentTasks}', showDivider: false),
                        ],
                      ),
                    ),
                    const SizedBox(height: 22),
                  ],

                  // Section 4: Security
                  _buildSectionHeader('ACCOUNT SECURITY', Icons.security_rounded),
                  Container(
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: _buildSpecItem(
                      'Account Password',
                      '••••••••••••',
                      trailing: TextButton(
                        onPressed: showChangePasswordDialog,
                        child: const Text('Change', style: TextStyle(color: AppColors.cyan, fontSize: 12, fontWeight: FontWeight.w700)),
                      ),
                      showDivider: false,
                    ),
                  ),

                  // Section 5: Development & Staging Diagnostics (hidden in Release Mode)
                  if (!kReleaseMode) ...[
                    const SizedBox(height: 22),
                    _buildSectionHeader('ENVIRONMENT DIAGNOSTICS (DEV / DEBUG)', Icons.developer_mode_rounded),
                    Container(
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Column(
                        children: [
                          _buildSpecItem('Active Target', BackendConfig.environment.name.toUpperCase()),
                          _buildSpecItem('API Base URL', BackendConfig.apiBaseUrl),
                          _buildSpecItem('Socket Origin', BackendConfig.socketOrigin, showDivider: false),
                        ],
                      ),
                    ),
                  ],

                  const SizedBox(height: 28),

                  // Section 6: Sign Out
                  CustomButton(
                    text: 'Sign Out',
                    icon: Icons.logout_rounded,
                    backgroundColor: AppColors.rose,
                    onPressed: logout,
                  ),
                ],
              ),
            ),
    );
  }
}

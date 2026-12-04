import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../../services/auth_service.dart';
import '../../widgets/brand_logo.dart';
import '../../widgets/custom_button.dart';
import '../../widgets/custom_text_field.dart';
import '../node_dashboard_screen.dart';
import '../login_screen.dart';

class VerifyOtpScreen extends StatefulWidget {
  final String email;
  final String? developmentOtp;

  const VerifyOtpScreen({super.key, required this.email, this.developmentOtp});

  @override
  State<VerifyOtpScreen> createState() => _VerifyOtpScreenState();
}

class _VerifyOtpScreenState extends State<VerifyOtpScreen> {
  final otpController = TextEditingController();
  String? developmentOtp;
  bool isLoading = false;
  bool isResending = false;

  @override
  void initState() {
    super.initState();
    developmentOtp = widget.developmentOtp;
    if (developmentOtp != null) otpController.text = developmentOtp!;
  }

  @override
  void dispose() {
    otpController.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    final otp = otpController.text.trim();

    if (!RegExp(r'^\d{6}$').hasMatch(otp)) {
      showMessage('Please enter a valid 6-digit OTP');
      return;
    }

    setState(() => isLoading = true);

    try {
      final data = await AuthService.verifySignupOtp(
        email: widget.email,
        otp: otp,
      );

      final role = data['user']?['role']?.toString();

      if (!AuthService.isAuthorizedNodeRole(role)) {
        showMessage(AuthService.getRoleDeniedMessage(role));
        await AuthService.logout();
        return;
      }

      if (!mounted) return;

      Navigator.pushAndRemoveUntil(
        context,
        MaterialPageRoute(builder: (_) => const NodeDashboardScreen()),
        (route) => false,
      );
    } catch (e) {
      showMessage(e.toString().replaceAll('Exception:', '').trim());
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  Future<void> resendOtp() async {
    setState(() => isResending = true);
    try {
      final response = await AuthService.resendSignupOtp(email: widget.email);
      if (!mounted) return;
      final newDevelopmentOtp = response['devOtp']?.toString();
      setState(() {
        developmentOtp = newDevelopmentOtp;
        otpController.text = newDevelopmentOtp ?? '';
      });
      if (newDevelopmentOtp != null) {
        showMessage('New development OTP ready: $newDevelopmentOtp');
      } else {
        showMessage('A new verification code has been dispatched.');
      }
    } catch (e) {
      showMessage(e.toString().replaceAll('Exception:', '').trim());
    } finally {
      if (mounted) setState(() => isResending = false);
    }
  }

  void showMessage(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const SizedBox(height: 12),
              const Center(
                child: BrandLogo(
                  size: 38,
                  subtitle: 'Decentralized Network',
                ),
              ),
              const SizedBox(height: 32),

              Text(
                'NETSHARE  /  SECURITY',
                style: TextStyle(
                  color: AppColors.cyan.withValues(alpha: 0.8),
                  fontSize: 10,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.2,
                ),
              ),
              const SizedBox(height: 4),
              const Text(
                'Verify Account',
                style: TextStyle(
                  fontSize: 26,
                  fontWeight: FontWeight.w900,
                  color: AppColors.textPrimary,
                  letterSpacing: -0.5,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                'Enter the 6-digit verification code sent to ${widget.email}',
                style: const TextStyle(
                  color: AppColors.textSecondary,
                  fontSize: 13,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: 24),

              if (developmentOtp != null) ...[
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: AppColors.cyan.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: AppColors.cyan.withValues(alpha: 0.25)),
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.code_rounded, color: AppColors.cyan, size: 18),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(
                          'Development OTP (latest): $developmentOtp',
                          style: const TextStyle(
                            color: AppColors.cyan,
                            fontWeight: FontWeight.w700,
                            fontSize: 12,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 18),
              ],

              Container(
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.border),
                ),
                child: Column(
                  children: [
                    CustomTextField(
                      controller: otpController,
                      label: '6-Digit Verification Code',
                      hint: '000000',
                      icon: Icons.pin_outlined,
                      keyboardType: TextInputType.number,
                    ),
                    const SizedBox(height: 20),
                    CustomButton(
                      text: 'Verify & Launch Node',
                      icon: Icons.check_circle_outline_rounded,
                      isLoading: isLoading,
                      onPressed: submit,
                    ),
                  ],
                ),
              ),

              const SizedBox(height: 20),

              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  TextButton.icon(
                    onPressed: isResending ? null : resendOtp,
                    icon: isResending
                        ? const SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.cyan),
                          )
                        : const Icon(Icons.refresh_rounded, size: 16),
                    label: const Text(
                      'Resend Code',
                      style: TextStyle(
                        color: AppColors.cyan,
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  TextButton(
                    onPressed: () {
                      Navigator.pushAndRemoveUntil(
                        context,
                        MaterialPageRoute(builder: (_) => const LoginScreen()),
                        (_) => false,
                      );
                    },
                    child: const Text(
                      'Sign in with password instead',
                      style: TextStyle(
                        color: AppColors.textSecondary,
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

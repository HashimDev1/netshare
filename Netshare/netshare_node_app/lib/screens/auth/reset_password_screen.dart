import 'package:flutter/material.dart';

import '../../core/theme/theme_controller.dart';
import '../../services/auth_service.dart';
import '../../widgets/custom_button.dart';
import '../../widgets/custom_text_field.dart';

class ResetPasswordScreen extends StatefulWidget {
  final String email;
  final String? resetToken;
  final String? otpFallback;

  const ResetPasswordScreen({
    super.key,
    required this.email,
    this.resetToken,
    this.otpFallback,
  });

  @override
  State<ResetPasswordScreen> createState() => _ResetPasswordScreenState();
}

class _ResetPasswordScreenState extends State<ResetPasswordScreen> {
  final otpController = TextEditingController();
  final passwordController = TextEditingController();
  final confirmPasswordController = TextEditingController();
  bool isLoading = false;

  @override
  void initState() {
    super.initState();
    if (widget.otpFallback != null) {
      otpController.text = widget.otpFallback!;
    }
  }

  @override
  void dispose() {
    otpController.dispose();
    passwordController.dispose();
    confirmPasswordController.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    final otp = otpController.text.trim();
    final password = passwordController.text.trim();
    final confirmPassword = confirmPasswordController.text.trim();
    final hasResetToken = widget.resetToken != null && widget.resetToken!.isNotEmpty;

    if ((!hasResetToken && otp.isEmpty) || password.isEmpty || confirmPassword.isEmpty) {
      showMessage('All fields are required');
      return;
    }

    if (password != confirmPassword) {
      showMessage('Passwords do not match');
      return;
    }

    if (password.length < 8 ||
        !RegExp(r'[A-Z]').hasMatch(password) ||
        !RegExp(r'[a-z]').hasMatch(password) ||
        !RegExp(r'\d').hasMatch(password)) {
      showMessage('Password must be 8+ chars with uppercase, lowercase, and a number');
      return;
    }

    setState(() => isLoading = true);

    try {
      await AuthService.resetPassword(
        email: widget.email,
        resetToken: widget.resetToken,
        otp: hasResetToken ? null : otp,
        newPassword: password,
      );

      if (!mounted) return;

      showMessage('Password reset successfully. You can now sign in.');
      Navigator.of(context).popUntil((route) => route.isFirst);
    } catch (e) {
      showMessage(e.toString().replaceAll('Exception:', '').trim());
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  void showMessage(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final hasResetToken = widget.resetToken != null && widget.resetToken!.isNotEmpty;
    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'NETSHARE  /  SECURITY',
              style: TextStyle(
                color: p.cyan.withValues(alpha: 0.85),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              'Set New Password',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w800,
                color: p.textPrimary,
              ),
            ),
          ],
        ),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 20, 20, 32),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Create New Password',
                style: TextStyle(
                  fontSize: 22,
                  fontWeight: FontWeight.w900,
                  color: p.textPrimary,
                  letterSpacing: -0.4,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                'Set a strong new password for ${widget.email}. Active sessions will be signed out.',
                style: TextStyle(
                  color: p.textSecondary,
                  fontSize: 13,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: 24),
              Container(
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: p.surface,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: p.border),
                ),
                child: Column(
                  children: [
                    if (!hasResetToken) ...[
                      CustomTextField(
                        controller: otpController,
                        label: '6-Digit Verification Code',
                        hint: '000000',
                        icon: Icons.pin_outlined,
                        keyboardType: TextInputType.number,
                      ),
                      const SizedBox(height: 14),
                    ],
                    CustomTextField(
                      controller: passwordController,
                      label: 'New Account Password',
                      hint: 'Min 8 chars, 1 uppercase, 1 number',
                      icon: Icons.lock_outline_rounded,
                      obscureText: true,
                    ),
                    const SizedBox(height: 14),
                    CustomTextField(
                      controller: confirmPasswordController,
                      label: 'Confirm New Password',
                      hint: 'Re-enter new password',
                      icon: Icons.lock_outline_rounded,
                      obscureText: true,
                    ),
                    const SizedBox(height: 20),
                    CustomButton(
                      text: 'Update Password',
                      icon: Icons.lock_reset_rounded,
                      isLoading: isLoading,
                      onPressed: submit,
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

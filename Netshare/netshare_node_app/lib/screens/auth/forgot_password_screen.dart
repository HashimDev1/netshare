import 'package:flutter/material.dart';

import '../../core/theme/theme_controller.dart';
import '../../services/auth_service.dart';
import '../../widgets/custom_button.dart';
import '../../widgets/custom_text_field.dart';
import 'verify_reset_otp_screen.dart';

class ForgotPasswordScreen extends StatefulWidget {
  const ForgotPasswordScreen({super.key});

  @override
  State<ForgotPasswordScreen> createState() => _ForgotPasswordScreenState();
}

class _ForgotPasswordScreenState extends State<ForgotPasswordScreen> {
  final emailController = TextEditingController();
  bool isLoading = false;

  @override
  void dispose() {
    emailController.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (emailController.text.isEmpty) {
      showMessage('Email is required');
      return;
    }

    setState(() => isLoading = true);

    try {
      final email = emailController.text.trim();
      final response = await AuthService.forgotPassword(email: email);

      if (!mounted) return;

      final statusMsg = response['message']?.toString() ??
          'Check your email for your verification code, including your Spam folder.';
      showMessage(statusMsg);

      Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => VerifyResetOtpScreen(
            email: email.toLowerCase(),
            initialCooldownSeconds:
                (response['resendCooldownSeconds'] as num?)?.toInt() ?? 60,
            initialStatusMessage: statusMsg,
          ),
        ),
      );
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
    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'NETSHARE  /  ACCOUNT',
              style: TextStyle(
                color: p.cyan.withValues(alpha: 0.85),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              'Forgot Password',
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
                'Reset Account Password',
                style: TextStyle(
                  fontSize: 22,
                  fontWeight: FontWeight.w900,
                  color: p.textPrimary,
                  letterSpacing: -0.4,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                'Enter your verified email or mobile to receive a 6-digit reset code.',
                style: TextStyle(color: p.textSecondary, fontSize: 13),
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
                    CustomTextField(
                      controller: emailController,
                      label: 'Email or Verified Mobile',
                      hint: 'name@example.com or +923001234567',
                      icon: Icons.alternate_email_rounded,
                      keyboardType: TextInputType.text,
                    ),
                    const SizedBox(height: 20),
                    CustomButton(
                      text: 'Send Reset Code',
                      icon: Icons.send_rounded,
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

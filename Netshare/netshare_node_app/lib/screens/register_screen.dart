import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../services/api_service.dart';
import '../services/auth_service.dart';
import '../widgets/brand_logo.dart';
import '../widgets/custom_button.dart';
import '../widgets/custom_text_field.dart';
import 'auth/verify_otp_screen.dart';
import 'login_screen.dart';
import 'node_dashboard_screen.dart';

class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key});

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final nameController = TextEditingController();
  final emailController = TextEditingController();
  final phoneController = TextEditingController();
  final passwordController = TextEditingController();
  final confirmPasswordController = TextEditingController();

  bool isLoading = false;
  String role = 'node_participant';

  @override
  void dispose() {
    nameController.dispose();
    emailController.dispose();
    phoneController.dispose();
    passwordController.dispose();
    confirmPasswordController.dispose();
    super.dispose();
  }

  Future<void> register() async {
    final name = nameController.text.trim();
    final email = emailController.text.trim();
    final phone = phoneController.text.trim();
    final password = passwordController.text.trim();
    final confirmPassword = confirmPasswordController.text.trim();

    if (name.isEmpty ||
        email.isEmpty ||
        password.isEmpty ||
        confirmPassword.isEmpty) {
      showMessage('Name, email, and passwords are required');
      return;
    }

    if (password != confirmPassword) {
      showMessage('Passwords do not match');
      return;
    }

    if (password.length < 8) {
      showMessage('Password must be at least 8 characters');
      return;
    }

    setState(() => isLoading = true);

    try {
      final response = await AuthService.register(
        name: name,
        email: email,
        phone: phone,
        password: password,
        role: role,
      );

      if (!mounted) return;

      if (response['verificationRequired'] == false &&
          response['token'] != null &&
          response['user'] is Map &&
          response['user']['isVerified'] == true) {
        Navigator.pushAndRemoveUntil(
          context,
          MaterialPageRoute(builder: (_) => const NodeDashboardScreen()),
          (_) => false,
        );
        return;
      }

      final targetEmail =
          response['email']?.toString() ??
          response['identifier']?.toString() ??
          email.toLowerCase();
      final token = response['verificationToken']?.toString();
      final cooldown =
          (response['resendCooldownSeconds'] as num?)?.toInt() ?? 60;
      final statusMsg = response['message']?.toString() ??
          'Check your email for your verification code, including your Spam folder.';

      showMessage(statusMsg);

      Navigator.pushReplacement(
        context,
        MaterialPageRoute(
          builder: (_) => VerifyOtpScreen(
            email: targetEmail,
            verificationToken: token,
            initialCooldownSeconds: cooldown,
            initialStatusMessage: statusMsg,
          ),
        ),
      );
    } on ApiException catch (e) {
      if (e.responseData?['verificationRequired'] == true) {
        final targetEmail =
            e.responseData?['email']?.toString() ?? email.toLowerCase();
        final token = e.responseData?['verificationToken']?.toString();
        final cooldown =
            (e.responseData?['resendCooldownRemaining'] as num?)?.toInt() ?? 0;
        await AuthService.savePendingVerification(
          email: targetEmail,
          verificationToken: token,
          cooldownSeconds: cooldown,
        );
        if (!mounted) return;
        Navigator.pushReplacement(
          context,
          MaterialPageRoute(
            builder: (_) => VerifyOtpScreen(
              email: targetEmail,
              verificationToken: token,
              initialCooldownSeconds: cooldown,
              initialErrorMessage:
                  e.errorCode == 'EMAIL_DELIVERY_FAILED' ? e.message : null,
            ),
          ),
        );
        return;
      }
      showMessage(e.message);
    } catch (e) {
      showMessage(e.toString().replaceAll('Exception:', '').trim());
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  void openExistingVerification() {
    final identifier = emailController.text.trim();
    if (identifier.isEmpty) {
      showMessage('Enter your email address first.');
      return;
    }
    Navigator.push(
      context,
      MaterialPageRoute(builder: (_) => VerifyOtpScreen(email: identifier)),
    );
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
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const SizedBox(height: 12),
              // Brand Logo Header
              const Center(
                child: BrandLogo(
                  size: 38,
                  subtitle: 'Decentralized Network',
                ),
              ),
              const SizedBox(height: 28),

              Text(
                'NETSHARE  /  ONBOARDING',
                style: TextStyle(
                  color: p.cyan.withValues(alpha: 0.85),
                  fontSize: 10,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.2,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                'Join NetShare',
                style: TextStyle(
                  fontSize: 26,
                  fontWeight: FontWeight.w900,
                  color: p.textPrimary,
                  letterSpacing: -0.5,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                'Register your device as a NetShare Node Participant.',
                style: TextStyle(
                  color: p.textSecondary,
                  fontSize: 13,
                  fontWeight: FontWeight.w500,
                ),
              ),
              const SizedBox(height: 24),

              CustomTextField(
                controller: nameController,
                label: 'Full Name',
                hint: 'e.g. John Doe',
                icon: Icons.person_outline_rounded,
              ),
              const SizedBox(height: 14),
              CustomTextField(
                controller: emailController,
                label: 'Email',
                hint: 'name@example.com',
                icon: Icons.alternate_email_rounded,
                keyboardType: TextInputType.emailAddress,
              ),
              const SizedBox(height: 14),
              CustomTextField(
                controller: phoneController,
                label: 'Mobile Phone (Optional)',
                hint: '+923001234567',
                icon: Icons.phone_outlined,
                keyboardType: TextInputType.phone,
              ),
              const SizedBox(height: 14),

              CustomTextField(
                controller: passwordController,
                label: 'Password',
                hint: 'At least 8 characters',
                icon: Icons.lock_outline_rounded,
                obscureText: true,
              ),
              const SizedBox(height: 14),

              CustomTextField(
                controller: confirmPasswordController,
                label: 'Confirm Password',
                hint: 'Re-enter your password',
                icon: Icons.lock_outline_rounded,
                obscureText: true,
              ),
              const SizedBox(height: 22),

              CustomButton(
                text: 'Create Account',
                icon: Icons.person_add_outlined,
                isLoading: isLoading,
                onPressed: register,
              ),
              const SizedBox(height: 10),
              Center(
                child: TextButton(
                  onPressed: isLoading ? null : openExistingVerification,
                  child: Text(
                    'Account already created? Verify OTP',
                    style: TextStyle(
                      color: p.cyan,
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 16),

              Wrap(
                alignment: WrapAlignment.center,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                    'Already registered? ',
                    style: TextStyle(
                      color: p.textSecondary,
                      fontSize: 13,
                    ),
                  ),
                  GestureDetector(
                    onTap: () {
                      Navigator.pushReplacement(
                        context,
                        MaterialPageRoute(builder: (_) => const LoginScreen()),
                      );
                    },
                    child: Text(
                      'Sign In',
                      style: TextStyle(
                        color: p.cyan,
                        fontWeight: FontWeight.w800,
                        fontSize: 13,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),
            ],
          ),
        ),
      ),
    );
  }
}

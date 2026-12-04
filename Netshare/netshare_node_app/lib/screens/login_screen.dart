import 'package:flutter/material.dart';
import '../core/theme/app_theme.dart';
import '../services/auth_service.dart';
import '../services/api_service.dart';
import '../services/backend_connectivity_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/custom_text_field.dart';
import '../widgets/brand_logo.dart';
import 'node_dashboard_screen.dart';
import 'onboarding_screen.dart';
import 'register_screen.dart';
import 'auth/forgot_password_screen.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final emailController = TextEditingController();
  final passwordController = TextEditingController();
  bool isLoading = false;

  @override
  void initState() {
    super.initState();
    BackendConnectivityService.instance.check(retry: false);
  }

  @override
  void dispose() {
    emailController.dispose();
    passwordController.dispose();
    super.dispose();
  }

  Future<void> login() async {
    if (emailController.text.isEmpty || passwordController.text.isEmpty) {
      showMessage('Email and password are required');
      return;
    }

    setState(() => isLoading = true);

    try {
      final connectivity = await BackendConnectivityService.instance.check();
      if (!connectivity.isConnected) {
        showMessage(connectivity.message);
        return;
      }
      final data = await AuthService.login(
        email: emailController.text.trim(),
        password: passwordController.text.trim(),
      );

      final role = data['user']?['role']?.toString();

      if (!AuthService.isAuthorizedNodeRole(role)) {
        showMessage(AuthService.getRoleDeniedMessage(role));
        await AuthService.logout();
        return;
      }

      if (!mounted) return;

      BackendConnectivityService.instance.markConnected();

      final needsOnboarding = await OnboardingScreen.shouldShow();
      if (!mounted) return;

      Navigator.pushAndRemoveUntil(
        context,
        MaterialPageRoute(
          builder: (_) => needsOnboarding
              ? const OnboardingScreen()
              : const NodeDashboardScreen(),
        ),
        (_) => false,
      );
    } on ApiException catch (error) {
      if (error.kind == ApiFailureKind.authenticationRequired) {
        BackendConnectivityService.instance.markAuthenticationRequired();
      }
      showMessage(error.message);
    } catch (error) {
      showMessage(error.toString());
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  void showMessage(String message) {
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(message)));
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
              const SizedBox(height: 24),
              // Brand Logo Header
              const Center(
                child: BrandLogo(
                  size: 44,
                  subtitle: 'Decentralized Network',
                ),
              ),
              const SizedBox(height: 38),

              Text(
                'NETSHARE  /  AUTHENTICATION',
                style: TextStyle(
                  color: AppColors.cyan.withValues(alpha: 0.8),
                  fontSize: 10,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.2,
                ),
              ),
              const SizedBox(height: 4),
              const Text(
                'Sign In',
                style: TextStyle(
                  fontSize: 28,
                  fontWeight: FontWeight.w900,
                  color: AppColors.textPrimary,
                  letterSpacing: -0.5,
                ),
              ),
              const SizedBox(height: 6),
              const Text(
                'Access your NetShare node participant agent.',
                style: TextStyle(
                  color: AppColors.textSecondary,
                  fontSize: 14,
                  fontWeight: FontWeight.w500,
                ),
              ),
              const SizedBox(height: 24),

              ValueListenableBuilder<BackendConnectionSnapshot>(
                valueListenable: BackendConnectivityService.instance.status,
                builder: (context, snapshot, _) {
                  final connected = snapshot.isConnected;
                  final checking =
                      snapshot.state == BackendConnectionState.checking;
                  final statusColor = connected
                      ? AppColors.emerald
                      : checking
                          ? AppColors.amber
                          : AppColors.rose;

                  return Container(
                    width: double.infinity,
                    margin: const EdgeInsets.only(bottom: 20),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 10,
                    ),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: statusColor.withValues(alpha: 0.3),
                      ),
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: 7,
                          height: 7,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: statusColor,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            snapshot.message,
                            style: TextStyle(
                              color: connected
                                  ? AppColors.textSecondary
                                  : statusColor,
                              fontWeight: FontWeight.w600,
                              fontSize: 12,
                            ),
                          ),
                        ),
                        if (!connected)
                          TextButton(
                            onPressed: checking
                                ? null
                                : () => BackendConnectivityService.instance
                                      .check(),
                            style: TextButton.styleFrom(
                              foregroundColor: AppColors.cyan,
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 4,
                              ),
                              minimumSize: Size.zero,
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            child: const Text(
                              'Retry',
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                      ],
                    ),
                  );
                },
              ),

              CustomTextField(
                controller: emailController,
                label: 'Email or verified mobile',
                hint: 'Email or +923001234567',
                icon: Icons.alternate_email_rounded,
                keyboardType: TextInputType.text,
              ),
              const SizedBox(height: 16),
              CustomTextField(
                controller: passwordController,
                label: 'Password',
                hint: 'Enter your account password',
                icon: Icons.lock_outline_rounded,
                obscureText: true,
              ),
              Align(
                alignment: Alignment.centerRight,
                child: TextButton(
                  onPressed: () {
                    Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) => const ForgotPasswordScreen(),
                      ),
                    );
                  },
                  child: const Text(
                    'Forgot Password?',
                    style: TextStyle(
                      color: AppColors.cyan,
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 12),
              CustomButton(
                text: 'Login',
                isLoading: isLoading,
                onPressed: login,
              ),
              const SizedBox(height: 28),
              Wrap(
                alignment: WrapAlignment.center,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  const Text(
                    'New to NetShare? ',
                    style: TextStyle(
                      color: AppColors.textSecondary,
                      fontSize: 13.5,
                    ),
                  ),
                  GestureDetector(
                    onTap: () {
                      Navigator.push(
                        context,
                        MaterialPageRoute(
                          builder: (_) => const RegisterScreen(),
                        ),
                      );
                    },
                    child: const Text(
                      'Create Account',
                      style: TextStyle(
                        color: AppColors.cyan,
                        fontWeight: FontWeight.w800,
                        fontSize: 13.5,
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


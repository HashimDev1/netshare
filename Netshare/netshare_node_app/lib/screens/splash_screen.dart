import 'package:flutter/material.dart';
import '../core/theme/theme_controller.dart';
import '../services/api_service.dart';
import '../services/auth_service.dart';
import '../services/backend_connectivity_service.dart';
import '../services/foreground_node_service.dart';
import '../widgets/brand_logo.dart';
import 'auth/verify_otp_screen.dart';
import 'login_screen.dart';
import 'node_dashboard_screen.dart';
import 'onboarding_screen.dart';

class SplashScreen extends StatefulWidget {
  const SplashScreen({super.key});

  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen> {
  @override
  void initState() {
    super.initState();
    _checkLogin();
  }

  Future<void> _goToPendingOrLogin() async {
    final pending = await AuthService.getPendingVerification();
    if (!mounted) return;
    if (pending != null && (pending['email']?.toString().isNotEmpty ?? false)) {
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(
          builder: (_) => VerifyOtpScreen(
            email: pending['email'].toString(),
            verificationToken: pending['verificationToken']?.toString(),
            initialCooldownSeconds: (pending['cooldownSeconds'] as num?)?.toInt() ?? 0,
          ),
        ),
      );
      return;
    }
    Navigator.pushReplacement(
      context,
      MaterialPageRoute(builder: (_) => const LoginScreen()),
    );
  }

  Future<void> _checkLogin() async {
    await Future.wait([
      Future<void>.delayed(const Duration(milliseconds: 700)),
      BackendConnectivityService.instance.check(),
    ]);
    final token = await ApiService.getToken();

    if (!mounted) return;

    if (token == null || token.isEmpty) {
      await ForegroundNodeService.stop();
      await _goToPendingOrLogin();
      return;
    }

    try {
      final me = await AuthService.getMe();
      final user = me['user'];
      final role = user?['role']?.toString();
      final isVerified = user is Map && user['isVerified'] == true;

      if (!isVerified || !AuthService.isAuthorizedNodeRole(role)) {
        await AuthService.logout();
        if (!mounted) return;
        await _goToPendingOrLogin();
        return;
      }

      await AuthService.markSessionVerified(true);
      await AuthService.clearPendingVerification();

      if (!mounted) return;
      final needsOnboarding = await OnboardingScreen.shouldShow();
      if (!mounted) return;

      Navigator.pushReplacement(
        context,
        MaterialPageRoute(
          builder: (_) => needsOnboarding
              ? const OnboardingScreen()
              : const NodeDashboardScreen(),
        ),
      );
    } on ApiException catch (e) {
      if (e.statusCode == 401 || e.statusCode == 403) {
        await AuthService.logout();
        if (!mounted) return;
        await _goToPendingOrLogin();
        return;
      }
      final knownVerified = await AuthService.isLastKnownSessionVerified();
      if (!mounted) return;
      if (!knownVerified) {
        await _goToPendingOrLogin();
        return;
      }
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(builder: (_) => const NodeDashboardScreen()),
      );
    } catch (_) {
      final knownVerified = await AuthService.isLastKnownSessionVerified();
      if (!mounted) return;
      if (!knownVerified) {
        await _goToPendingOrLogin();
        return;
      }
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(builder: (_) => const NodeDashboardScreen()),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return Scaffold(
      backgroundColor: p.canvas,
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const BrandLogo(size: 64, showText: false),
            const SizedBox(height: 22),
            Text(
              'NetShare',
              style: TextStyle(
                color: p.textPrimary,
                fontSize: 32,
                fontWeight: FontWeight.w900,
                letterSpacing: -0.5,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'Decentralized Edge Network',
              style: TextStyle(
                color: p.cyan,
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

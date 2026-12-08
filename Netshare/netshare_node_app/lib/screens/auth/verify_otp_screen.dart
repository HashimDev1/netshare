import 'dart:async';
import 'package:flutter/material.dart';

import '../../core/theme/theme_controller.dart';
import '../../services/api_service.dart';
import '../../services/auth_service.dart';
import '../../widgets/brand_logo.dart';
import '../../widgets/custom_button.dart';
import '../../widgets/otp_code_input.dart';
import '../login_screen.dart';
import '../node_dashboard_screen.dart';
import '../onboarding_screen.dart';
import '../register_screen.dart';

class VerifyOtpScreen extends StatefulWidget {
  final String email;
  final String? verificationToken;
  final int initialCooldownSeconds;
  final String? initialStatusMessage;
  final String? initialErrorMessage;

  const VerifyOtpScreen({
    super.key,
    required this.email,
    this.verificationToken,
    this.initialCooldownSeconds = 0,
    this.initialStatusMessage,
    this.initialErrorMessage,
  });

  @override
  State<VerifyOtpScreen> createState() => _VerifyOtpScreenState();
}

class _VerifyOtpScreenState extends State<VerifyOtpScreen> {
  String _otp = '';
  bool _isLoading = false;
  bool _isResending = false;
  bool _isVerified = false;
  int _cooldown = 0;
  Timer? _cooldownTimer;
  String? _errorMessage;
  String? _statusMessage;

  @override
  void initState() {
    super.initState();
    _errorMessage = widget.initialErrorMessage;
    _statusMessage = widget.initialStatusMessage;
    if (widget.initialCooldownSeconds > 0) {
      _startCooldown(widget.initialCooldownSeconds);
    }
    unawaited(_syncServerStatus());
  }

  @override
  void dispose() {
    _cooldownTimer?.cancel();
    super.dispose();
  }

  Future<void> _syncServerStatus() async {
    final token = widget.verificationToken;
    if (token == null || token.isEmpty) return;
    try {
      final status = await AuthService.getVerificationStatus(
        verificationToken: token,
      );
      if (!mounted) return;
      final remaining = (status['resendCooldownRemaining'] as num?)?.toInt() ?? 0;
      if (remaining > _cooldown) {
        _startCooldown(remaining);
      }
      if (status['isVerified'] == true) {
        await AuthService.clearPendingVerification();
        if (!mounted) return;
        setState(() {
          _statusMessage = 'Email already verified. Please sign in to continue.';
        });
      }
    } catch (_) {}
  }

  void _startCooldown(int seconds) {
    _cooldownTimer?.cancel();
    setState(() => _cooldown = seconds.clamp(0, 600));
    if (_cooldown <= 0) return;
    _cooldownTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      if (_cooldown <= 1) {
        timer.cancel();
        setState(() => _cooldown = 0);
      } else {
        setState(() => _cooldown -= 1);
      }
    });
  }

  Future<void> _submit([String? overrideCode]) async {
    final otp = (overrideCode ?? _otp).trim();
    if (_isLoading || _isVerified) return;

    if (!RegExp(r'^\d{6}$').hasMatch(otp)) {
      setState(() => _errorMessage = 'Please enter the complete 6-digit verification code.');
      return;
    }

    setState(() {
      _isLoading = true;
      _errorMessage = null;
      _statusMessage = null;
    });

    try {
      final data = await AuthService.verifySignupOtp(
        email: widget.email,
        otp: otp,
        verificationToken: widget.verificationToken,
      );

      final user = data['user'];
      final role = user?['role']?.toString();
      final verified = user is Map && user['isVerified'] == true;

      if (!verified) {
        throw const ApiException(
          ApiFailureKind.forbidden,
          'Verification incomplete. Please try again.',
        );
      }

      if (!AuthService.isAuthorizedNodeRole(role)) {
        await AuthService.logout(clearPending: true);
        if (!mounted) return;
        setState(() => _errorMessage = AuthService.getRoleDeniedMessage(role));
        return;
      }

      if (!mounted) return;
      setState(() {
        _isVerified = true;
        _statusMessage = 'Email verified! Signing you in...';
      });

      final needsOnboarding = await OnboardingScreen.shouldShow();
      if (!mounted) return;

      Navigator.pushAndRemoveUntil(
        context,
        MaterialPageRoute(
          builder: (_) => needsOnboarding
              ? const OnboardingScreen()
              : const NodeDashboardScreen(),
        ),
        (route) => false,
      );
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _errorMessage = e.message);
      }
    } catch (e) {
      if (mounted) {
        setState(() => _errorMessage = e.toString().replaceAll('Exception:', '').trim());
      }
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _resendOtp() async {
    if (_cooldown > 0 || _isResending || _isLoading || _isVerified) return;
    setState(() {
      _isResending = true;
      _errorMessage = null;
      _statusMessage = null;
    });

    try {
      final response = await AuthService.resendSignupOtp(
        email: widget.email,
        verificationToken: widget.verificationToken,
      );
      if (!mounted) return;
      final nextCooldown =
          (response['resendCooldownSeconds'] as num?)?.toInt() ?? 60;
      _startCooldown(nextCooldown);
      setState(() {
        _statusMessage =
            response['message']?.toString() ??
            'Check your email for your verification code, including your Spam folder.';
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      final retrySec =
          (e.responseData?['retryAfterSeconds'] as num?)?.toInt() ?? 0;
      if (retrySec > 0) {
        _startCooldown(retrySec);
      }
      setState(() => _errorMessage = e.message);
    } catch (e) {
      if (mounted) {
        setState(() => _errorMessage = "We couldn't send your verification code. Please try again.");
      }
    } finally {
      if (mounted) setState(() => _isResending = false);
    }
  }

  Future<void> _changeEmail() async {
    await AuthService.clearPendingVerification();
    if (!mounted) return;
    Navigator.pushAndRemoveUntil(
      context,
      MaterialPageRoute(builder: (_) => const RegisterScreen()),
      (_) => false,
    );
  }

  Future<void> _backToLogin() async {
    await AuthService.clearPendingVerification();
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
    return Scaffold(
      backgroundColor: p.canvas,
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
              const SizedBox(height: 30),

              Text(
                'NETSHARE  /  SECURITY',
                style: TextStyle(
                  color: p.cyan.withValues(alpha: 0.85),
                  fontSize: 10,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.2,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                'Verify your email',
                style: TextStyle(
                  fontSize: 26,
                  fontWeight: FontWeight.w900,
                  color: p.textPrimary,
                  letterSpacing: -0.5,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                'Enter the 6-digit verification code sent to ${widget.email}',
                style: TextStyle(
                  color: p.textSecondary,
                  fontSize: 13.5,
                  height: 1.45,
                ),
              ),
              const SizedBox(height: 20),

              if (_errorMessage != null) ...[
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: p.rose.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: p.rose.withValues(alpha: 0.35)),
                  ),
                  child: Text(
                    _errorMessage!,
                    style: TextStyle(color: p.rose, fontSize: 12.5, fontWeight: FontWeight.w600),
                  ),
                ),
                const SizedBox(height: 16),
              ],

              if (_statusMessage != null) ...[
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: p.emerald.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: p.emerald.withValues(alpha: 0.35)),
                  ),
                  child: Text(
                    _statusMessage!,
                    style: TextStyle(color: p.emerald, fontSize: 12.5, fontWeight: FontWeight.w600),
                  ),
                ),
                const SizedBox(height: 16),
              ],

              Container(
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: p.surface,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: p.border),
                ),
                child: Column(
                  children: [
                    OtpCodeInput(
                      enabled: !_isLoading && !_isVerified,
                      onChanged: (code) {
                        setState(() {
                          _otp = code;
                          if (_errorMessage != null) _errorMessage = null;
                        });
                      },
                    ),
                    const SizedBox(height: 20),
                    CustomButton(
                      text: _isVerified ? 'Verified!' : 'Verify Email',
                      icon: Icons.check_circle_outline_rounded,
                      isLoading: _isLoading,
                      onPressed: (_otp.length == 6 && !_isLoading && !_isVerified)
                          ? () => _submit()
                          : null,
                    ),
                  ],
                ),
              ),

              const SizedBox(height: 18),

              Center(
                child: TextButton.icon(
                  onPressed: (_cooldown > 0 || _isResending || _isLoading || _isVerified)
                      ? null
                      : _resendOtp,
                  icon: _isResending
                      ? SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2, color: p.cyan),
                        )
                      : Icon(
                          Icons.refresh_rounded,
                          size: 16,
                          color: _cooldown > 0 ? p.textSecondary : p.cyan,
                        ),
                  label: Text(
                    _cooldown > 0
                        ? 'Resend Code in ${_cooldown}s'
                        : 'Resend Code',
                    style: TextStyle(
                      color: _cooldown > 0 ? p.textSecondary : p.cyan,
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),

              const SizedBox(height: 8),

              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  TextButton(
                    onPressed: _isLoading ? null : _changeEmail,
                    child: Text(
                      'Change Email',
                      style: TextStyle(
                        color: p.textSecondary,
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  TextButton(
                    onPressed: _isLoading ? null : _backToLogin,
                    child: Text(
                      'Back to Login',
                      style: TextStyle(
                        color: p.cyan,
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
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

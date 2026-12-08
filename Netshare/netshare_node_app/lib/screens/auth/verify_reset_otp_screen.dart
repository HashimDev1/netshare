import 'dart:async';
import 'package:flutter/material.dart';

import '../../core/theme/theme_controller.dart';
import '../../services/api_service.dart';
import '../../services/auth_service.dart';
import '../../widgets/brand_logo.dart';
import '../../widgets/custom_button.dart';
import '../../widgets/otp_code_input.dart';
import 'reset_password_screen.dart';

class VerifyResetOtpScreen extends StatefulWidget {
  final String email;
  final int initialCooldownSeconds;
  final String? initialStatusMessage;

  const VerifyResetOtpScreen({
    super.key,
    required this.email,
    this.initialCooldownSeconds = 0,
    this.initialStatusMessage,
  });

  @override
  State<VerifyResetOtpScreen> createState() => _VerifyResetOtpScreenState();
}

class _VerifyResetOtpScreenState extends State<VerifyResetOtpScreen> {
  String _otp = '';
  bool _isLoading = false;
  bool _isResending = false;
  int _cooldown = 0;
  Timer? _cooldownTimer;
  String? _errorMessage;
  String? _statusMessage;

  @override
  void initState() {
    super.initState();
    _statusMessage = widget.initialStatusMessage;
    if (widget.initialCooldownSeconds > 0) {
      _startCooldown(widget.initialCooldownSeconds);
    }
  }

  @override
  void dispose() {
    _cooldownTimer?.cancel();
    super.dispose();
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
    if (_isLoading) return;
    if (!RegExp(r'^\d{6}$').hasMatch(otp)) {
      setState(() => _errorMessage = 'Please enter the complete 6-digit reset code.');
      return;
    }

    setState(() {
      _isLoading = true;
      _errorMessage = null;
      _statusMessage = null;
    });

    try {
      final res = await AuthService.verifyResetOtp(
        email: widget.email,
        otp: otp,
      );
      if (!mounted) return;

      final resetToken = res['resetToken']?.toString();
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(
          builder: (_) => ResetPasswordScreen(
            email: widget.email,
            resetToken: resetToken,
            otpFallback: otp,
          ),
        ),
      );
    } on ApiException catch (e) {
      if (mounted) setState(() => _errorMessage = e.message);
    } catch (e) {
      if (mounted) {
        setState(() => _errorMessage = e.toString().replaceAll('Exception:', '').trim());
      }
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _resend() async {
    if (_cooldown > 0 || _isResending || _isLoading) return;
    setState(() {
      _isResending = true;
      _errorMessage = null;
      _statusMessage = null;
    });

    try {
      final res = await AuthService.forgotPassword(email: widget.email);
      if (!mounted) return;
      _startCooldown((res['resendCooldownSeconds'] as num?)?.toInt() ?? 60);
      setState(() {
        _statusMessage =
            res['message']?.toString() ??
            'Check your email for your verification code, including your Spam folder.';
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      final retrySec = (e.responseData?['retryAfterSeconds'] as num?)?.toInt() ?? 0;
      if (retrySec > 0) _startCooldown(retrySec);
      setState(() => _errorMessage = e.message);
    } catch (_) {
      if (mounted) {
        setState(() => _errorMessage = "We couldn't send your verification code. Please try again.");
      }
    } finally {
      if (mounted) setState(() => _isResending = false);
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
        elevation: 0,
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 8, 24, 32),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Center(
                child: BrandLogo(size: 36, subtitle: 'Account Recovery'),
              ),
              const SizedBox(height: 28),
              Text(
                'NETSHARE  /  PASSWORD RESET',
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
                'Enter the 6-digit password reset code sent to ${widget.email}',
                style: TextStyle(color: p.textSecondary, fontSize: 13.5, height: 1.45),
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
                      enabled: !_isLoading,
                      onChanged: (code) {
                        setState(() {
                          _otp = code;
                          if (_errorMessage != null) _errorMessage = null;
                        });
                      },
                    ),
                    const SizedBox(height: 20),
                    CustomButton(
                      text: 'Verify Code',
                      icon: Icons.verified_user_outlined,
                      isLoading: _isLoading,
                      onPressed: (_otp.length == 6 && !_isLoading) ? () => _submit() : null,
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 16),

              Center(
                child: TextButton.icon(
                  onPressed: (_cooldown > 0 || _isResending || _isLoading) ? null : _resend,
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
                    _cooldown > 0 ? 'Resend Code in ${_cooldown}s' : 'Resend Code',
                    style: TextStyle(
                      color: _cooldown > 0 ? p.textSecondary : p.cyan,
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),
              Center(
                child: TextButton(
                  onPressed: () => Navigator.of(context).popUntil((route) => route.isFirst),
                  child: Text(
                    'Back to Login',
                    style: TextStyle(
                      color: p.textSecondary,
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

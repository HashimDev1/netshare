import 'package:shared_preferences/shared_preferences.dart';
import '../core/constants/api_constants.dart';
import 'api_service.dart';
import 'foreground_node_service.dart';

class AuthService {
  static const Set<String> authorizedNodeRoles = {'node_participant', 'both'};
  static const String _prefVerifiedSession = 'netshare_verified_session';
  static const String _prefPendingEmail = 'netshare_pending_verification_email';
  static const String _prefPendingToken = 'netshare_pending_verification_token';
  static const String _prefPendingCooldownUntil = 'netshare_pending_verification_cooldown_until';

  static bool isAuthorizedNodeRole(String? role) {
    return role != null && authorizedNodeRoles.contains(role);
  }

  static String getRoleDeniedMessage(String? role) {
    if (role == 'platform_client') {
      return 'Access denied. Platform Client accounts must use the NetShare Web Console. This mobile application is exclusively for Node Participants.';
    }
    if (role == 'admin') {
      return 'Access denied. Administrator accounts must use the NetShare Web Console. This mobile application is exclusively for Node Participants.';
    }
    return 'Access denied. This account has no supported Node Participant role.';
  }

  static Future<bool> isLastKnownSessionVerified() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return prefs.getBool(_prefVerifiedSession) ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> hasValidVerifiedSession() async {
    final token = await ApiService.getToken();
    if (token == null || token.isEmpty) return false;
    return isLastKnownSessionVerified();
  }

  static Future<void> markSessionVerified(bool verified) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      if (verified) {
        await prefs.setBool(_prefVerifiedSession, true);
      } else {
        await prefs.remove(_prefVerifiedSession);
      }
    } catch (_) {}
  }

  static Future<void> savePendingVerification({
    required String email,
    String? verificationToken,
    int? cooldownSeconds,
  }) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_prefPendingEmail, email.trim().toLowerCase());
      if (verificationToken != null && verificationToken.isNotEmpty) {
        await prefs.setString(_prefPendingToken, verificationToken);
      }
      if (cooldownSeconds != null && cooldownSeconds > 0) {
        final untilMs = DateTime.now().millisecondsSinceEpoch + cooldownSeconds * 1000;
        await prefs.setInt(_prefPendingCooldownUntil, untilMs);
      }
    } catch (_) {}
  }

  static Future<Map<String, dynamic>?> getPendingVerification() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final email = prefs.getString(_prefPendingEmail);
      if (email == null || email.trim().isEmpty) return null;
      final token = prefs.getString(_prefPendingToken);
      final untilMs = prefs.getInt(_prefPendingCooldownUntil) ?? 0;
      final nowMs = DateTime.now().millisecondsSinceEpoch;
      final cooldown = untilMs > nowMs ? ((untilMs - nowMs) / 1000).ceil() : 0;
      return {
        'email': email,
        'verificationToken': token,
        'cooldownSeconds': cooldown,
      };
    } catch (_) {
      return null;
    }
  }

  static Future<void> clearPendingVerification() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_prefPendingEmail);
      await prefs.remove(_prefPendingToken);
      await prefs.remove(_prefPendingCooldownUntil);
    } catch (_) {}
  }

  static Future<void> _storeAuthenticatedSession(Map<String, dynamic> data) async {
    final token = data['token']?.toString();
    final user = data['user'];
    final isVerified = user is Map && user['isVerified'] == true;
    if (token == null || token.isEmpty || !isVerified) {
      await markSessionVerified(false);
      await ApiService.clearToken();
      return;
    }
    await ApiService.saveToken(token);
    await markSessionVerified(true);
    await clearPendingVerification();
  }

  static Future<Map<String, dynamic>> register({
    required String name,
    required String email,
    required String phone,
    required String password,
    String role = 'node_participant',
  }) async {
    final data = await ApiService.post(ApiConstants.register, {
      'name': name,
      'email': email,
      if (phone.isNotEmpty) 'phone': phone,
      'password': password,
      'role': role,
    });

    if (data['verificationRequired'] == false &&
        data['token'] != null &&
        data['user'] is Map &&
        data['user']['isVerified'] == true) {
      await _storeAuthenticatedSession(data);
    } else {
      await markSessionVerified(false);
      await ApiService.clearToken();
      await savePendingVerification(
        email: data['email']?.toString() ?? data['identifier']?.toString() ?? email,
        verificationToken: data['verificationToken']?.toString(),
        cooldownSeconds: (data['resendCooldownSeconds'] as num?)?.toInt() ?? 60,
      );
    }
    return data;
  }

  static Future<Map<String, dynamic>> verifySignupOtp({
    required String email,
    required String otp,
    String? verificationToken,
  }) async {
    final data = await ApiService.post(ApiConstants.verifySignupOtp, {
      'email': email,
      'otp': otp,
      if (verificationToken != null && verificationToken.isNotEmpty)
        'verificationToken': verificationToken,
    });

    await _storeAuthenticatedSession(data);
    return data;
  }

  static Future<Map<String, dynamic>> resendSignupOtp({
    required String email,
    String? verificationToken,
  }) async {
    final data = await ApiService.post(ApiConstants.resendSignupOtp, {
      'email': email,
      if (verificationToken != null && verificationToken.isNotEmpty)
        'verificationToken': verificationToken,
    });
    final cooldown = (data['resendCooldownSeconds'] as num?)?.toInt() ?? 60;
    await savePendingVerification(
      email: email,
      verificationToken: verificationToken,
      cooldownSeconds: cooldown,
    );
    return data;
  }

  static Future<Map<String, dynamic>> getVerificationStatus({
    required String verificationToken,
  }) async {
    return ApiService.post(ApiConstants.verificationStatus, {
      'verificationToken': verificationToken,
    });
  }

  static Future<Map<String, dynamic>> login({
    required String email,
    required String password,
  }) async {
    final data = await ApiService.post(ApiConstants.login, {
      'email': email,
      'password': password,
    });

    await _storeAuthenticatedSession(data);
    return data;
  }

  static Future<Map<String, dynamic>> forgotPassword({
    required String email,
  }) async {
    return ApiService.post(ApiConstants.forgotPassword, {'email': email});
  }

  static Future<Map<String, dynamic>> verifyResetOtp({
    required String email,
    required String otp,
  }) async {
    return ApiService.post(ApiConstants.verifyResetOtp, {
      'email': email,
      'otp': otp,
    });
  }

  static Future<Map<String, dynamic>> resetPassword({
    required String email,
    String? otp,
    String? resetToken,
    required String newPassword,
  }) async {
    return ApiService.post(ApiConstants.resetPassword, {
      'email': email,
      if (resetToken != null && resetToken.isNotEmpty) 'resetToken': resetToken,
      if (otp != null && otp.isNotEmpty) 'otp': otp,
      'newPassword': newPassword,
    });
  }

  static Future<Map<String, dynamic>> getMe() async {
    return ApiService.get(ApiConstants.me, auth: true);
  }

  static Future<void> logout({bool clearPending = false}) async {
    try {
      await ApiService.post(ApiConstants.logout, {}, auth: true);
    } catch (_) {
      // Best-effort server notification; always clean up local state
    } finally {
      await ForegroundNodeService.stop();
      await markSessionVerified(false);
      await ApiService.clearToken();
      if (clearPending) {
        await clearPendingVerification();
      }
    }
  }
}

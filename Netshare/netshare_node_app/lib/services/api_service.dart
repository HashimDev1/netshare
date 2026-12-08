import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../core/config/backend_config.dart';

enum ApiFailureKind {
  unreachable,
  timedOut,
  authenticationRequired,
  forbidden,
  unavailable,
  validation,
  server,
  invalidResponse,
}

class ApiException implements Exception {
  final ApiFailureKind kind;
  final String message;
  final int? statusCode;
  final String? errorCode;
  final Map<String, dynamic>? responseData;

  const ApiException(
    this.kind,
    this.message, {
    this.statusCode,
    this.errorCode,
    this.responseData,
  });

  @override
  String toString() => message;
}

class ApiService {
  static const _timeout = Duration(seconds: 20);

  static Future<String?> getToken() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString('token');
  }

  static Future<void> saveToken(String token) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('token', token);
  }

  static Future<void> clearToken() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove('token');
    } catch (_) {}
  }

  static Future<Map<String, String>> _headers({bool auth = false}) async {
    final headers = {'Content-Type': 'application/json'};

    if (auth) {
      final token = await getToken();
      if (token != null) {
        headers['Authorization'] = 'Bearer $token';
      }
    }

    return headers;
  }

  static Future<Map<String, dynamic>> get(
    String endpoint, {
    bool auth = false,
    http.Client? client,
    Duration timeout = _timeout,
  }) async {
    return _request(
      (client?.get ?? http.get)(
        BackendConfig.apiUri(endpoint),
        headers: await _headers(auth: auth),
      ),
      timeout: timeout,
    );
  }

  static Future<Map<String, dynamic>> post(
    String endpoint,
    Map<String, dynamic> body, {
    bool auth = false,
    http.Client? client,
    Duration timeout = _timeout,
  }) async {
    return _request(
      (client?.post ?? http.post)(
        BackendConfig.apiUri(endpoint),
        headers: await _headers(auth: auth),
        body: jsonEncode(body),
      ),
      timeout: timeout,
    );
  }

  static Future<Map<String, dynamic>> put(
    String endpoint,
    Map<String, dynamic> body, {
    bool auth = false,
    http.Client? client,
    Duration timeout = _timeout,
  }) async {
    return _request(
      (client?.put ?? http.put)(
        BackendConfig.apiUri(endpoint),
        headers: await _headers(auth: auth),
        body: jsonEncode(body),
      ),
      timeout: timeout,
    );
  }

  static Future<Map<String, dynamic>> patch(
    String endpoint,
    Map<String, dynamic> body, {
    bool auth = false,
    http.Client? client,
    Duration timeout = _timeout,
  }) async {
    return _request(
      (client?.patch ?? http.patch)(
        BackendConfig.apiUri(endpoint),
        headers: await _headers(auth: auth),
        body: jsonEncode(body),
      ),
      timeout: timeout,
    );
  }

  static Future<Map<String, dynamic>> delete(
    String endpoint, {
    bool auth = false,
    http.Client? client,
    Duration timeout = _timeout,
  }) async {
    return _request(
      (client?.delete ?? http.delete)(
        BackendConfig.apiUri(endpoint),
        headers: await _headers(auth: auth),
      ),
      timeout: timeout,
    );
  }

  static Future<String> getText(
    String endpoint, {
    bool auth = false,
    http.Client? client,
    Duration timeout = _timeout,
  }) async {
    try {
      final response = await (client?.get ?? http.get)(
        BackendConfig.apiUri(endpoint),
        headers: await _headers(auth: auth),
      ).timeout(timeout);
      if (response.statusCode >= 200 && response.statusCode < 300) {
        return response.body;
      }
      if (response.statusCode == 401) {
        unawaited(clearToken());
      }
      throw ApiException(
        response.statusCode == 401
            ? ApiFailureKind.authenticationRequired
            : ApiFailureKind.server,
        'Unable to download receipt (${response.statusCode}).',
        statusCode: response.statusCode,
      );
    } on TimeoutException {
      throw const ApiException(
        ApiFailureKind.timedOut,
        'Connection timed out. Check your connection and retry.',
      );
    } on SocketException {
      throw const ApiException(
        ApiFailureKind.unreachable,
        'Unable to reach NetShare. Check your connection and retry.',
      );
    } on http.ClientException {
      throw const ApiException(
        ApiFailureKind.unreachable,
        'Unable to reach NetShare. Check your connection and retry.',
      );
    }
  }

  static Future<Map<String, dynamic>> _request(
    Future<http.Response> request, {
    Duration timeout = _timeout,
  }) async {
    try {
      return _handleResponse(await request.timeout(timeout));
    } on TimeoutException {
      throw const ApiException(
        ApiFailureKind.timedOut,
        'Connection timed out. Check your connection and retry.',
      );
    } on SocketException {
      throw const ApiException(
        ApiFailureKind.unreachable,
        'Unable to reach NetShare. Check your connection and retry.',
      );
    } on http.ClientException {
      throw const ApiException(
        ApiFailureKind.unreachable,
        'Unable to reach NetShare. Check your connection and retry.',
      );
    }
  }

  static Map<String, dynamic> _handleResponse(http.Response response) {
    Map<String, dynamic> data;
    try {
      data = response.body.isNotEmpty
          ? jsonDecode(response.body) as Map<String, dynamic>
          : {};
    } catch (_) {
      throw ApiException(
        ApiFailureKind.invalidResponse,
        'Invalid server response (${response.statusCode}).',
        statusCode: response.statusCode,
      );
    }

    if (response.statusCode >= 200 && response.statusCode < 300) {
      return data;
    }

    if (response.statusCode == 401) {
      unawaited(clearToken());
    }

    final serverMessage =
        data['message']?.toString() ??
        (data['error'] is Map
            ? (data['error'] as Map)['message']?.toString()
            : null);
    final errorCode =
        data['code']?.toString() ??
        (data['error'] is Map
            ? (data['error'] as Map)['code']?.toString()
            : null);
    final kind = switch (response.statusCode) {
      401 => ApiFailureKind.authenticationRequired,
      403 => ApiFailureKind.forbidden,
      503 => ApiFailureKind.unavailable,
      >= 400 && < 500 => ApiFailureKind.validation,
      _ => ApiFailureKind.server,
    };
    final fallback = switch (response.statusCode) {
      401 => 'Authentication required. Sign in again.',
      403 => 'You are not authorized to perform this action.',
      503 => 'Backend unavailable (HTTP 503). Please retry shortly.',
      _ => 'Request failed (${response.statusCode}).',
    };
    throw ApiException(
      kind,
      serverMessage ?? fallback,
      statusCode: response.statusCode,
      errorCode: errorCode,
      responseData: data,
    );
  }
}

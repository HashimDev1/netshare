import 'package:flutter/foundation.dart';

enum NetShareEnvironment { usb, emulator, web, production }

/// Single source of truth for REST, health, and Socket.IO addresses.
///
/// Development examples:
///   USB phone: --dart-define=NETSHARE_ENV=usb
///   Emulator:  --dart-define=NETSHARE_ENV=emulator
///   Web test:  --dart-define=NETSHARE_ENV=web
///   Explicit:  --dart-define=NETSHARE_API_URL=https://api.example.com/api
class BackendConfig {
  static const String _configuredEnvironment = String.fromEnvironment(
    'NETSHARE_ENV',
    defaultValue: kIsWeb ? 'web' : 'usb',
  );
  static const String _configuredApiUrl = String.fromEnvironment(
    'NETSHARE_API_URL',
    defaultValue: '',
  );

  static NetShareEnvironment get environment =>
      parseEnvironment(_configuredEnvironment);

  static String get apiBaseUrl => resolveApiBaseUrl(
    environmentName: _configuredEnvironment,
    configuredUrl: _configuredApiUrl,
    releaseMode: kReleaseMode,
  );

  static Uri get apiBaseUri => Uri.parse(apiBaseUrl);

  static Uri get serverOrigin =>
      apiBaseUri.replace(path: '', query: null, fragment: null);

  static String get socketOrigin =>
      serverOrigin.toString().replaceFirst(RegExp(r'/$'), '');

  static const String socketPath = '/socket.io';

  static Uri get liveHealthUri => serverOrigin.resolve('/health/live');
  static Uri get readyHealthUri => serverOrigin.resolve('/health/ready');

  static Uri apiUri(String endpoint) {
    final normalized = endpoint.startsWith('/') ? endpoint : '/$endpoint';
    return Uri.parse('$apiBaseUrl$normalized');
  }

  @visibleForTesting
  static NetShareEnvironment parseEnvironment(String value) {
    switch (value.trim().toLowerCase()) {
      case 'usb':
        return NetShareEnvironment.usb;
      case 'emulator':
        return NetShareEnvironment.emulator;
      case 'web':
        return NetShareEnvironment.web;
      case 'production':
        return NetShareEnvironment.production;
      default:
        throw StateError(
          'Unsupported NETSHARE_ENV "$value". Use usb, emulator, web, or production.',
        );
    }
  }

  @visibleForTesting
  static String resolveApiBaseUrl({
    required String environmentName,
    String configuredUrl = '',
    bool releaseMode = false,
  }) {
    final selectedEnvironment = parseEnvironment(environmentName);
    final candidate = configuredUrl.trim().isNotEmpty
        ? configuredUrl.trim()
        : switch (selectedEnvironment) {
            NetShareEnvironment.usb => 'http://127.0.0.1:8000/api',
            NetShareEnvironment.emulator => 'http://10.0.2.2:8000/api',
            NetShareEnvironment.web => 'http://127.0.0.1:8000/api',
            NetShareEnvironment.production => '',
          };

    if (candidate.isEmpty) {
      throw StateError(
        'NETSHARE_API_URL is required when NETSHARE_ENV=production.',
      );
    }

    final uri = Uri.tryParse(candidate);
    if (uri == null ||
        !uri.hasScheme ||
        uri.host.isEmpty ||
        (uri.scheme != 'http' && uri.scheme != 'https')) {
      throw StateError('NETSHARE_API_URL must be an absolute HTTP(S) URL.');
    }
    if ((selectedEnvironment == NetShareEnvironment.production || releaseMode) &&
        uri.scheme != 'https') {
      throw StateError('Production and release builds require HTTPS.');
    }

    var path = uri.path.replaceAll(RegExp(r'/+$'), '');
    if (!path.endsWith('/api')) path = '$path/api';
    final normalized = uri.replace(path: path, query: null, fragment: null);
    return normalized.toString().replaceFirst(RegExp(r'/$'), '');
  }
}

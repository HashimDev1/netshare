import 'package:flutter/foundation.dart';

/// Assessment of effective WebRTC ICE servers without exposing credentials.
@immutable
class IceConfigurationAssessment {
  final int stunCount;
  final int turnCount;
  final bool hasStun;
  final bool hasTurn;
  final List<String> warnings;
  final String summary;

  const IceConfigurationAssessment({
    required this.stunCount,
    required this.turnCount,
    required this.hasStun,
    required this.hasTurn,
    required this.warnings,
    required this.summary,
  });

  bool get isRelayCapable => hasTurn;
}

/// Parses, validates, merges, and evaluates STUN/TURN ICE server configuration.
///
/// Build-time environment configuration uses `--dart-define`:
/// - `NETSHARE_WEBRTC_STUN_URLS` (comma-separated `stun:`/`stuns:` URLs)
/// - `NETSHARE_WEBRTC_TURN_URL` (comma-separated `turn:`/`turns:` URLs)
/// - `NETSHARE_WEBRTC_TURN_USERNAME`
/// - `NETSHARE_WEBRTC_TURN_CREDENTIAL`
///
/// Public TURN credentials are never hardcoded. In production, the backend
/// control plane also supplies per-session `iceServers` inside
/// `secure_route:offer`.
class IceServerConfig {
  static const String _envStunUrls = String.fromEnvironment(
    'NETSHARE_WEBRTC_STUN_URLS',
    defaultValue: '',
  );
  static const String _envTurnUrls = String.fromEnvironment(
    'NETSHARE_WEBRTC_TURN_URL',
    defaultValue: '',
  );
  static const String _envTurnUsername = String.fromEnvironment(
    'NETSHARE_WEBRTC_TURN_USERNAME',
    defaultValue: '',
  );
  static const String _envTurnCredential = String.fromEnvironment(
    'NETSHARE_WEBRTC_TURN_CREDENTIAL',
    defaultValue: '',
  );

  static bool _isAllowedUrl(String url, Set<String> allowedSchemes) {
    final trimmed = url.trim();
    if (trimmed.isEmpty) return false;
    final colon = trimmed.indexOf(':');
    if (colon <= 0) return false;
    final scheme = trimmed.substring(0, colon).toLowerCase();
    if (!allowedSchemes.contains(scheme)) return false;
    final hostPart = trimmed.substring(colon + 1).replaceFirst(RegExp(r'^//'), '');
    return hostPart.isNotEmpty && !hostPart.contains('@');
  }

  static List<String> _splitUrls(String raw) => raw
      .split(',')
      .map((s) => s.trim())
      .where((s) => s.isNotEmpty)
      .toList(growable: false);

  /// Builds ICE server entries from explicit environment values.
  /// Throws [StateError] when partial or malformed TURN credentials are given.
  @visibleForTesting
  static List<Map<String, dynamic>> buildEnvIceServers({
    String stunUrls = _envStunUrls,
    String turnUrls = _envTurnUrls,
    String turnUsername = _envTurnUsername,
    String turnCredential = _envTurnCredential,
  }) {
    final servers = <Map<String, dynamic>>[];

    final parsedStun = _splitUrls(stunUrls);
    for (final url in parsedStun) {
      if (!_isAllowedUrl(url, const {'stun', 'stuns'})) {
        throw StateError('Invalid STUN URL "$url". Expected stun: or stuns: host[:port].');
      }
    }
    if (parsedStun.isNotEmpty) {
      servers.add({'urls': parsedStun.length == 1 ? parsedStun.first : parsedStun});
    }

    final parsedTurn = _splitUrls(turnUrls);
    final trimmedUser = turnUsername.trim();
    final trimmedCred = turnCredential.trim();
    final hasAnyTurnField =
        parsedTurn.isNotEmpty || trimmedUser.isNotEmpty || trimmedCred.isNotEmpty;

    if (hasAnyTurnField) {
      if (parsedTurn.isEmpty || trimmedUser.isEmpty || trimmedCred.isEmpty) {
        throw StateError(
          'Incomplete TURN configuration: NETSHARE_WEBRTC_TURN_URL, '
          'NETSHARE_WEBRTC_TURN_USERNAME, and NETSHARE_WEBRTC_TURN_CREDENTIAL '
          'must all be configured together.',
        );
      }
      for (final url in parsedTurn) {
        if (!_isAllowedUrl(url, const {'turn', 'turns'})) {
          throw StateError(
            'Invalid TURN URL "$url". Expected turn: or turns: host[:port].',
          );
        }
      }
      servers.add({
        'urls': parsedTurn.length == 1 ? parsedTurn.first : parsedTurn,
        'username': trimmedUser,
        'credential': trimmedCred,
      });
    }

    return servers;
  }

  /// Normalizes and filters ICE server maps supplied by backend signaling.
  @visibleForTesting
  static List<Map<String, dynamic>> normalizeBackendIceServers(
    dynamic rawIceServers,
  ) {
    if (rawIceServers is! List) return const [];
    final normalized = <Map<String, dynamic>>[];

    for (final item in rawIceServers) {
      if (item is! Map) continue;
      final rawUrls = item['urls'];
      final urls = rawUrls is List
          ? rawUrls.whereType<String>().map((s) => s.trim()).where((s) => s.isNotEmpty).toList()
          : (rawUrls is String && rawUrls.trim().isNotEmpty ? [rawUrls.trim()] : <String>[]);
      if (urls.isEmpty) continue;

      final validUrls = urls
          .where((u) => _isAllowedUrl(u, const {'stun', 'stuns', 'turn', 'turns'}))
          .toList(growable: false);
      if (validUrls.isEmpty) continue;

      final requiresCreds = validUrls.any((u) {
        final lower = u.toLowerCase();
        return lower.startsWith('turn:') || lower.startsWith('turns:');
      });
      final username = item['username']?.toString().trim() ?? '';
      final credential = item['credential']?.toString().trim() ?? '';

      if (requiresCreds && (username.isEmpty || credential.isEmpty)) {
        // Skip incomplete TURN entries rather than passing unauthenticated TURN URLs.
        final stunOnly = validUrls
            .where((u) {
              final lower = u.toLowerCase();
              return lower.startsWith('stun:') || lower.startsWith('stuns:');
            })
            .toList(growable: false);
        if (stunOnly.isNotEmpty) {
          normalized.add({'urls': stunOnly.length == 1 ? stunOnly.first : stunOnly});
        }
        continue;
      }

      normalized.add({
        'urls': validUrls.length == 1 ? validUrls.first : validUrls,
        if (requiresCreds) 'username': username,
        if (requiresCreds) 'credential': credential,
      });
    }

    return normalized;
  }

  /// Combines backend-supplied ICE servers (preferred) with explicit env ICE servers.
  static List<Map<String, dynamic>> resolveEffectiveIceServers({
    dynamic backendRawIceServers,
    String stunUrls = _envStunUrls,
    String turnUrls = _envTurnUrls,
    String turnUsername = _envTurnUsername,
    String turnCredential = _envTurnCredential,
  }) {
    final backendServers = normalizeBackendIceServers(backendRawIceServers);
    final envServers = buildEnvIceServers(
      stunUrls: stunUrls,
      turnUrls: turnUrls,
      turnUsername: turnUsername,
      turnCredential: turnCredential,
    );

    final seenUrls = <String>{};
    final combined = <Map<String, dynamic>>[];

    void addAllUnique(List<Map<String, dynamic>> source) {
      for (final entry in source) {
        final rawUrls = entry['urls'];
        final urls = rawUrls is List
            ? rawUrls.whereType<String>().toList()
            : [rawUrls.toString()];
        final unseen = urls.where((u) => seenUrls.add(u.toLowerCase())).toList();
        if (unseen.isEmpty) continue;
        combined.add({
          'urls': unseen.length == 1 ? unseen.first : unseen,
          if (entry.containsKey('username')) 'username': entry['username'],
          if (entry.containsKey('credential')) 'credential': entry['credential'],
        });
      }
    }

    addAllUnique(backendServers);
    addAllUnique(envServers);
    return combined;
  }

  /// Evaluates an effective ICE server list and returns sanitized diagnostics.
  static IceConfigurationAssessment assess(
    List<Map<String, dynamic>> iceServers,
  ) {
    var stunCount = 0;
    var turnCount = 0;

    for (final entry in iceServers) {
      final rawUrls = entry['urls'];
      final urls = rawUrls is List
          ? rawUrls.whereType<String>()
          : (rawUrls is String ? [rawUrls] : const <String>[]);
      for (final url in urls) {
        final lower = url.toLowerCase();
        if (lower.startsWith('turn:') || lower.startsWith('turns:')) {
          final user = entry['username']?.toString().trim() ?? '';
          final cred = entry['credential']?.toString().trim() ?? '';
          if (user.isNotEmpty && cred.isNotEmpty) {
            turnCount += 1;
          }
        } else if (lower.startsWith('stun:') || lower.startsWith('stuns:')) {
          stunCount += 1;
        }
      }
    }

    final hasStun = stunCount > 0;
    final hasTurn = turnCount > 0;
    final warnings = <String>[];

    if (!hasStun && !hasTurn) {
      warnings.add(
        'WARNING: No STUN or TURN ICE servers are configured. WebRTC NAT traversal and relay connectivity are not guaranteed.',
      );
    } else if (!hasTurn) {
      warnings.add(
        'WARNING: No TURN relay server is configured (STUN only). WebRTC connectivity behind symmetric NAT or cellular CGNAT is not guaranteed.',
      );
    }

    final summary =
        'WebRTC ICE configuration: $stunCount STUN server(s), $turnCount TURN server(s)';
    return IceConfigurationAssessment(
      stunCount: stunCount,
      turnCount: turnCount,
      hasStun: hasStun,
      hasTurn: hasTurn,
      warnings: List<String>.unmodifiable(warnings),
      summary: summary,
    );
  }

  /// Validates and assesses only the local build-time `--dart-define` ICE config.
  static IceConfigurationAssessment assessBuildEnvironment() {
    final envServers = buildEnvIceServers();
    return assess(envServers);
  }
}

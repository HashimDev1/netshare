import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'public_data_fetch_executor.dart';
import 'secure_routing_protocol.dart';
import 'vpn_service.dart';

class SslProbeCertificate {
  final String subject;
  final String issuer;
  final DateTime startValidity;
  final DateTime endValidity;
  final Uint8List derBytes;

  final List<String> subjectAltNames;
  final bool? isSelfSigned;

  const SslProbeCertificate({
    required this.subject,
    required this.issuer,
    required this.startValidity,
    required this.endValidity,
    required this.derBytes,
    this.subjectAltNames = const [],
    this.isSelfSigned,
  });

  factory SslProbeCertificate.fromX509(X509Certificate cert) {
    final subj = cert.subject.isEmpty ? 'Unknown' : cert.subject;
    final iss = cert.issuer.isEmpty ? 'Unknown' : cert.issuer;
    return SslProbeCertificate(
      subject: subj,
      issuer: iss,
      startValidity: cert.startValidity.toUtc(),
      endValidity: cert.endValidity.toUtc(),
      derBytes: cert.der,
      subjectAltNames: extractSanDnsNames(cert.der),
      isSelfSigned: subj != 'Unknown' && subj == iss,
    );
  }
}

class SslProbeOutcome {
  final bool trusted;
  final String? trustError;
  final SslProbeCertificate certificate;
  final String tlsProtocol;
  final int tlsHandshakeMs;

  const SslProbeOutcome({
    required this.trusted,
    required this.trustError,
    required this.certificate,
    required this.tlsProtocol,
    required this.tlsHandshakeMs,
  });
}

abstract class TlsProbeTransport {
  Future<SslProbeOutcome> inspect(
    Uri uri,
    InternetAddress pinnedIp,
    Duration timeout,
    PublicFetchCancellation cancellation,
  );
}

class AndroidTlsProbeTransport implements TlsProbeTransport {
  @override
  Future<SslProbeOutcome> inspect(
    Uri uri,
    InternetAddress pinnedIp,
    Duration timeout,
    PublicFetchCancellation cancellation,
  ) async {
    cancellation.check();
    final port = uri.hasPort ? uri.port : 443;
    if (uri.scheme != 'https' || port != 443) {
      throw const PublicFetchFailure('SSL check requires HTTPS on port 443');
    }
    final stopwatch = Stopwatch()..start();
    final socketTask = await Socket.startConnect(pinnedIp, port);
    cancellation.attach(socketTask.cancel);
    final rawSocket = await socketTask.socket.timeout(timeout);
    cancellation.attach(rawSocket.destroy);

    X509Certificate? badCert;
    SecureSocket? secureSocket;
    try {
      secureSocket = await SecureSocket.secure(
        rawSocket,
        host: uri.host,
        onBadCertificate: (X509Certificate cert) {
          badCert = cert;
          // Fail closed on untrusted certificates after capturing peer cert evidence.
          return false;
        },
      ).timeout(timeout);
      stopwatch.stop();
      final peer = secureSocket.peerCertificate;
      if (peer == null) {
        throw const PublicFetchFailure('Peer presented no TLS certificate');
      }
      final protocol = secureSocket.selectedProtocol;
      return SslProbeOutcome(
        trusted: true,
        trustError: null,
        certificate: SslProbeCertificate.fromX509(peer),
        tlsProtocol: (protocol == null || protocol.isEmpty) ? 'TLS' : protocol,
        tlsHandshakeMs: stopwatch.elapsedMilliseconds,
      );
    } on HandshakeException catch (error) {
      stopwatch.stop();
      if (badCert != null) {
        return SslProbeOutcome(
          trusted: false,
          trustError: _buildTrustError(error.message, error.osError?.message, badCert!, uri.host),
          certificate: SslProbeCertificate.fromX509(badCert!),
          tlsProtocol: 'TLS',
          tlsHandshakeMs: stopwatch.elapsedMilliseconds,
        );
      }
      final detail = error.osError?.message;
      throw PublicFetchFailure(
        detail != null && detail.isNotEmpty
            ? 'TLS handshake failed: ${error.message} ($detail)'
            : 'TLS handshake failed: ${error.message}',
      );
    } on TlsException catch (error) {
      stopwatch.stop();
      if (badCert != null) {
        return SslProbeOutcome(
          trusted: false,
          trustError: _buildTrustError(error.message, error.osError?.message, badCert!, uri.host),
          certificate: SslProbeCertificate.fromX509(badCert!),
          tlsProtocol: 'TLS',
          tlsHandshakeMs: stopwatch.elapsedMilliseconds,
        );
      }
      final detail = error.osError?.message;
      throw PublicFetchFailure(
        detail != null && detail.isNotEmpty
            ? 'TLS error: ${error.message} ($detail)'
            : 'TLS error: ${error.message}',
      );
    } finally {
      try {
        await secureSocket?.close();
      } catch (_) {}
      try {
        rawSocket.destroy();
      } catch (_) {}
    }
  }
}

class SslCheckResult {
  final bool success;
  final String finalUrl;
  final String hostname;
  final int port;
  final bool trusted;
  final String? trustError;
  final String? subject;
  final String? issuer;
  final String? fingerprintSha256;
  final DateTime? validFrom;
  final DateTime? validTo;
  final int? daysRemaining;
  final String? tlsProtocol;
  final int? tlsHandshakeMs;
  final List<String> subjectAltNames;
  final bool? hostnameMatch;
  final bool? chainTrusted;
  final bool? isSelfSigned;
  final String? failureCategory;
  final int totalTimeMs;
  final double downloadMB;
  final double uploadMB;
  final Map<String, dynamic>? tunForwarding;
  final String? error;
  final DateTime executedAt;

  const SslCheckResult({
    required this.success,
    required this.finalUrl,
    required this.hostname,
    required this.port,
    required this.trusted,
    required this.trustError,
    required this.subject,
    required this.issuer,
    required this.fingerprintSha256,
    required this.validFrom,
    required this.validTo,
    required this.daysRemaining,
    required this.tlsProtocol,
    required this.tlsHandshakeMs,
    this.subjectAltNames = const [],
    this.hostnameMatch,
    this.chainTrusted,
    this.isSelfSigned,
    this.failureCategory,
    required this.totalTimeMs,
    required this.downloadMB,
    required this.uploadMB,
    required this.tunForwarding,
    required this.error,
    required this.executedAt,
  });

  Map<String, dynamic> toPayload({
    required String taskId,
    required String sessionId,
    required String nodeId,
    required String targetRegion,
  }) => {
    'contractVersion': SslCheckAuthorization.version,
    'serviceType': SslCheckAuthorization.serviceType,
    'taskId': taskId,
    'routingSessionId': sessionId,
    'nodeId': nodeId,
    'executedAt': executedAt.toUtc().toIso8601String(),
    'success': success,
    'successRate': success ? 100 : 0,
    'statusCode': (success && trusted) ? 200 : 0,
    'latencyMs': totalTimeMs,
    'bandwidthUsedMB': downloadMB,
    'uploadBandwidthMB': uploadMB,
    'packetLoss': null,
    'targetRegion': targetRegion,
    'resultData': {
      'schemaVersion': SslCheckAuthorization.version,
      'finalUrl': finalUrl,
      'hostname': hostname,
      'port': port,
      'trusted': trusted,
      'trustError': trustError,
      'subject': subject,
      'issuer': issuer,
      'fingerprintSha256': fingerprintSha256,
      'validFrom': validFrom?.toUtc().toIso8601String(),
      'validTo': validTo?.toUtc().toIso8601String(),
      'daysRemaining': daysRemaining,
      'tlsProtocol': tlsProtocol,
      'tlsHandshakeMs': tlsHandshakeMs,
      if (subjectAltNames.isNotEmpty) 'subjectAltNames': subjectAltNames,
      'hostnameMatch': ?hostnameMatch,
      'chainTrusted': ?chainTrusted,
      'isSelfSigned': ?isSelfSigned,
      'failureCategory': ?failureCategory,
      'totalTimeMs': totalTimeMs,
      if (tunForwarding != null) 'tunForwarding': tunForwarding,
      'error': error,
    },
  };
}

class SslCheckExecutor {
  final PublicDnsLookup dnsLookup;
  final PublicFetchVpn vpn;
  final TlsProbeTransport transport;

  SslCheckExecutor({
    PublicDnsLookup? dnsLookup,
    PublicFetchVpn? vpn,
    TlsProbeTransport? transport,
  }) : dnsLookup = dnsLookup ?? InternetAddress.lookup,
       vpn = vpn ?? AndroidPublicFetchVpn(),
       transport = transport ?? AndroidTlsProbeTransport();

  Future<SslCheckResult> execute(
    AuthorizedTaskRequest task, {
    required String nodeId,
    required List<String> installedIps,
    required PublicFetchCancellation cancellation,
  }) async {
    final timer = Stopwatch()..start();
    final uri = Uri.parse(task.targetUrl);
    final deadline = Timer(
      Duration(milliseconds: task.timeoutMs),
      cancellation.cancel,
    );
    Future<T> beforeDeadline<T>(Future<T> operation) async {
      final remaining = task.timeoutMs - timer.elapsedMilliseconds;
      if (remaining <= 0) throw TimeoutException('Task deadline exceeded');
      final value = await operation.timeout(Duration(milliseconds: remaining));
      cancellation.check();
      return value;
    }

    StreamSubscription<VpnState>? vpnEvents;
    SslCheckResult failure(String message, {String category = 'unreachable'}) {
      final elapsed = timer.elapsedMilliseconds.clamp(0, 300000);
      final lower = message.toLowerCase();
      final resolvedCat = lower.contains('tls') || lower.contains('handshake')
          ? 'tls_handshake_failure'
          : lower.contains('dns')
          ? 'dns_failure'
          : lower.contains('timed out') || lower.contains('timeout')
          ? 'timeout'
          : category;
      return SslCheckResult(
        success: false,
        finalUrl: uri.toString(),
        hostname: task.authorizedHost,
        port: 443,
        trusted: false,
        trustError: null,
        subject: null,
        issuer: null,
        fingerprintSha256: null,
        validFrom: null,
        validTo: null,
        daysRemaining: null,
        tlsProtocol: null,
        tlsHandshakeMs: null,
        failureCategory: resolvedCat,
        totalTimeMs: elapsed,
        downloadMB: 0,
        uploadMB: 0,
        tunForwarding: null,
        error: _sanitize(message),
        executedAt: DateTime.now().toUtc(),
      );
    }

    try {
      if (task.serviceType != SslCheckAuthorization.serviceType ||
          task.sslCheck == null ||
          nodeId.isEmpty ||
          task.executionLimit != 1 ||
          task.authorizedMethod != 'GET' ||
          task.authorizedPort != 443 ||
          task.routingSessionId != task.sslCheck!.routingSessionId) {
        throw const PublicFetchFailure('Invalid SSL check task binding');
      }
      if (installedIps.isEmpty ||
          !await beforeDeadline(vpn.ready(task.routingSessionId))) {
        throw const PublicFetchFailure('Authorized TUN route is unavailable');
      }
      vpnEvents = vpn.states.listen((state) {
        if (state != VpnState.connected) cancellation.cancel();
      }, onError: (_) => cancellation.cancel());

      final before = await beforeDeadline(vpn.metrics());
      if (!_activeMetrics(before, task.routingSessionId)) {
        throw const PublicFetchFailure('TUN session binding is unavailable');
      }

      final dnsRemaining = task.timeoutMs - timer.elapsedMilliseconds;
      if (dnsRemaining <= 0) {
        throw const PublicFetchFailure('Task deadline exceeded');
      }
      final helper = PublicDataFetchExecutor(dnsLookup: dnsLookup, vpn: vpn);
      final ips = await helper.resolveRouteIps(
        uri,
        authorizedHost: task.authorizedHost,
        authorizedPort: task.authorizedPort,
        timeout: Duration(milliseconds: dnsRemaining),
      );
      final eligibleIps = ips
          .where((ip) => installedIps.contains(ip.address))
          .toList(growable: false);
      if (eligibleIps.isEmpty) {
        throw const PublicFetchFailure('DNS changed outside installed TUN routes');
      }
      if (!await beforeDeadline(vpn.ready(task.routingSessionId))) {
        throw const PublicFetchFailure('Authorized TUN route was interrupted');
      }

      final remaining = task.timeoutMs - timer.elapsedMilliseconds;
      if (remaining <= 0) {
        throw const PublicFetchFailure('Task deadline exceeded');
      }
      dynamic outcome;
      Object? lastProbeError;
      for (final targetIp in eligibleIps) {
        final hopRemaining = task.timeoutMs - timer.elapsedMilliseconds;
        if (hopRemaining <= 0) break;
        try {
          outcome = await beforeDeadline(
            transport.inspect(
              uri,
              targetIp,
              Duration(milliseconds: hopRemaining),
              cancellation,
            ),
          );
          break;
        } catch (err) {
          lastProbeError = err;
          if (cancellation.isCancelled) rethrow;
        }
      }
      if (outcome == null) {
        if (lastProbeError != null) Error.throwWithStackTrace(lastProbeError, StackTrace.current);
        throw const PublicFetchFailure('Task deadline exceeded');
      }
      final after = await vpn.metrics().catchError((_) => <String, dynamic>{});
      final nowUtc = DateTime.now().toUtc();
      final int totalMs = timer.elapsedMilliseconds.clamp(outcome.tlsHandshakeMs, 300000).toInt();
      final int handshakeMs = outcome.tlsHandshakeMs.clamp(0, totalMs).toInt();
      final fingerprint = sha256Hex(outcome.certificate.derBytes);
      final daysRemaining = outcome.certificate.endValidity.difference(nowUtc).inDays;

      int? delta(String key) {
        final b = before[key];
        final a = after[key];
        if (b is int && a is int && a >= b) return a - b;
        return null;
      }

      final bytesInDelta = delta('bytesIn');
      final bytesOutDelta = delta('bytesOut');
      final packetsInDelta = delta('packetsIn');
      final packetsOutDelta = delta('packetsOut');
      final uploadMB = (bytesInDelta ?? 0) / (1024 * 1024);
      final downloadMB = (bytesOutDelta ?? 0) / (1024 * 1024);
      final afterActive = _activeMetrics(after, task.routingSessionId);
      final passthrough =
          _isPassthroughMetrics(before) &&
          _isPassthroughMetrics(after) &&
          before['executionMode'] == after['executionMode'];
      if (!passthrough &&
          (_isPassthroughMetrics(before) || _isPassthroughMetrics(after))) {
        throw const PublicFetchFailure('TUN session binding changed');
      }
      final tunConfirmed =
          !passthrough &&
          afterActive &&
          ((bytesInDelta ?? 0) > 0 ||
              (bytesOutDelta ?? 0) > 0 ||
              (packetsInDelta ?? 0) > 0 ||
              (packetsOutDelta ?? 0) > 0);

      final sans = List<String>.from(outcome.certificate.subjectAltNames ?? const []);
      final trustErrStr = (outcome.trustError ?? '').toLowerCase();
      final hostnameMismatchErr = RegExp(
        r'hostname|mismatch|subject.*name|peer.*name',
        caseSensitive: false,
      ).hasMatch(trustErrStr);
      final hostnameMatch = outcome.trusted
          ? true
          : (hostnameMismatchErr
                ? false
                : (sans.isNotEmpty
                      ? sans.any((s) => _matchesSan(task.authorizedHost, s))
                      : null));
      final chainTrusted = outcome.trusted
          ? true
          : !RegExp(
              r'untrusted|self.?signed|unable to get local issuer|unknown.?ca|authority',
              caseSensitive: false,
            ).hasMatch(trustErrStr)
          ? (hostnameMismatchErr ? true : false)
          : false;
      final isSelfSigned =
          outcome.certificate.isSelfSigned == true ||
          trustErrStr.contains('self-signed') ||
          trustErrStr.contains('self signed');

      return SslCheckResult(
        success: true,
        finalUrl: uri.toString(),
        hostname: task.authorizedHost,
        port: 443,
        trusted: outcome.trusted,
        trustError: outcome.trustError,
        subject: outcome.certificate.subject,
        issuer: outcome.certificate.issuer,
        fingerprintSha256: fingerprint,
        validFrom: outcome.certificate.startValidity,
        validTo: outcome.certificate.endValidity,
        daysRemaining: daysRemaining,
        tlsProtocol: outcome.tlsProtocol,
        tlsHandshakeMs: handshakeMs,
        subjectAltNames: sans,
        hostnameMatch: hostnameMatch,
        chainTrusted: chainTrusted,
        isSelfSigned: isSelfSigned,
        totalTimeMs: totalMs,
        downloadMB: downloadMB,
        uploadMB: uploadMB,
        tunForwarding: {
          'active': passthrough ? false : afterActive,
          'confirmed': tunConfirmed,
          if (passthrough)
            'executionMode': after['executionMode']?.toString() ?? 'direct',
          'bytesInDelta': bytesInDelta,
          'bytesOutDelta': bytesOutDelta,
          'packetsInDelta': packetsInDelta,
          'packetsOutDelta': packetsOutDelta,
        },
        error: null,
        executedAt: nowUtc,
      );
    } on TimeoutException {
      return failure('SSL certificate probe timed out');
    } on PublicFetchFailure catch (e) {
      return failure(e.message);
    } catch (e) {
      return failure(e.toString());
    } finally {
      deadline.cancel();
      await vpnEvents?.cancel();
      timer.stop();
    }
  }

  static bool _isPassthroughMetrics(Map<String, dynamic> values) {
    final mode = values['executionMode']?.toString();
    return mode == 'direct' || mode == 'external_vpn_passthrough';
  }

  static bool _activeMetrics(Map<String, dynamic> values, String sessionId) =>
      ((values['state'] == 'connected' || values['active'] == true) &&
          values['routingSessionId'] == sessionId) ||
      _isPassthroughMetrics(values);
}

String _buildTrustError(
  String message,
  String? osMessage,
  X509Certificate cert,
  String host,
) {
  final now = DateTime.now().toUtc();
  final combined = [message, if (osMessage != null && osMessage.trim().isNotEmpty) osMessage]
      .join(' ')
      .trim();
  final tags = <String>[];
  if (cert.endValidity.toUtc().isBefore(now)) {
    tags.add('Certificate expired on ${cert.endValidity.toUtc().toIso8601String()}');
  } else if (cert.startValidity.toUtc().isAfter(now)) {
    tags.add('Certificate not yet valid until ${cert.startValidity.toUtc().toIso8601String()}');
  }
  if (RegExp(r'hostname|mismatch|subject.*name|peer.*name|ip.*match', caseSensitive: false)
      .hasMatch(combined)) {
    tags.add('Certificate hostname mismatch for $host');
  } else if (RegExp(r'self.?signed|unable to get local issuer|unknown.?ca|authority', caseSensitive: false)
      .hasMatch(combined)) {
    tags.add('Certificate chain untrusted or self-signed');
  }
  final prefix = tags.isNotEmpty ? '${tags.join('; ')} — ' : '';
  return _sanitize('$prefix$combined');
}

String _sanitize(String value) {
  final stripped = value
      .replaceAll(
        RegExp(
          r'([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+',
          caseSensitive: false,
        ),
        r'$1[redacted]',
      )
      .replaceAll(
        RegExp(r'\bBearer\s+[^\s,;]+', caseSensitive: false),
        'Bearer [redacted]',
      );
  return stripped.length > 500 ? stripped.substring(0, 500) : stripped;
}

/// Extract Subject Alternative Name (SAN) DNS entries from an X.509 DER byte buffer
/// (OID 2.5.29.17 = [0x55, 0x1D, 0x11], tag [2] dNSName = 0x82) without external packages.
List<String> extractSanDnsNames(Uint8List derBytes) {
  if (derBytes.length < 16) return const [];
  const sanOid = [0x06, 0x03, 0x55, 0x1d, 0x11];
  for (var i = 0; i <= derBytes.length - sanOid.length - 4; i++) {
    var matched = true;
    for (var j = 0; j < sanOid.length; j++) {
      if (derBytes[i + j] != sanOid[j]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    var cursor = i + sanOid.length;
    // Skip optional BOOLEAN critical flag (0x01 0x01 0xFF/0x00)
    if (cursor + 3 <= derBytes.length && derBytes[cursor] == 0x01 && derBytes[cursor + 1] == 0x01) {
      cursor += 3;
    }
    if (cursor >= derBytes.length || derBytes[cursor] != 0x04) continue; // OCTET STRING wrapper
    cursor += 1;
    final outerLen = _readDerLength(derBytes, cursor);
    if (outerLen == null) continue;
    cursor = outerLen.$2;
    final outerEnd = (cursor + outerLen.$1).clamp(0, derBytes.length);
    if (cursor >= outerEnd || derBytes[cursor] != 0x30) continue; // GeneralNames SEQUENCE
    cursor += 1;
    final seqLen = _readDerLength(derBytes, cursor);
    if (seqLen == null) continue;
    cursor = seqLen.$2;
    final seqEnd = (cursor + seqLen.$1).clamp(0, outerEnd);
    final results = <String>[];
    while (cursor + 2 <= seqEnd) {
      final tag = derBytes[cursor];
      final itemLen = _readDerLength(derBytes, cursor + 1);
      if (itemLen == null) break;
      final valStart = itemLen.$2;
      final valEnd = valStart + itemLen.$1;
      if (valEnd > seqEnd) break;
      if (tag == 0x82 && itemLen.$1 > 0 && itemLen.$1 <= 253) {
        final dnsName = String.fromCharCodes(derBytes.sublist(valStart, valEnd)).trim().toLowerCase();
        if (RegExp(r'^[a-z0-9*._-]+$').hasMatch(dnsName) && !results.contains(dnsName)) {
          results.add(dnsName);
          if (results.length >= 50) break;
        }
      }
      cursor = valEnd;
    }
    if (results.isNotEmpty) return results;
  }
  return const [];
}

(int, int)? _readDerLength(Uint8List bytes, int offset) {
  if (offset >= bytes.length) return null;
  final first = bytes[offset];
  if ((first & 0x80) == 0) return (first, offset + 1);
  final numBytes = first & 0x7f;
  if (numBytes < 1 || numBytes > 4 || offset + 1 + numBytes > bytes.length) return null;
  var len = 0;
  for (var i = 0; i < numBytes; i++) {
    len = (len << 8) | bytes[offset + 1 + i];
  }
  return (len, offset + 1 + numBytes);
}

bool _matchesSan(String host, String pattern) {
  final h = host.toLowerCase();
  final p = pattern.toLowerCase();
  if (h == p) return true;
  if (p.startsWith('*.')) {
    final suffix = p.substring(1); // '.example.com'
    if (h.endsWith(suffix)) {
      final prefix = h.substring(0, h.length - suffix.length);
      return prefix.isNotEmpty && !prefix.contains('.');
    }
  }
  return false;
}

/// Pure FIPS 180-4 SHA-256 digest in lowercase hex so certificate fingerprints
/// require no external package dependency.
String sha256Hex(List<int> data) {
  const k = <int>[
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  final h = <int>[
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  final bitLen = data.length * 8;
  final padded = <int>[...data, 0x80];
  while ((padded.length % 64) != 56) {
    padded.add(0);
  }
  for (var shift = 56; shift >= 0; shift -= 8) {
    padded.add((bitLen >> shift) & 0xff);
  }

  final w = List<int>.filled(64, 0);
  int rotr(int x, int n) => ((x & 0xffffffff) >> n) | ((x << (32 - n)) & 0xffffffff);

  for (var offset = 0; offset < padded.length; offset += 64) {
    for (var i = 0; i < 16; i++) {
      final idx = offset + i * 4;
      w[i] = ((padded[idx] << 24) |
              (padded[idx + 1] << 16) |
              (padded[idx + 2] << 8) |
              padded[idx + 3]) &
          0xffffffff;
    }
    for (var i = 16; i < 64; i++) {
      final s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ ((w[i - 15] & 0xffffffff) >> 3);
      final s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ ((w[i - 2] & 0xffffffff) >> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) & 0xffffffff;
    }
    var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (var i = 0; i < 64; i++) {
      final s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      final ch = (e & f) ^ ((~e) & g);
      final temp1 = (hh + s1 + ch + k[i] + w[i]) & 0xffffffff;
      final s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      final maj = (a & b) ^ (a & c) ^ (b & c);
      final temp2 = (s0 + maj) & 0xffffffff;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) & 0xffffffff;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) & 0xffffffff;
    }
    h[0] = (h[0] + a) & 0xffffffff;
    h[1] = (h[1] + b) & 0xffffffff;
    h[2] = (h[2] + c) & 0xffffffff;
    h[3] = (h[3] + d) & 0xffffffff;
    h[4] = (h[4] + e) & 0xffffffff;
    h[5] = (h[5] + f) & 0xffffffff;
    h[6] = (h[6] + g) & 0xffffffff;
    h[7] = (h[7] + hh) & 0xffffffff;
  }
  return h.map((word) => word.toRadixString(16).padLeft(8, '0')).join();
}

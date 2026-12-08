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

  const SslProbeCertificate({
    required this.subject,
    required this.issuer,
    required this.startValidity,
    required this.endValidity,
    required this.derBytes,
  });

  factory SslProbeCertificate.fromX509(X509Certificate cert) => SslProbeCertificate(
    subject: cert.subject.isEmpty ? 'Unknown' : cert.subject,
    issuer: cert.issuer.isEmpty ? 'Unknown' : cert.issuer,
    startValidity: cert.startValidity.toUtc(),
    endValidity: cert.endValidity.toUtc(),
    derBytes: cert.der,
  );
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
    SslCheckResult failure(String message) {
      final elapsed = timer.elapsedMilliseconds.clamp(0, 300000);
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

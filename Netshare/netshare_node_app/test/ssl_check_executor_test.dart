import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/services/public_data_fetch_executor.dart';
import 'package:netshare_node_app/services/secure_routing_protocol.dart';
import 'package:netshare_node_app/services/ssl_check_executor.dart';
import 'package:netshare_node_app/services/vpn_service.dart';

const _sessionId = 'route-ssl-1';
const _taskId = 'task-ssl-1';
const _target = 'https://example.com';
final _publicIp = InternetAddress('93.184.216.34');

AuthorizedTaskRequest sslTask({
  Map<String, dynamic> changes = const {},
  Map<String, dynamic>? contract,
}) {
  final inner =
      contract ??
      {
        'contractVersion': 1,
        'serviceType': 'SSL_CERTIFICATE_CHECK',
        'taskId': _taskId,
        'routingSessionId': _sessionId,
        'targetUrl': _target,
        'hostname': 'example.com',
        'port': 443,
        'method': 'GET',
        'credentials': 'omit',
      };
  final payload = <String, dynamic>{
    'taskId': _taskId,
    'routingSessionId': _sessionId,
    'targetUrl': _target,
    'authorizedHost': 'example.com',
    'authorizedPort': 443,
    'authorizedMethod': 'GET',
    'serviceType': 'SSL_CERTIFICATE_CHECK',
    'targetRegion': 'Pakistan',
    'executionLimit': 1,
    'timeoutMs': 15000,
    'issuedAt': DateTime.now().toUtc().toIso8601String(),
    'sslCheck': inner,
    ...changes,
  };
  return AuthorizedTaskRequest.fromMessage(
    SecureRoutingProtocol().build(_sessionId, 'task_request', payload),
  );
}

class _FakeVpn implements PublicFetchVpn {
  bool isReady = true;
  String activeSession = _sessionId;
  int calls = 0;

  @override
  Stream<VpnState> get states => const Stream<VpnState>.empty();

  @override
  Future<bool> ready(String sessionId) async =>
      isReady && sessionId == activeSession;

  @override
  Future<Map<String, dynamic>> metrics() async {
    calls += 1;
    return calls == 1
        ? {
            'state': isReady ? 'connected' : 'disconnected',
            'routingSessionId': activeSession,
            'bytesIn': 1000,
            'bytesOut': 500,
            'packetsIn': 2,
            'packetsOut': 2,
          }
        : {
            'state': isReady ? 'connected' : 'disconnected',
            'routingSessionId': activeSession,
            'bytesIn': 4200,
            'bytesOut': 1200,
            'packetsIn': 8,
            'packetsOut': 6,
          };
  }
}

class _FakeTlsTransport implements TlsProbeTransport {
  bool called = false;
  late SslProbeOutcome outcome;

  @override
  Future<SslProbeOutcome> inspect(
    Uri uri,
    InternetAddress pinnedIp,
    Duration timeout,
    PublicFetchCancellation cancellation,
  ) async {
    called = true;
    return outcome;
  }
}

void main() {
  test('pure Dart sha256Hex matches standard FIPS 180-4 test vectors', () {
    expect(
      sha256Hex(const <int>[]),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(
      sha256Hex('abc'.codeUnits),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  test('AuthorizedTaskRequest accepts exact SSL_CERTIFICATE_CHECK v1 contract and rejects tampered fields', () {
    final valid = sslTask();
    expect(valid.serviceType, 'SSL_CERTIFICATE_CHECK');
    expect(valid.sslCheck?.hostname, 'example.com');

    expect(
      () => sslTask(changes: {'executionLimit': 2}),
      throwsFormatException,
    );
    expect(
      () => sslTask(changes: {'authorizedPort': 8443}),
      throwsFormatException,
    );
  });

  test('SslCheckExecutor fails closed before network probing when TUN is unavailable or DNS mismatches', () async {
    final transport = _FakeTlsTransport();
    final vpn = _FakeVpn()..isReady = false;
    final executor = SslCheckExecutor(
      dnsLookup: (_) async => [_publicIp],
      vpn: vpn,
      transport: transport,
    );
    final blocked = await executor.execute(
      sslTask(),
      nodeId: 'node-1',
      installedIps: [_publicIp.address],
      cancellation: PublicFetchCancellation(),
    );
    expect(blocked.success, false);
    expect(transport.called, false);

    // Private DNS rejection
    vpn.isReady = true;
    final ssrfExecutor = SslCheckExecutor(
      dnsLookup: (_) async => [InternetAddress('127.0.0.1')],
      vpn: vpn,
      transport: transport,
    );
    final ssrfResult = await ssrfExecutor.execute(
      sslTask(),
      nodeId: 'node-1',
      installedIps: [_publicIp.address],
      cancellation: PublicFetchCancellation(),
    );
    expect(ssrfResult.success, false);
    expect(transport.called, false);
  });

  test('SslCheckExecutor captures X.509 metadata, real SHA-256 fingerprint, and TUN deltas', () async {
    final now = DateTime.now().toUtc();
    final der = Uint8List.fromList('mock-x509-der-certificate'.codeUnits);
    final transport = _FakeTlsTransport()
      ..outcome = SslProbeOutcome(
        trusted: true,
        trustError: null,
        certificate: SslProbeCertificate(
          subject: 'CN=example.com',
          issuer: 'CN=DigiCert Global G2 TLS RSA SHA256 2020 CA1',
          startValidity: now.subtract(const Duration(days: 10)),
          endValidity: now.add(const Duration(days: 60)),
          derBytes: der,
        ),
        tlsProtocol: 'TLSv1.3',
        tlsHandshakeMs: 42,
      );

    final executor = SslCheckExecutor(
      dnsLookup: (_) async => [_publicIp],
      vpn: _FakeVpn(),
      transport: transport,
    );
    final result = await executor.execute(
      sslTask(),
      nodeId: 'node-1',
      installedIps: [_publicIp.address],
      cancellation: PublicFetchCancellation(),
    );
    expect(transport.called, true);
    expect(result.success, true);
    expect(result.trusted, true);
    expect(result.fingerprintSha256, sha256Hex(der));
    expect(result.issuer, contains('DigiCert'));
    expect(result.tlsProtocol, 'TLSv1.3');
    expect(result.tunForwarding?['confirmed'], true);
    expect(result.tunForwarding?['bytesInDelta'], 3200);

    final payload = result.toPayload(
      taskId: _taskId,
      sessionId: _sessionId,
      nodeId: 'node-1',
      targetRegion: 'Pakistan',
    );
    expect(payload['statusCode'], 200);
    expect(payload['resultData']['fingerprintSha256'], sha256Hex(der));
  });

  test('SslCheckExecutor supports direct passthrough mode without TUN binding', () async {
    final now = DateTime.now().toUtc();
    final der = Uint8List.fromList('passthrough-cert'.codeUnits);
    final transport = _FakeTlsTransport()
      ..outcome = SslProbeOutcome(
        trusted: true,
        trustError: null,
        certificate: SslProbeCertificate(
          subject: 'CN=example.com',
          issuer: 'CN=Test CA',
          startValidity: now.subtract(const Duration(days: 5)),
          endValidity: now.add(const Duration(days: 30)),
          derBytes: der,
        ),
        tlsProtocol: 'TLSv1.3',
        tlsHandshakeMs: 31,
      );

    final executor = SslCheckExecutor(
      dnsLookup: (_) async => [_publicIp],
      vpn: _PassthroughSslFakeVpn(),
      transport: transport,
    );
    final result = await executor.execute(
      sslTask(),
      nodeId: 'node-1',
      installedIps: [_publicIp.address],
      cancellation: PublicFetchCancellation(),
    );
    expect(result.success, true, reason: result.error);
    expect(result.trusted, true);
    expect(result.tunForwarding?['active'], false);
    expect(result.tunForwarding?['confirmed'], false);
    expect(result.tunForwarding?['executionMode'], 'direct');
  });
}

class _PassthroughSslFakeVpn extends _FakeVpn {
  @override
  Future<Map<String, dynamic>> metrics() async => const {
    'active': false,
    'confirmed': false,
    'executionMode': 'direct',
  };
}

import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'node_service.dart';

class EgressVerificationStatus {
  final bool verified;
  final String countryCode;
  final String countryName;
  final String maskedIp;
  final String deviceObservedIp;
  final String deviceObservedCountryCode;
  final String detectionMethod;
  final String networkType;
  final bool externalVpnActive;
  final DateTime? lastCheckedAt;
  final String? error;

  const EgressVerificationStatus({
    required this.verified,
    required this.countryCode,
    required this.countryName,
    required this.maskedIp,
    this.deviceObservedIp = '',
    this.deviceObservedCountryCode = 'UNKNOWN',
    required this.detectionMethod,
    required this.networkType,
    required this.externalVpnActive,
    this.lastCheckedAt,
    this.error,
  });

  factory EgressVerificationStatus.unknown({
    String networkType = 'unknown',
    bool externalVpnActive = false,
    String deviceObservedIp = '',
    String deviceObservedCountryCode = 'UNKNOWN',
    String? error,
  }) {
    return EgressVerificationStatus(
      verified: false,
      countryCode: 'UNKNOWN',
      countryName: 'Unknown',
      maskedIp: '',
      deviceObservedIp: deviceObservedIp,
      deviceObservedCountryCode: deviceObservedCountryCode,
      detectionMethod: 'none',
      networkType: networkType,
      externalVpnActive: externalVpnActive,
      lastCheckedAt: DateTime.now(),
      error: error,
    );
  }
}

/// Inspects the real outbound network egress IP used by HTTP task traffic
/// (never guessing from GPS or hardcoded strings) and validates GeoIP strictly
/// via the NetShare backend.
class EgressProbeService {
  static final ValueNotifier<EgressVerificationStatus> statusNotifier =
      ValueNotifier<EgressVerificationStatus>(
    EgressVerificationStatus.unknown(),
  );

  static Timer? _periodicTimer;
  static bool _probeInFlight = false;
  static String? _pendingReverifyReason;
  static Map<String, dynamic>? _pendingNetworkSnapshot;
  static Future<Map<String, dynamic>> Function()? networkStateReader;
  static Future<String?> Function()? outboundPublicIpFetcher;
  static Future<Map<String, dynamic>> Function()? egressEchoReader;
  static Future<Map<String, dynamic>> Function({
    String? observedPublicIp,
    required String networkType,
    required bool externalVpnActive,
  })? egressVerifier;
  static Future<Map<String, dynamic>> Function({
    required String networkType,
    required bool externalVpnActive,
    bool invalidateCountry,
  })? networkStateReporter;

  static EgressVerificationStatus get current => statusNotifier.value;

  static void startPeriodicVerification({
    Duration interval = const Duration(minutes: 3),
  }) {
    _periodicTimer?.cancel();
    _periodicTimer = Timer.periodic(interval, (_) {
      unawaited(verifyNow(reason: 'periodic_recheck'));
    });
  }

  static void stopPeriodicVerification() {
    _periodicTimer?.cancel();
    _periodicTimer = null;
  }

  static void markUnverified({
    String networkType = 'unknown',
    bool externalVpnActive = false,
    String? reason,
  }) {
    statusNotifier.value = EgressVerificationStatus.unknown(
      networkType: networkType,
      externalVpnActive: externalVpnActive,
      error: reason,
    );
  }

  /// Fetches real outbound public IP via HTTPS across the device's actual
  /// active route (Wi-Fi, Mobile Data, or External VPN).
  static Future<String?> fetchOutboundPublicIp({Duration timeout = const Duration(seconds: 6)}) async {
    if (outboundPublicIpFetcher != null) {
      return outboundPublicIpFetcher!();
    }
    final client = http.Client();
    try {
      try {
        final resp = await client
            .get(Uri.parse('https://api.ipify.org?format=json'))
            .timeout(timeout);
        if (resp.statusCode == 200) {
          final parsed = jsonDecode(resp.body);
          final ip = parsed is Map ? parsed['ip']?.toString().trim() : null;
          if (ip != null && ip.isNotEmpty) return ip;
        }
      } catch (_) {}

      final fallback = await client
          .get(Uri.parse('https://checkip.amazonaws.com'))
          .timeout(timeout);
      if (fallback.statusCode == 200) {
        final ip = fallback.body.trim();
        if (ip.isNotEmpty) return ip;
      }
      return null;
    } catch (_) {
      return null;
    } finally {
      client.close();
    }
  }

  static EgressVerificationStatus _statusFromVerifyResponse(
    Map<String, dynamic> res, {
    required String networkType,
    required bool externalVpnActive,
    required String fallbackDetectionMethod,
  }) {
    final countryCode = (res['countryCode']?.toString() ?? 'UNKNOWN')
        .trim()
        .toUpperCase();
    final countryName = res['countryName']?.toString() ?? 'Unknown';
    final countryResolved = res['countryResolved'] is bool
        ? res['countryResolved'] == true
        : (countryCode.isNotEmpty && countryCode != 'UNKNOWN');
    final verified =
        res['verified'] == true &&
        countryResolved &&
        countryCode.isNotEmpty &&
        countryCode != 'UNKNOWN';

    final String? errorMessage = verified
        ? null
        : (res['verified'] == true && !countryResolved
            ? 'Public IP observed, but country could not be resolved'
            : 'Backend saw local/private peer; device public IP kept unverified');

    return EgressVerificationStatus(
      verified: verified,
      countryCode: verified ? countryCode : 'UNKNOWN',
      countryName: verified ? countryName : 'Unknown',
      maskedIp: verified ? (res['maskedIp']?.toString() ?? '') : '',
      deviceObservedIp: res['deviceObservedIp']?.toString() ?? '',
      deviceObservedCountryCode:
          res['deviceObservedCountryCode']?.toString() ?? 'UNKNOWN',
      detectionMethod:
          res['detectionMethod']?.toString() ?? fallbackDetectionMethod,
      networkType: res['networkType']?.toString() ?? networkType,
      externalVpnActive: res['externalVpnDetected'] == true || externalVpnActive,
      lastCheckedAt: DateTime.now(),
      error: errorMessage,
    );
  }

  /// Executes egress detection against the backend:
  /// 1. Queries backend `/nodes/egress-echo` to see if the backend observes a direct public IP.
  /// 2. If backend connection is local/loopback (ADB reverse / LAN), executes an outbound
  ///    HTTPS probe from the phone's real task stack to obtain its current public egress IP,
  ///    then submits ONLY the IP to `/nodes/verify-egress` for server-side GeoIP resolution.
  static Future<EgressVerificationStatus> verifyNow({
    String reason = 'manual',
    Map<String, dynamic>? networkSnapshot,
  }) async {
    if (_probeInFlight) {
      _pendingReverifyReason = reason;
      if (networkSnapshot != null) {
        _pendingNetworkSnapshot = networkSnapshot;
      }
      return statusNotifier.value;
    }
    _probeInFlight = true;
    try {
      final net = networkSnapshot ??
          (networkStateReader != null ? await networkStateReader!() : <String, dynamic>{});
      final networkType = net['networkType']?.toString() ?? 'unknown';
      final externalVpnActive = net['externalVpnActive'] == true;

      String? observedPublicIp;
      try {
        final echo = await (egressEchoReader ?? NodeService.getEgressEcho)();
        if (echo['verified'] == true && echo['isPrivate'] == false) {
          // Server directly sees the node's real public HTTP peer IP.
          final directRes = await (egressVerifier ?? NodeService.verifyEgress)(
            networkType: networkType,
            externalVpnActive: externalVpnActive,
          );
          final updated = _statusFromVerifyResponse(
            directRes,
            networkType: networkType,
            externalVpnActive: externalVpnActive,
            fallbackDetectionMethod: 'backend_http_egress',
          );
          statusNotifier.value = updated;
          return updated;
        }
      } catch (_) {}

      // Local/loopback/ADB reverse backend path: measure real outbound task HTTP egress IP
      observedPublicIp = await fetchOutboundPublicIp();
      if (observedPublicIp == null || observedPublicIp.isEmpty) {
        final failed = EgressVerificationStatus.unknown(
          networkType: networkType,
          externalVpnActive: externalVpnActive,
          error: 'Could not reach public IP probe on $reason',
        );
        statusNotifier.value = failed;
        try {
          await (networkStateReporter ?? NodeService.reportNetworkState)(
            networkType: networkType,
            externalVpnActive: externalVpnActive,
            invalidateCountry: true,
          );
        } catch (_) {}
        return failed;
      }

      final res = await (egressVerifier ?? NodeService.verifyEgress)(
        observedPublicIp: observedPublicIp,
        networkType: networkType,
        externalVpnActive: externalVpnActive,
      );

      // Strictly respect backend's verification decision; local ADB-reverse or
      // unresolved-country probes keep verified=false and countryCode='UNKNOWN'.
      final status = _statusFromVerifyResponse(
        res,
        networkType: networkType,
        externalVpnActive: externalVpnActive,
        fallbackDetectionMethod: 'local_loopback',
      );
      statusNotifier.value = status;
      return status;
    } catch (e) {
      final errStatus = EgressVerificationStatus.unknown(
        error: e.toString(),
      );
      statusNotifier.value = errStatus;
      return errStatus;
    } finally {
      _probeInFlight = false;
      final queuedReason = _pendingReverifyReason;
      final queuedSnapshot = _pendingNetworkSnapshot;
      _pendingReverifyReason = null;
      _pendingNetworkSnapshot = null;
      if (queuedReason != null) {
        unawaited(
          verifyNow(
            reason: queuedReason,
            networkSnapshot: queuedSnapshot,
          ),
        );
      }
    }
  }
}

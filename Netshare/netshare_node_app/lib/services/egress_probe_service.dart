import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'node_service.dart';

String countryFlagFromCode(String? code) {
  final clean = (code ?? '').trim().toUpperCase();
  if (clean.length != 2 || clean == 'ZZ' || clean == 'XX') return '';
  final a = clean.codeUnitAt(0);
  final b = clean.codeUnitAt(1);
  if (a < 65 || a > 90 || b < 65 || b > 90) return '';
  return String.fromCharCodes([0x1F1E6 + (a - 65), 0x1F1E6 + (b - 65)]);
}

class EgressVerificationStatus {
  final bool verified;
  final String countryCode;
  final String countryName;
  final String flag;
  final String verificationStatus; // verified | verifying | unverified | failed
  final String egressConnectionClass; // direct | vpn | proxy | hosting | unknown
  final bool vpnRouted;
  final bool splitTunnelDetected;
  final int networkRevision;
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
    this.flag = '',
    this.verificationStatus = 'unverified',
    this.egressConnectionClass = 'unknown',
    this.vpnRouted = false,
    this.splitTunnelDetected = false,
    this.networkRevision = 0,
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
    bool vpnRouted = false,
    String verificationStatus = 'unverified',
    int networkRevision = 0,
    String deviceObservedIp = '',
    String deviceObservedCountryCode = 'UNKNOWN',
    String? error,
  }) {
    return EgressVerificationStatus(
      verified: false,
      countryCode: 'UNKNOWN',
      countryName: 'Unknown',
      flag: '',
      verificationStatus: verificationStatus,
      egressConnectionClass: 'unknown',
      vpnRouted: vpnRouted,
      splitTunnelDetected: false,
      networkRevision: networkRevision,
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
  static DateTime? _lastVerifyCompletedAt;
  static String? _lastObservedRawIp;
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

  static int _activeTaskCount = 0;

  static void beginTaskExecution() {
    _activeTaskCount += 1;
  }

  static void endTaskExecution() {
    if (_activeTaskCount > 0) _activeTaskCount -= 1;
  }

  static bool get hasActiveTask => _activeTaskCount > 0;

  static EgressVerificationStatus get current => statusNotifier.value;

  static void startPeriodicVerification({
    Duration interval = const Duration(seconds: 45),
  }) {
    _periodicTimer?.cancel();
    _periodicTimer = Timer.periodic(interval, (_) {
      if (hasActiveTask) return;
      unawaited(verifyNow(reason: 'periodic_recheck'));
    });
  }

  static void stopPeriodicVerification() {
    _periodicTimer?.cancel();
    _periodicTimer = null;
    _lastObservedRawIp = null;
  }

  static void markUnverified({
    String networkType = 'unknown',
    bool externalVpnActive = false,
    bool vpnRouted = false,
    String verificationStatus = 'unverified',
    String? reason,
  }) {
    statusNotifier.value = EgressVerificationStatus.unknown(
      networkType: networkType,
      externalVpnActive: externalVpnActive,
      vpnRouted: vpnRouted,
      verificationStatus: verificationStatus,
      networkRevision: statusNotifier.value.networkRevision + 1,
      error: reason,
    );
  }

  static void markVerifying({
    String networkType = 'unknown',
    bool externalVpnActive = false,
    bool vpnRouted = false,
    String? reason,
  }) {
    markUnverified(
      networkType: networkType,
      externalVpnActive: externalVpnActive,
      vpnRouted: vpnRouted,
      verificationStatus: 'verifying',
      reason: reason ?? 'Re-verifying exit region',
    );
  }

  /// Fetches real outbound public IPv4/IPv6 via HTTPS across the device's actual
  /// active task route (Wi-Fi, Mobile Data, or External VPN).
  static Future<String?> fetchOutboundPublicIp({Duration timeout = const Duration(seconds: 6)}) async {
    if (outboundPublicIpFetcher != null) {
      return outboundPublicIpFetcher!();
    }
    final client = http.Client();
    try {
      for (final endpoint in const [
        'https://api.ipify.org?format=json',
        'https://api64.ipify.org?format=json',
      ]) {
        try {
          final resp = await client.get(Uri.parse(endpoint)).timeout(timeout);
          if (resp.statusCode == 200) {
            final parsed = jsonDecode(resp.body);
            final ip = parsed is Map ? parsed['ip']?.toString().trim() : null;
            if (ip != null && ip.isNotEmpty) return ip;
          }
        } catch (_) {}
      }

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
    required bool vpnRouted,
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
        : (res['verificationError']?.toString() ??
            (res['verified'] == true && !countryResolved
                ? 'Public IP observed, but country could not be resolved'
                : 'Backend saw local/private peer; device public IP kept unverified'));

    final resolvedVpn = res['externalVpnDetected'] == true || externalVpnActive;
    final resolvedVpnRouted = res['vpnRouted'] is bool ? res['vpnRouted'] == true : vpnRouted;
    final connClass = res['egressConnectionClass']?.toString() ??
        (verified ? (resolvedVpn ? 'vpn' : 'direct') : 'unknown');
    final verStatus = res['verificationStatus']?.toString() ??
        (verified ? 'verified' : 'unverified');

    return EgressVerificationStatus(
      verified: verified,
      countryCode: verified ? countryCode : 'UNKNOWN',
      countryName: verified ? countryName : 'Unknown',
      flag: verified ? (res['flag']?.toString().isNotEmpty == true ? res['flag'].toString() : countryFlagFromCode(countryCode)) : '',
      verificationStatus: verStatus,
      egressConnectionClass: connClass,
      vpnRouted: resolvedVpnRouted,
      splitTunnelDetected: res['splitTunnelDetected'] == true,
      networkRevision: (res['networkRevision'] as num?)?.toInt() ?? statusNotifier.value.networkRevision,
      maskedIp: verified ? (res['maskedIp']?.toString() ?? '') : '',
      deviceObservedIp: res['deviceObservedIp']?.toString() ?? '',
      deviceObservedCountryCode:
          res['deviceObservedCountryCode']?.toString() ?? 'UNKNOWN',
      detectionMethod:
          res['detectionMethod']?.toString() ?? fallbackDetectionMethod,
      networkType: res['networkType']?.toString() ?? networkType,
      externalVpnActive: resolvedVpn,
      lastCheckedAt: DateTime.now(),
      error: errorMessage,
    );
  }

  /// Executes egress detection against the backend:
  /// 1. Queries backend `/nodes/egress-echo` to see if the backend observes a direct public IP
  ///    and obtain a single-use signed `egressChallengeToken`.
  /// 2. Always measures real outbound task HTTP IPv4/IPv6 egress to detect silent VPN IP shifts
  ///    and split-tunnel mismatches.
  /// 3. Submits ONLY observed metadata + challenge token to `/nodes/verify-egress`.
  static Future<EgressVerificationStatus> verifyNow({
    String reason = 'manual',
    Map<String, dynamic>? networkSnapshot,
  }) async {
    // Rate-limit purely periodic rechecks when verified < 15s ago.
    if (reason == 'periodic_recheck' &&
        _lastVerifyCompletedAt != null &&
        DateTime.now().difference(_lastVerifyCompletedAt!) <
            const Duration(seconds: 15) &&
        statusNotifier.value.verified) {
      return statusNotifier.value;
    }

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
      final vpnRouted = net['vpnRouted'] is bool ? net['vpnRouted'] == true : externalVpnActive;

      // Also inspect real task-path IP so silent VPN exit-IP switches trigger invalidation
      final observedPublicIp = await fetchOutboundPublicIp();
      if (observedPublicIp != null &&
          observedPublicIp.isNotEmpty &&
          _lastObservedRawIp != null &&
          _lastObservedRawIp != observedPublicIp) {
        _lastObservedRawIp = observedPublicIp;
        markVerifying(
          networkType: networkType,
          externalVpnActive: externalVpnActive,
          vpnRouted: vpnRouted,
          reason: 'Public exit IP changed; verifying new region',
        );
        try {
          if (networkStateReporter != null) {
            await networkStateReporter!(
              networkType: networkType,
              externalVpnActive: externalVpnActive,
              invalidateCountry: true,
            );
          } else {
            await NodeService.reportNetworkState(
              networkType: networkType,
              externalVpnActive: externalVpnActive,
              vpnRouted: vpnRouted,
              invalidateCountry: true,
            );
          }
        } catch (_) {}
      } else if (observedPublicIp != null && observedPublicIp.isNotEmpty) {
        _lastObservedRawIp = observedPublicIp;
      }

      String? challengeToken;
      try {
        final echo = await (egressEchoReader ?? NodeService.getEgressEcho)();
        challengeToken = echo['egressChallengeToken']?.toString();
        if (echo['verified'] == true && echo['isPrivate'] == false) {
          final directRes = egressVerifier != null
              ? await egressVerifier!(
                  observedPublicIp: observedPublicIp,
                  networkType: networkType,
                  externalVpnActive: externalVpnActive,
                )
              : await NodeService.verifyEgress(
                  observedPublicIp: observedPublicIp,
                  networkType: networkType,
                  externalVpnActive: externalVpnActive,
                  vpnRouted: vpnRouted,
                  egressChallengeToken: challengeToken,
                );
          final updated = _statusFromVerifyResponse(
            directRes,
            networkType: networkType,
            externalVpnActive: externalVpnActive,
            vpnRouted: vpnRouted,
            fallbackDetectionMethod: 'backend_http_egress',
          );
          _lastVerifyCompletedAt = DateTime.now();
          statusNotifier.value = updated;
          return updated;
        }
      } catch (_) {}

      if (observedPublicIp == null || observedPublicIp.isEmpty) {
        final failed = EgressVerificationStatus.unknown(
          networkType: networkType,
          externalVpnActive: externalVpnActive,
          vpnRouted: vpnRouted,
          verificationStatus: 'failed',
          networkRevision: statusNotifier.value.networkRevision,
          error: 'Could not reach public IP probe on $reason',
        );
        statusNotifier.value = failed;
        try {
          if (networkStateReporter != null) {
            await networkStateReporter!(
              networkType: networkType,
              externalVpnActive: externalVpnActive,
              invalidateCountry: true,
            );
          } else {
            await NodeService.reportNetworkState(
              networkType: networkType,
              externalVpnActive: externalVpnActive,
              vpnRouted: vpnRouted,
              invalidateCountry: true,
            );
          }
        } catch (_) {}
        return failed;
      }

      final res = egressVerifier != null
          ? await egressVerifier!(
              observedPublicIp: observedPublicIp,
              networkType: networkType,
              externalVpnActive: externalVpnActive,
            )
          : await NodeService.verifyEgress(
              observedPublicIp: observedPublicIp,
              networkType: networkType,
              externalVpnActive: externalVpnActive,
              vpnRouted: vpnRouted,
              egressChallengeToken: challengeToken,
            );

      final status = _statusFromVerifyResponse(
        res,
        networkType: networkType,
        externalVpnActive: externalVpnActive,
        vpnRouted: vpnRouted,
        fallbackDetectionMethod: 'local_loopback',
      );
      _lastVerifyCompletedAt = DateTime.now();
      statusNotifier.value = status;
      return status;
    } catch (e) {
      final errStatus = EgressVerificationStatus.unknown(
        verificationStatus: 'failed',
        networkRevision: statusNotifier.value.networkRevision,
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

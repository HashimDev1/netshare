import 'dart:async';
import 'dart:convert';
import 'package:flutter/services.dart';

/// Represents the status of the Android VpnService.
enum VpnState { disconnected, connecting, connected, revoked, unknown }

/// Model for the detailed VPN status returned by the bridge.
class VpnStatus {
  final VpnState state;
  final bool hasPermission;
  final String routingScope;
  final String routingSessionId;
  final bool isRunning;

  const VpnStatus({
    required this.state,
    required this.hasPermission,
    required this.routingScope,
    this.routingSessionId = '',
    required this.isRunning,
  });

  factory VpnStatus.fromMap(Map<dynamic, dynamic> map) {
    return VpnStatus(
      state: _parseState(map['status']?.toString()),
      hasPermission: map['hasPermission'] == true,
      routingScope: map['routingScope']?.toString() ?? '10.254.1.0/24',
      routingSessionId: map['routingSessionId']?.toString() ?? '',
      isRunning: map['isRunning'] == true,
    );
  }

  static VpnState _parseState(String? str) {
    switch (str?.toLowerCase()) {
      case 'connected':
        return VpnState.connected;
      case 'connecting':
        return VpnState.connecting;
      case 'revoked':
        return VpnState.revoked;
      case 'disconnected':
      case 'idle':
        return VpnState.disconnected;
      default:
        return VpnState.unknown;
    }
  }

  bool matchesConnectedSession(String sessionId) =>
      state == VpnState.connected &&
      hasPermission &&
      isRunning &&
      routingSessionId == sessionId;

  @override
  String toString() =>
      'VpnStatus(state: $state, hasPermission: $hasPermission, routingScope: $routingScope, isRunning: $isRunning)';
}

/// Event streamed from native VpnService on state changes.
class VpnEvent {
  final VpnState state;
  final String routingScope;

  const VpnEvent({required this.state, required this.routingScope});

  factory VpnEvent.fromMap(Map<dynamic, dynamic> map) {
    return VpnEvent(
      state: VpnStatus._parseState(map['state']?.toString()),
      routingScope: map['routingScope']?.toString() ?? '10.254.1.0/24',
    );
  }

  @override
  String toString() => 'VpnEvent(state: $state, routingScope: $routingScope)';
}

class BatteryOptimizationStatus {
  final bool verified;
  final bool dozeExempt;
  final bool backgroundRestricted;
  final String manufacturer;
  final String model;
  final String androidRelease;
  final int sdkInt;
  final bool batteryListIntentSupported;
  final bool appDetailsIntentSupported;
  final bool requiresOemManualCheck;

  const BatteryOptimizationStatus({
    required this.verified,
    required this.dozeExempt,
    required this.backgroundRestricted,
    this.manufacturer = '',
    this.model = '',
    this.androidRelease = '',
    this.sdkInt = 0,
    this.batteryListIntentSupported = false,
    this.appDetailsIntentSupported = false,
    this.requiresOemManualCheck = false,
  });

  factory BatteryOptimizationStatus.unverified() => const BatteryOptimizationStatus(
    verified: false,
    dozeExempt: false,
    backgroundRestricted: false,
  );

  factory BatteryOptimizationStatus.fromMap(Map<dynamic, dynamic> map) {
    return BatteryOptimizationStatus(
      verified: map['verified'] == true,
      dozeExempt: map['dozeExempt'] == true,
      backgroundRestricted: map['backgroundRestricted'] == true,
      manufacturer: map['manufacturer']?.toString() ?? '',
      model: map['model']?.toString() ?? '',
      androidRelease: map['androidRelease']?.toString() ?? '',
      sdkInt: (map['sdkInt'] is num) ? (map['sdkInt'] as num).toInt() : 0,
      batteryListIntentSupported: map['batteryListIntentSupported'] == true,
      appDetailsIntentSupported: map['appDetailsIntentSupported'] == true,
      requiresOemManualCheck: map['requiresOemManualCheck'] == true,
    );
  }

  bool get isRestrictedOrUnverified => !verified || !dozeExempt || backgroundRestricted;

  String get statusLabel {
    if (!verified) return 'Status Unverified';
    if (backgroundRestricted) return 'Background Restricted';
    if (!dozeExempt) return 'Battery Optimization Active';
    if (requiresOemManualCheck) return 'Doze Exempt (Check OEM Toggle)';
    return 'Unrestricted (Doze Exempt)';
  }
}

/// Flutter Platform-Channel Bridge for NetShare Android VpnService.
///
/// Implements SRS SI-4 and OE-5: controlled traffic forwarding through Android
/// devices without unrestricted device proxying.
class NetShareVpnBridge {
  static const MethodChannel _channel = MethodChannel('io.netshare.node/vpn');
  static const EventChannel _eventChannel = EventChannel(
    'io.netshare.node/vpn_events',
  );

  static Stream<VpnEvent>? _eventStream;

  /// Check if the app currently has Android VPN permission.
  static Future<bool> checkPermission() async {
    try {
      final bool? result = await _channel.invokeMethod<bool>('checkPermission');
      return result ?? false;
    } on PlatformException catch (_) {
      // Non-Android platforms return false
      return false;
    }
  }

  /// Request VPN permission from the user via Android system dialog.
  ///
  /// Returns `true` if granted, `false` if denied or cancelled by user.
  static Future<bool> requestPermission() async {
    try {
      final bool? result = await _channel.invokeMethod<bool>(
        'requestPermission',
      );
      return result ?? false;
    } on PlatformException catch (_) {
      return false;
    }
  }

  /// Start the NetShare VpnService with controlled routing scope.
  ///
  /// Strict security policy:
  /// - Only the designated testing subnet (default: 10.254.1.0/24) is routed.
  /// - Never routes 0.0.0.0/0 (no unrestricted proxy/VPN behavior).
  /// - Runs with foreground notification to survive background & screen lock.
  static Future<Map<String, dynamic>> startService({
    String sessionName = 'NetShareControlledRouting',
    String virtualIp = '10.254.1.2',
    String subnetRoute = '10.254.1.0',
    int prefixLength = 24,
    String? routingSessionId,
    String? authorizedHost,
    int? authorizedPort,
    String authorizedMethod = 'GET',
    List<String> authorizedIps = const [],
    Map<String, dynamic>? trafficPolicy,
  }) async {
    try {
      final Map<dynamic, dynamic>? result = await _channel
          .invokeMethod<Map<dynamic, dynamic>>('startService', {
            'sessionName': sessionName,
            'virtualIp': virtualIp,
            'subnetRoute': subnetRoute,
            'prefixLength': prefixLength,
            'routingSessionId': routingSessionId,
            'authorizedHost': authorizedHost,
            'authorizedPort': authorizedPort,
            'authorizedMethod': authorizedMethod,
            'authorizedIps': authorizedIps,
            'trafficPolicy': trafficPolicy == null
                ? null
                : jsonEncode(trafficPolicy),
          });
      return Map<String, dynamic>.from(result ?? {});
    } on PlatformException catch (e) {
      throw Exception('Failed to start VpnService: ${e.message}');
    }
  }

  /// Stop the NetShare VpnService.
  static Future<Map<String, dynamic>> stopService() async {
    try {
      final Map<dynamic, dynamic>? result = await _channel
          .invokeMethod<Map<dynamic, dynamic>>('stopService');
      return Map<String, dynamic>.from(result ?? {});
    } on PlatformException catch (e) {
      throw Exception('Failed to stop VpnService: ${e.message}');
    }
  }

  /// Get current status of the VPN service and permission state.
  static Future<VpnStatus> getStatus() async {
    try {
      final Map<dynamic, dynamic>? result = await _channel
          .invokeMethod<Map<dynamic, dynamic>>('getStatus');
      return VpnStatus.fromMap(result ?? {});
    } on PlatformException catch (_) {
      return const VpnStatus(
        state: VpnState.disconnected,
        hasPermission: false,
        routingScope: '10.254.1.0/24',
        routingSessionId: '',
        isRunning: false,
      );
    }
  }

  /// Android may publish the VPN network after VpnService establishes the TUN.
  static Future<bool> isNetworkReady() async {
    try {
      return await _channel.invokeMethod<bool>('isVpnNetworkReady') ?? false;
    } on PlatformException catch (_) {
      return false;
    }
  }

  /// Get real-time TUN forwarding throughput metrics (packets/bytes in/out).
  static Future<Map<String, dynamic>> getTunMetrics() async {
    try {
      final Map<dynamic, dynamic>? result = await _channel
          .invokeMethod<Map<dynamic, dynamic>>('getTunMetrics');
      return Map<String, dynamic>.from(result ?? {});
    } on PlatformException catch (_) {
      return {
        'bytesIn': 0,
        'bytesOut': 0,
        'packetsIn': 0,
        'packetsOut': 0,
        'state': 'disconnected',
        'routingScope': '10.254.1.0/24',
      };
    }
  }

  /// Check if battery optimization is disabled for this app.
  /// Fails closed (`false`) if the platform status cannot be verified.
  static Future<bool> isBatteryOptimizationIgnored() async {
    try {
      final bool? result = await _channel.invokeMethod<bool>(
        'isBatteryOptimizationIgnored',
      );
      return result ?? false;
    } on PlatformException catch (_) {
      return false;
    } catch (_) {
      return false;
    }
  }

  /// Reads detailed Android Doze / App Standby / OEM intent capability state.
  static Future<BatteryOptimizationStatus> getBatteryOptimizationStatus() async {
    try {
      final Map<dynamic, dynamic>? raw = await _channel
          .invokeMethod<Map<dynamic, dynamic>>('getBatteryOptimizationStatus');
      if (raw != null && raw.isNotEmpty) {
        return BatteryOptimizationStatus.fromMap(raw);
      }
      final legacyDozeExempt = await isBatteryOptimizationIgnored();
      return BatteryOptimizationStatus(
        verified: false,
        dozeExempt: legacyDozeExempt,
        backgroundRestricted: false,
      );
    } catch (_) {
      return BatteryOptimizationStatus.unverified();
    }
  }

  /// Launch Android system settings to allow user to manage battery optimization.
  static Future<bool> openBatteryOptimizationSettings() async {
    try {
      final bool? result = await _channel.invokeMethod<bool>(
        'openBatteryOptimizationSettings',
      );
      return result ?? false;
    } on PlatformException catch (_) {
      return false;
    } catch (_) {
      return false;
    }
  }

  static Future<Map<String, dynamic>> openBatteryOptimizationSettingsWithDetails() async {
    try {
      final Map<dynamic, dynamic>? raw = await _channel
          .invokeMethod<Map<dynamic, dynamic>>('openBatteryOptimizationSettingsWithDetails');
      if (raw != null) return Map<String, dynamic>.from(raw);
    } catch (_) {}
    final ok = await openBatteryOptimizationSettings();
    return {'supported': ok, 'launched': ok, 'target': ok ? 'battery_optimization_list' : 'none'};
  }

  static Future<Map<String, dynamic>> openAppInfoSettingsWithDetails() async {
    try {
      final Map<dynamic, dynamic>? raw = await _channel
          .invokeMethod<Map<dynamic, dynamic>>('openAppInfoSettingsWithDetails');
      if (raw != null) return Map<String, dynamic>.from(raw);
    } catch (_) {}
    return {'supported': false, 'launched': false, 'target': 'none'};
  }

  /// Stream of real-time VPN status changes (e.g. connected, revoked, disconnected).
  static Stream<VpnEvent> get eventStream {
    _eventStream ??= _eventChannel.receiveBroadcastStream().map(
      (event) => VpnEvent.fromMap(Map<dynamic, dynamic>.from(event)),
    );
    return _eventStream!;
  }
}

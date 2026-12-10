import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../core/config/backend_config.dart';
import '../core/config/ice_server_config.dart';
import 'backend_connectivity_service.dart';
import 'auth_service.dart';
import 'egress_probe_service.dart';
import 'socket_service.dart';
import 'node_service.dart';
import 'vpn_service.dart';

enum NodeConnectionPhase {
  disconnected,
  connecting,
  connected,
  reconnecting,
  disconnecting,
  error,
}

@immutable
class NodeConnectionState {
  final NodeConnectionPhase phase;
  final String? errorMessage;
  final bool participationConfirmed;
  final bool socketConfirmed;

  const NodeConnectionState({
    required this.phase,
    this.errorMessage,
    this.participationConfirmed = false,
    this.socketConfirmed = false,
  });

  bool get isConnected =>
      phase == NodeConnectionPhase.connected &&
      participationConfirmed &&
      socketConfirmed;
}

class ForegroundNodeService {
  static const MethodChannel _backgroundChannel = MethodChannel(
    'io.netshare.node/background_control',
  );
  static const MethodChannel _uiChannel = MethodChannel(
    'io.netshare.node/foreground_ui',
  );
  static const EventChannel _foregroundEvents = EventChannel(
    'io.netshare.node/foreground_events',
  );
  static const String _prefDesiredRunning = 'netshare_node_desired_running';

  static bool _isRunning = false;
  static bool _participationConfirmed = false;
  static bool _isDisconnecting = false;
  static bool _bridgeInitialized = false;
  static StreamSubscription<dynamic>? _nativeEventSub;
  static int _transitionEpoch = 0;

  static final ValueNotifier<NetworkExecutionDecision?> executionDecisionNotifier =
      ValueNotifier<NetworkExecutionDecision?>(null);

  static final ValueNotifier<bool> isRunningNotifier = ValueNotifier<bool>(
    false,
  );
  static final ValueNotifier<bool> isOnlineNotifier = ValueNotifier<bool>(
    false,
  );
  static final ValueNotifier<NodeConnectionState> connectionStateNotifier =
      ValueNotifier<NodeConnectionState>(
    const NodeConnectionState(phase: NodeConnectionPhase.disconnected),
  );
  static final List<String> executionLogs = [];
  static final ValueNotifier<List<String>> logsNotifier =
      ValueNotifier<List<String>>([]);

  static bool get isRunning => _isRunning;
  static NodeConnectionState get connectionState => connectionStateNotifier.value;

  static void _publishConnectionState(
    NodeConnectionPhase phase, {
    String? errorMessage,
  }) {
    connectionStateNotifier.value = NodeConnectionState(
      phase: phase,
      errorMessage: errorMessage,
      participationConfirmed: _participationConfirmed,
      socketConfirmed: isOnlineNotifier.value,
    );
  }

  @visibleForTesting
  static void setConnectionStateForTesting(NodeConnectionState state) {
    _participationConfirmed = state.participationConfirmed;
    _isRunning = state.phase == NodeConnectionPhase.connected ||
        state.phase == NodeConnectionPhase.connecting ||
        state.phase == NodeConnectionPhase.reconnecting;
    _isDisconnecting = state.phase == NodeConnectionPhase.disconnecting;
    isRunningNotifier.value = _isRunning;
    isOnlineNotifier.value = state.socketConfirmed;
    connectionStateNotifier.value = state;
  }

  /// Initializes listeners to the Android persistent foreground service and
  /// checks whether the OS already kept the native service running across
  /// Activity close/recreate.
  static Future<void> initBridge() async {
    if (_bridgeInitialized) return;
    _bridgeInitialized = true;

    EgressProbeService.networkStateReader = getNativeNetworkState;
    NodeSocketService.onEgressReverifyRequested = () {
      unawaited(_verifyEgressAndSyncNotification(reason: 'server_requested'));
    };

    try {
      await _nativeEventSub?.cancel();
      _nativeEventSub = _foregroundEvents.receiveBroadcastStream().listen(
        (dynamic raw) {
          if (raw is! Map) return;
          final event = raw['event']?.toString();
          if (event == 'stop_requested') {
            _addLog('Stop Participation tapped in system notification.');
            unawaited(stop());
          } else if (event == 'network_changed') {
            final net = raw['network'] is Map
                ? Map<String, dynamic>.from(raw['network'] as Map)
                : <String, dynamic>{};
            unawaited(_handleNativeNetworkTransition(net));
          } else if (event == 'vpn_revoked') {
            final net = raw['network'] is Map
                ? Map<String, dynamic>.from(raw['network'] as Map)
                : <String, dynamic>{};
            _addLog(
              'NetShare internal TUN released (${raw['reason'] ?? 'revoked'}). Continuing participation without interrupting external VPN.',
            );
            _syncExecutionDecision(net);
            if (_isRunning && net.isNotEmpty) {
              unawaited(_handleNativeNetworkTransition(net));
            }
          } else if (event == 'service_started') {
            final wasRunning = _isRunning;
            _isRunning = true;
            isRunningNotifier.value = true;
            if (!wasRunning) {
              unawaited(_restoreRunningStateIfNeeded());
            }
          } else if (event == 'service_stopped') {
            final stopReason = raw['reason']?.toString() ?? 'os_stopped';
            unawaited(_handleUnexpectedServiceStop(reason: stopReason));
          }
        },
        onError: (_) {},
      );
    } catch (_) {
      // Safe fallback in headless Dart / widget tests without Android plugins
    }

    await _restoreRunningStateIfNeeded();
  }

  static Future<void> _restoreRunningStateIfNeeded() async {
    try {
      final nativeRunning =
          await _backgroundChannel.invokeMethod<bool>('isForegroundAgentRunning') ?? false;
      final prefs = await SharedPreferences.getInstance();
      final desired = prefs.getBool(_prefDesiredRunning) ?? false;
      final hasSession = await AuthService.hasValidVerifiedSession();

      if (nativeRunning && desired && hasSession) {
        _isRunning = true;
        _participationConfirmed = true;
        isRunningNotifier.value = true;
        _attachSocketCallbacks();
        if (NodeSocketService.isConnected) {
          isOnlineNotifier.value = true;
          _publishConnectionState(NodeConnectionPhase.connected);
        } else {
          _publishConnectionState(NodeConnectionPhase.reconnecting);
          final connected = await NodeSocketService.connect(serverUrl: BackendConfig.socketOrigin);
          if (_isRunning && !connected) {
            _publishConnectionState(NodeConnectionPhase.reconnecting);
          }
        }
        EgressProbeService.startPeriodicVerification();
        unawaited(_verifyEgressAndSyncNotification(reason: 'engine_reattach'));
      }
    } catch (_) {}
  }

  static Future<bool> checkNotificationPermission() async {
    try {
      return await _uiChannel.invokeMethod<bool>('checkNotificationPermission') ?? true;
    } catch (_) {
      return true;
    }
  }

  static Future<bool> requestNotificationPermission() async {
    try {
      return await _uiChannel.invokeMethod<bool>('requestNotificationPermission') ?? true;
    } catch (_) {
      return true;
    }
  }

  static Future<bool> moveToBackground() async {
    try {
      return await _uiChannel.invokeMethod<bool>('moveToBackground') ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> openAppInfoSettings() async {
    try {
      return await _uiChannel.invokeMethod<bool>('openAppInfoSettings') ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<Map<String, dynamic>> getNativeNetworkState() async {
    try {
      final raw = await _backgroundChannel.invokeMethod<dynamic>('getNetworkState');
      if (raw is Map) {
        return Map<String, dynamic>.from(raw);
      }
    } catch (_) {}
    return <String, dynamic>{
      'networkType': 'unknown',
      'externalVpnActive': false,
      'ownTunActive': false,
      'isConnected': true,
      'isValidated': true,
    };
  }

  static Future<void> _persistDesiredRunning(bool desired) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool(_prefDesiredRunning, desired);
    } catch (_) {}
  }

  static Future<void> _handleUnexpectedServiceStop({
    required String reason,
  }) async {
    final wasRunning = _isRunning;
    _isRunning = false;
    _participationConfirmed = false;
    _isDisconnecting = false;
    isRunningNotifier.value = false;
    isOnlineNotifier.value = false;
    _publishConnectionState(NodeConnectionPhase.disconnected);
    if (!wasRunning) return;

    _addLog('Foreground node service stopped ($reason). Cleaning up session...');
    EgressProbeService.stopPeriodicVerification();
    EgressProbeService.markUnverified(reason: 'Service stopped ($reason)');
    await _persistDesiredRunning(false);
    await NodeSocketService.disconnect();
    try {
      await NodeService.stopParticipation();
    } catch (_) {}
  }

  static void _attachSocketCallbacks() {
    NodeSocketService.onLog = (log) {
      _addLog(log);
    };
    NodeSocketService.onConnectionError = (message, authFailure) {
      if (!_isRunning || _isDisconnecting) return;
      if (authFailure) {
        _participationConfirmed = false;
        isOnlineNotifier.value = false;
        _publishConnectionState(
          NodeConnectionPhase.error,
          errorMessage: message,
        );
        unawaited(stop(keepErrorState: true));
      } else if (_participationConfirmed) {
        _publishConnectionState(NodeConnectionPhase.reconnecting);
      }
    };
    NodeSocketService.onStatusChange = (isOnline) {
      isOnlineNotifier.value = isOnline;
      _addLog(
        isOnline ? "Node Agent Status: ONLINE" : "Node Agent Status: OFFLINE",
      );
      if (!_isDisconnecting && _isRunning) {
        if (isOnline && _participationConfirmed) {
          _publishConnectionState(NodeConnectionPhase.connected);
        } else if (!isOnline) {
          _publishConnectionState(
            _participationConfirmed
                ? NodeConnectionPhase.reconnecting
                : NodeConnectionPhase.connecting,
          );
        }
      }
      if (isOnline && _isRunning && !EgressProbeService.current.verified) {
        unawaited(_verifyEgressAndSyncNotification(reason: 'socket_reconnected'));
      }
      unawaited(_updateForegroundNotification());
    };
  }

  static Future<void> _updateForegroundNotification() async {
    if (!_isRunning) return;
    final online = NodeSocketService.isConnected;
    final egress = EgressProbeService.current;
    final countryPart = egress.verified
        ? '${egress.countryName} (${egress.countryCode})'
        : 'Verifying exit IP...';
    final title = online ? 'NetShare Node Active' : 'NetShare Node Reconnecting';
    final detail = online
        ? 'Ready for tasks • Exit: $countryPart'
        : 'Waiting for execution-plane reconnect';
    try {
      await _backgroundChannel.invokeMethod('updateForegroundNotification', {
        'title': title,
        'detail': detail,
      });
    } catch (_) {}
  }

  static NetworkExecutionDecision _syncExecutionDecision(
    Map<String, dynamic> net,
  ) {
    final egress = EgressProbeService.current;
    final decision = NetworkExecutionPolicy.resolve(
      nativeNetwork: net,
      egressExternalVpnActive: egress.externalVpnActive,
      verificationStatus: egress.verificationStatus,
      verified: egress.verified,
    );
    executionDecisionNotifier.value = decision;
    return decision;
  }

  static Future<NetworkExecutionDecision> refreshExecutionDecision() async {
    final net = await getNativeNetworkState();
    return _syncExecutionDecision(net);
  }

  static Future<void> _handleNativeNetworkTransition(Map<String, dynamic> net) async {
    if (!_isRunning) return;
    final epoch = ++_transitionEpoch;
    final networkType = net['networkType']?.toString() ?? 'unknown';
    final externalVpn = net['externalVpnActive'] == true;
    final vpnRouted = net['vpnRouted'] is bool ? net['vpnRouted'] == true : externalVpn;
    final isConnected = net['isConnected'] != false;
    final prev = EgressProbeService.current;
    final vpnPostureChanged =
        externalVpn != prev.externalVpnActive ||
        vpnRouted != prev.vpnRouted ||
        networkType == 'vpn';
    final transportChanged =
        networkType != 'unknown' &&
        prev.networkType != 'unknown' &&
        networkType != prev.networkType;
    _syncExecutionDecision(net);
    _addLog(
      'Network transition ($networkType, externalVPN=$externalVpn, mode=${executionDecisionNotifier.value?.wireName ?? 'unknown'}). Re-verifying exit region without touching external VPN...',
    );

    if (vpnPostureChanged || !isConnected) {
      EgressProbeService.markVerifying(
        networkType: networkType,
        externalVpnActive: externalVpn,
        vpnRouted: vpnRouted,
        reason: 'Re-verifying after network transition',
      );
      NodeSocketService.emitNetworkChanged(
        networkType: networkType,
        externalVpnActive: externalVpn,
        vpnRouted: vpnRouted,
      );
      try {
        await NodeService.reportNetworkState(
          networkType: networkType,
          externalVpnActive: externalVpn,
          vpnRouted: vpnRouted,
          invalidateCountry: true,
        );
      } catch (_) {}
    } else if (transportChanged && !EgressProbeService.hasActiveTask) {
      // Switching directly between Wi-Fi and Cellular without toggling external VPN:
      // refresh backend verification quietly without tearing down active tasks.
      NodeSocketService.emitNetworkChanged(
        networkType: networkType,
        externalVpnActive: externalVpn,
        vpnRouted: vpnRouted,
      );
    }

    if (epoch != _transitionEpoch || !_isRunning) return;

    if (isConnected) {
      if (!NodeSocketService.isConnected) {
        await NodeSocketService.reconnect();
      }
      await Future<void>.delayed(const Duration(milliseconds: 250));
      if (epoch != _transitionEpoch || !_isRunning) return;
      final latestNet = await getNativeNetworkState();
      if (epoch != _transitionEpoch || !_isRunning) return;
      _syncExecutionDecision(latestNet);
      await _verifyEgressAndSyncNotification(
        reason: vpnPostureChanged ? 'network_changed' : 'network_recheck',
        networkSnapshot: latestNet,
      );
      if (epoch == _transitionEpoch && _isRunning) {
        _syncExecutionDecision(latestNet);
      }
    } else {
      await _updateForegroundNotification();
    }
  }

  static Future<void> _verifyEgressAndSyncNotification({
    required String reason,
    Map<String, dynamic>? networkSnapshot,
  }) async {
    if (!_isRunning) return;
    final status = await EgressProbeService.verifyNow(
      reason: reason,
      networkSnapshot: networkSnapshot,
    );
    if (status.verified) {
      _addLog(
        'Verified exit country: ${status.countryName} (${status.countryCode}) via ${status.detectionMethod} [${status.maskedIp}]',
      );
    } else {
      _addLog(
        'Exit country unverified (${status.countryCode})${status.error != null ? ': ${status.error}' : ''}',
      );
    }
    await _updateForegroundNotification();
  }

  /// Starts the persistent native Android foreground node service & real-time connection
  static Future<void> start({String? customServerUrl, String? apiKey}) async {
    if (_isRunning) return;

    _isDisconnecting = false;
    _participationConfirmed = false;
    _publishConnectionState(NodeConnectionPhase.connecting);

    final hasVerifiedSession = await AuthService.hasValidVerifiedSession();
    if (!hasVerifiedSession) {
      const msg = 'Verify your email and sign in before starting node participation.';
      _addLog('Participation blocked: verified authentication session required.');
      _publishConnectionState(NodeConnectionPhase.error, errorMessage: msg);
      throw StateError(msg);
    }

    await initBridge();
    _isRunning = true;
    isRunningNotifier.value = true;
    _addLog("Starting NetShare Mobile Node Agent...");

    final hasNotificationPermission = await checkNotificationPermission();
    if (!hasNotificationPermission) {
      final granted = await requestNotificationPermission();
      if (!granted) {
        _addLog('Notification permission denied — Android may hide the persistent background indicator.');
      }
    }

    final netState = await getNativeNetworkState();
    final decision = _syncExecutionDecision(netState);
    if (decision.externalVpnActive) {
      _addLog(
        'External VPN active — participating in compatible passthrough mode without interrupting your VPN.',
      );
    } else {
      _addLog(
        'Foreground participation starting in ${decision.wireName} mode (internal TUN only used if needed for browser inspect).',
      );
    }

    try {
      await NodeService.startParticipation();
      _participationConfirmed = true;
      _addLog("Participation session marked active in Control Plane.");
    } catch (e) {
      _isRunning = false;
      _participationConfirmed = false;
      isRunningNotifier.value = false;
      isOnlineNotifier.value = false;
      _publishConnectionState(
        NodeConnectionPhase.error,
        errorMessage: e.toString().replaceFirst('Exception: ', ''),
      );
      _addLog('Participation start refused: $e');
      rethrow;
    }

    try {
      final localIce = IceServerConfig.assessBuildEnvironment();
      if (!localIce.hasTurn) {
        _addLog(
          'WebRTC ICE: No build-time TURN override configured; relying on control-plane TURN delivery when sessions negotiate.',
        );
      } else {
        _addLog(localIce.summary);
      }
    } on StateError catch (e) {
      _addLog('WebRTC ICE configuration error: ${e.message}');
      _isRunning = false;
      _participationConfirmed = false;
      isRunningNotifier.value = false;
      _publishConnectionState(NodeConnectionPhase.error, errorMessage: e.message);
      rethrow;
    }

    await _persistDesiredRunning(true);
    try {
      await _backgroundChannel.invokeMethod('startForegroundAgent', {
        'title': 'NetShare Node Active',
        'detail': 'Connecting to NetShare Execution Plane...',
      });
    } on MissingPluginException {
      // Safe fallback in headless unit tests without registered Android channels
    } on PlatformException catch (e) {
      await _persistDesiredRunning(false);
      _isRunning = false;
      _participationConfirmed = false;
      isRunningNotifier.value = false;
      try {
        await NodeService.stopParticipation();
      } catch (_) {}
      final message = e.message ?? 'Unable to start Android foreground service';
      _addLog('Foreground service failed to start: $message');
      _publishConnectionState(NodeConnectionPhase.error, errorMessage: message);
      throw StateError(message);
    }

    final serverUrl = customServerUrl ?? BackendConfig.socketOrigin;
    _attachSocketCallbacks();

    final connected = await NodeSocketService.connect(
      serverUrl: serverUrl,
      apiKey: apiKey,
    );
    if (_isRunning && !_isDisconnecting) {
      if (connected && NodeSocketService.isConnected) {
        isOnlineNotifier.value = true;
        _publishConnectionState(NodeConnectionPhase.connected);
      } else {
        _publishConnectionState(NodeConnectionPhase.reconnecting);
        _addLog(
          'Node participation is active, but signaling is offline. Auto-reconnect remains active.',
        );
      }
    }

    EgressProbeService.startPeriodicVerification();
    unawaited(_verifyEgressAndSyncNotification(reason: 'startup'));
  }

  static Future<bool> retryConnection() async {
    final health = await BackendConnectivityService.instance.check();
    if (!health.isConnected) {
      _addLog(health.message);
      return false;
    }
    if (!_isRunning) return true;
    _publishConnectionState(NodeConnectionPhase.reconnecting);
    final ok = await NodeSocketService.reconnect();
    if (ok && NodeSocketService.isConnected && _participationConfirmed) {
      isOnlineNotifier.value = true;
      _publishConnectionState(NodeConnectionPhase.connected);
      unawaited(_verifyEgressAndSyncNotification(reason: 'manual_retry'));
    }
    return ok;
  }

  static Future<void> handleAppResume() async {
    await initBridge();
    final health = await BackendConnectivityService.instance.check();
    if (_isRunning && health.isConnected && !NodeSocketService.isConnected) {
      _publishConnectionState(NodeConnectionPhase.reconnecting);
      await NodeSocketService.reconnect();
    }
    if (_isRunning) {
      unawaited(_verifyEgressAndSyncNotification(reason: 'app_resume'));
    }
  }

  /// Stops the persistent native foreground node service and disconnects cleanly
  static Future<void> stop({bool keepErrorState = false}) async {
    if (!_isRunning) {
      await _persistDesiredRunning(false);
      try {
        await _backgroundChannel.invokeMethod('stopForegroundAgent');
      } catch (_) {}
      if (!keepErrorState) {
        _participationConfirmed = false;
        isOnlineNotifier.value = false;
        _publishConnectionState(NodeConnectionPhase.disconnected);
      }
      return;
    }

    _isDisconnecting = true;
    if (!keepErrorState) {
      _publishConnectionState(NodeConnectionPhase.disconnecting);
    }
    _addLog("Stopping NetShare Node Agent...");
    EgressProbeService.stopPeriodicVerification();
    EgressProbeService.markUnverified(reason: 'Participation stopped');
    await _persistDesiredRunning(false);
    await NodeSocketService.disconnect();

    try {
      await _backgroundChannel.invokeMethod('stopForegroundAgent');
    } catch (_) {}

    try {
      await NodeService.stopParticipation();
      _addLog("Participation session stopped in Control Plane.");
    } catch (e) {
      _addLog("Control plane stop note: ${e.toString()}");
    }

    _isRunning = false;
    _participationConfirmed = false;
    _isDisconnecting = false;
    isRunningNotifier.value = false;
    isOnlineNotifier.value = false;
    if (!keepErrorState) {
      _publishConnectionState(NodeConnectionPhase.disconnected);
    }
    _addLog("Node Agent is now offline.");
  }

  static void _addLog(String message) {
    final timestamp = DateTime.now().toIso8601String().substring(11, 19);
    final entry = "[$timestamp] $message";
    executionLogs.insert(0, entry);
    if (executionLogs.length > 50) {
      executionLogs.removeLast();
    }
    logsNotifier.value = List<String>.from(executionLogs);
  }
}

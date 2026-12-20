import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:socket_io_client/socket_io_client.dart' as socket_io;
import '../core/config/backend_config.dart';
import 'api_service.dart';
import 'android_webrtc_service.dart';
import 'egress_probe_service.dart';
import 'vpn_service.dart';
import 'stun_diagnostics.dart';
import 'page_load_settings.dart';

class NodeSocketService {
  static socket_io.Socket? _socket;
  static bool _isConnected = false;
  static Timer? _heartbeatTimer;
  static Timer? _reconnectRecoveryTimer;
  static String? _currentNodeId;
  static String? _serverUrl;
  static String? _apiKey;
  static bool _connectionDesired = false;
  static bool _connectInFlight = false;
  static Function(String message)? onLog;
  static Function(bool isOnline)? onStatusChange;
  static Function(String message, bool authFailure)? onConnectionError;
  static VoidCallback? onEgressReverifyRequested;

  static bool get isConnected => _isConnected;
  static bool get isConnectionDesired => _connectionDesired;

  /// Connect to the backend execution plane
  static Future<bool> connect({
    required String serverUrl,
    String? apiKey,
    String? nodeId,
  }) async {
    if (_socket != null && _socket!.connected) return true;
    if (_connectInFlight) return false;
    _connectInFlight = true;

    try {
      final token = await ApiService.getToken();
      if (token == null || token.isEmpty) {
        onStatusChange?.call(false);
        onLog?.call('Authentication required before Socket.IO can connect.');
        return false;
      }
      _connectionDesired = true;
      _serverUrl = serverUrl;
      _apiKey = apiKey;
      _currentNodeId = nodeId;

      _socket?.dispose();
      _socket = null;
      _isConnected = false;
      final initialConnection = Completer<bool>();

      final options = socket_io.OptionBuilder()
          .setTransports(['websocket', 'polling'])
          .disableAutoConnect()
          .enableForceNew()
          .enableReconnection()
          .setPath(BackendConfig.socketPath)
          .setTimeout(8000)
          // Unlimited bounded-backoff reconnects while participation remains active
          .setReconnectionAttempts(0x7fffffff)
          .setReconnectionDelay(1000)
          .setReconnectionDelayMax(15000)
          .setAuth({
            'token': token,
            'apiKey': apiKey,
            'nodeApiKey': apiKey,
            'nodeId': nodeId,
            'role': 'node',
          })
          .build();

      final socket = socket_io.io(serverUrl, options);
      _socket = socket;

      socket.onConnect((_) {
        _isConnected = true;
        if (!initialConnection.isCompleted) initialConnection.complete(true);
        onStatusChange?.call(true);
        onLog?.call("Connected to NetShare Execution Plane ($serverUrl)");
        _startHeartbeat();
      });

      socket.on('node_connect_ack', (data) {
        if (data is Map && data.containsKey('nodeId')) {
          _currentNodeId = data['nodeId'];
        }
        onLog?.call("Handshake confirmed by server: ${_currentNodeId ?? ''}");
      });

      socket.on('node:egress_reverify_required', (_) {
        onLog?.call('Backend requested fresh egress country verification.');
        onEgressReverifyRequested?.call();
      });

      AndroidWebRtcService.onLog = onLog;
      socket.on('secure_route:offer', (data) async {
        if (data is! Map) return;
        try {
          final offer = Map<String, dynamic>.from(data);
          onLog?.call('Received authenticated Android WebRTC offer');
          await AndroidWebRtcService.acceptOffer(
            offer,
            _emitSignaling,
            nodeId: _currentNodeId,
          );
        } catch (error) {
          onLog?.call('WebRTC offer rejected: $error');
        }
      });
      socket.on('secure_route:ice_candidate', (data) async {
        if (data is Map) {
          await AndroidWebRtcService.acceptIceCandidate(
            Map<String, dynamic>.from(data),
          );
        }
      });
      socket.on('secure_route:settled', (data) async {
        if (data is! Map) return;
        final sessionId = data['routingSessionId']?.toString();
        if (sessionId != null) {
          onLog?.call('Secure Android task settled exactly once');
          await AndroidWebRtcService.closeSession(sessionId);
        }
      });
      socket.on('secure_route:error', (data) async {
        onLog?.call('Secure route error: $data');
        if (data is Map) {
          final sessionId = data['routingSessionId']?.toString();
          if (sessionId != null && sessionId.isNotEmpty) {
            await AndroidWebRtcService.closeSession(
              sessionId,
              notifyBackend: false,
            );
          }
        }
      });
      socket.on('webrtc:closed', (data) async {
        onLog?.call('Secure route closed by remote peer: $data');
        if (data is Map) {
          final sessionId = data['routingSessionId']?.toString();
          if (sessionId != null && sessionId.isNotEmpty) {
            await AndroidWebRtcService.closeSession(
              sessionId,
              notifyBackend: false,
            );
          }
        }
      });

      socket.onDisconnect((reason) {
        _isConnected = false;
        unawaited(AndroidWebRtcService.closeAll(notifyBackend: false));
        onStatusChange?.call(false);
        onLog?.call("Disconnected from server: $reason");
        _stopHeartbeat();
      });

      socket.onConnectError((err) {
        final text = err.toString();
        final authFailure =
            text.contains('401') ||
            text.toLowerCase().contains('auth') ||
            text.toLowerCase().contains('token');
        final msg = authFailure
            ? 'Socket.IO authentication failed. Sign in again.'
            : 'Socket.IO connection error: $text';
        onLog?.call(msg);
        onConnectionError?.call(msg, authFailure);
      });

      socket.onReconnectAttempt((attempt) {
        onLog?.call('Socket.IO reconnect attempt $attempt');
      });
      socket.onReconnectFailed((_) {
        onStatusChange?.call(false);
        onLog?.call('Socket.IO reconnect backing off; recovery watcher active.');
      });

      _startRecoveryWatcher();

      socket.connect();
      final connected = await Future.any<bool>([
        initialConnection.future,
        Future<bool>.delayed(const Duration(seconds: 9), () => false),
      ]);
      if (!connected) {
        onStatusChange?.call(false);
        onLog?.call(
          'Initial Socket.IO connection timed out; bounded reconnect remains active.',
        );
      }
      return connected;
    } finally {
      _connectInFlight = false;
    }
  }

  static Future<bool> reconnect() async {
    if (!_connectionDesired) return false;
    if (_socket?.connected == true) return true;
    if (_connectInFlight) return false;
    if (_socket != null) {
      onLog?.call('Nudging existing NetShare execution-plane socket...');
      _socket!.connect();
      return _socket!.connected;
    }
    final serverUrl = _serverUrl;
    if (serverUrl == null) return false;
    onLog?.call('Retrying NetShare execution-plane connection…');
    return connect(
      serverUrl: serverUrl,
      apiKey: _apiKey,
      nodeId: _currentNodeId,
    );
  }

  /// Start 10-second heartbeat loop
  static void _startHeartbeat() {
    _stopHeartbeat();
    _sendHeartbeat();
    _heartbeatTimer = Timer.periodic(const Duration(seconds: 10), (_) {
      _sendHeartbeat();
    });
  }

  static void _stopHeartbeat() {
    _heartbeatTimer?.cancel();
    _heartbeatTimer = null;
  }

  static Future<void> _sendHeartbeat() async {
    if (_socket == null || !_socket!.connected) return;
    Map<String, dynamic> tun = {};
    try {
      tun = await NetShareVpnBridge.getTunMetrics();
    } catch (_) {
      /* Explicitly unmeasured. */
    }
    if (_socket == null || !_socket!.connected) return;

    // Owner consent for real-device page-load tests (backend assigns only opted-in nodes).
    Map<String, dynamic>? pageLoadCapability;
    try {
      pageLoadCapability = await PageLoadSettings.capability();
    } catch (_) {
      pageLoadCapability = null;
    }
    if (_socket == null || !_socket!.connected) return;

    // Send only what we can honestly measure.
    // Android has no reliable userland API for CPU/memory.
    // Network metrics are only available during active task execution.
    final payload = {
      'nodeId': _currentNodeId,
      'status': 'active',
      'cpuUsage': null, // Unavailable on Android without platform channel
      'memoryUsage': null, // Unavailable on Android without platform channel
      'networkRevision': EgressProbeService.current.networkRevision,
      'networkStatus': {
        'latencyMs': StunDiagnostics.recent?['latencyMs'],
        'uploadSpeedMbps': tun['state'] == 'connected'
            ? tun['uploadSpeedMbps']
            : null,
        'downloadSpeedMbps': tun['state'] == 'connected'
            ? tun['downloadSpeedMbps']
            : null,
        'packetLoss': StunDiagnostics.recent?['packetLoss'],
        'packetLossSource': StunDiagnostics.recent?['packetLossSource'],
        'stabilityJitterMs': StunDiagnostics.recent?['stabilityJitterMs'],
      },
      'pageLoadCapability': ?pageLoadCapability,
      'timestamp': DateTime.now().toIso8601String(),
    };

    _socket!.emit('heartbeat', payload);
  }

  static void _emitSignaling(String event, Map<String, dynamic> payload) {
    final socket = _socket;
    if (socket == null || !socket.connected) {
      throw StateError('Socket signaling channel is unavailable');
    }
    socket.emit(event, payload);
  }

  static void emitNetworkChanged({
    required String networkType,
    required bool externalVpnActive,
    bool? vpnRouted,
  }) {
    final socket = _socket;
    if (socket != null && socket.connected) {
      socket.emit('node:network_changed', {
        'networkType': networkType,
        'externalVpnActive': externalVpnActive,
        'vpnRouted': ?vpnRouted,
        'timestamp': DateTime.now().toIso8601String(),
      });
    }
  }

  static void _startRecoveryWatcher() {
    _reconnectRecoveryTimer?.cancel();
    _reconnectRecoveryTimer = Timer.periodic(const Duration(seconds: 12), (_) {
      if (_connectionDesired && !(_socket?.connected ?? false)) {
        unawaited(reconnect());
      }
    });
  }

  /// Disconnect socket cleanly
  static Future<void> disconnect() async {
    _connectionDesired = false;
    _reconnectRecoveryTimer?.cancel();
    _reconnectRecoveryTimer = null;
    _stopHeartbeat();
    await AndroidWebRtcService.closeAll();
    _socket?.disconnect();
    _socket?.dispose();
    _socket = null;
    _serverUrl = null;
    _apiKey = null;
    _isConnected = false;
    onStatusChange?.call(false);
  }
}

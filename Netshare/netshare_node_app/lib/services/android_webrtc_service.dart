import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import '../core/config/ice_server_config.dart';
import 'egress_probe_service.dart';
import 'secure_routing_protocol.dart';
import 'browser_page_inspect_executor.dart';
import 'public_data_fetch_executor.dart';
import 'intelligence_document_fetch_executor.dart';
import 'ssl_check_executor.dart';
import 'task_executor_service.dart';
import 'vpn_service.dart';
import 'stun_diagnostics.dart';
import 'routing_lease.dart';
import 'page_load_executor.dart';

typedef SignalingEmitter =
    void Function(String event, Map<String, dynamic> payload);

class AndroidWebRtcService {
  static final vpnLease = RoutingLease();
  static final Map<String, _AndroidRoutePeer> _peers = {};
  static final Map<String, List<Map<String, dynamic>>> _pendingCandidates = {};
  static final Set<String> _executedTaskIds = <String>{};
  static void Function(String message)? onLog;

  static Future<void> acceptOffer(
    Map<String, dynamic> offer,
    SignalingEmitter emit, {
    String? nodeId,
  }) async {
    final sessionId = offer['routingSessionId']?.toString() ?? '';
    final authToken = offer['authToken']?.toString() ?? '';
    final sdp = offer['sdp']?.toString() ?? '';
    if (sessionId.isEmpty || authToken.isEmpty || sdp.isEmpty) {
      throw const FormatException('Incomplete secure route offer');
    }
    if (_peers.containsKey(sessionId)) {
      throw StateError('Secure route already exists for session $sessionId');
    }

    final iceServers = IceServerConfig.resolveEffectiveIceServers(
      backendRawIceServers: offer['iceServers'],
    );
    final iceAssessment = IceServerConfig.assess(iceServers);
    onLog?.call(iceAssessment.summary);
    for (final warning in iceAssessment.warnings) {
      onLog?.call(warning);
      debugPrint(warning);
    }

    unawaited(StunDiagnostics.update(iceServers));
    final requestedPolicy = offer['iceTransportPolicy']?.toString().trim().toLowerCase();
    final peerConnection = await createPeerConnection({
      'iceServers': iceServers,
      if (requestedPolicy == 'relay') 'iceTransportPolicy': 'relay',
      'sdpSemantics': 'unified-plan',
    });
    final peer = _AndroidRoutePeer(
      sessionId: sessionId,
      authToken: authToken,
      peerConnection: peerConnection,
      emit: emit,
      nodeId: nodeId ?? '',
    );
    _peers[sessionId] = peer;

    peerConnection.onIceCandidate = (candidate) {
      if (peer.disposed || peer.isTerminating) return;
      final value = candidate.candidate;
      if (value == null || value.isEmpty) return;
      emit('secure_route:ice_candidate', {
        'routingSessionId': sessionId,
        'authToken': peer.authToken,
        'candidate': value,
        'mid': candidate.sdpMid ?? '0',
        'sdpMLineIndex': candidate.sdpMLineIndex ?? 0,
      });
    };

    peerConnection.onDataChannel = (channel) {
      if (peer.disposed || peer.isTerminating) {
        channel.close();
        return;
      }
      if (channel.label != secureRoutingDataChannelLabel) {
        channel.close();
        peer.fail('Unexpected DataChannel label');
        return;
      }
      peer.bindDataChannel(channel);
      onLog?.call('Secure DataChannel opened for session $sessionId');
    };

    peerConnection.onIceConnectionState = (state) {
      if (state == RTCIceConnectionState.RTCIceConnectionStateFailed) {
        peer.fail('ICE connection state: $state');
      }
    };

    peerConnection.onConnectionState = (state) {
      if (state == RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
          state == RTCPeerConnectionState.RTCPeerConnectionStateClosed) {
        peer.fail('PeerConnection state: $state');
      }
    };

    peer.startConnectTimeout();

    try {
      await peerConnection.setRemoteDescription(
        RTCSessionDescription(sdp, 'offer'),
      );
      for (final pending in _pendingCandidates.remove(sessionId) ?? const []) {
        await peerConnection.addCandidate(
          RTCIceCandidate(
            pending['candidate']?.toString(),
            pending['mid']?.toString() ?? '0',
            (pending['sdpMLineIndex'] as num?)?.toInt() ?? 0,
          ),
        );
      }
      final answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);
      emit('secure_route:answer', {
        'routingSessionId': sessionId,
        'authToken': authToken,
        'sdp': answer.sdp,
      });
    } catch (_) {
      await closeSession(sessionId, notifyBackend: true);
      rethrow;
    }
  }

  static Future<void> acceptIceCandidate(Map<String, dynamic> data) async {
    final sessionId = data['routingSessionId']?.toString() ?? '';
    final candidate = data['candidate']?.toString() ?? '';
    if (sessionId.isEmpty || candidate.isEmpty) return;
    final peer = _peers[sessionId];
    if (peer == null) {
      _pendingCandidates.putIfAbsent(sessionId, () => []).add(data);
      return;
    }
    await peer.peerConnection.addCandidate(
      RTCIceCandidate(
        candidate,
        data['mid']?.toString() ?? '0',
        (data['sdpMLineIndex'] as num?)?.toInt() ?? 0,
      ),
    );
  }

  static Future<void> closeSession(
    String sessionId, {
    bool notifyBackend = false,
  }) async {
    final peer = _peers.remove(sessionId);
    _pendingCandidates.remove(sessionId);
    if (peer == null) return;
    if (notifyBackend) {
      peer.emit('webrtc:close', {
        'routingSessionId': sessionId,
        'authToken': peer.authToken,
        'reason': 'android_peer_closed',
      });
    }
    await peer.dispose();
  }

  static Future<void> closeAll({bool notifyBackend = true}) async {
    final ids = _peers.keys.toList(growable: false);
    for (final id in ids) {
      await closeSession(id, notifyBackend: notifyBackend);
    }
    _pendingCandidates.clear();
  }

  static bool markTaskForExecution(String taskId) =>
      _executedTaskIds.add(taskId);

  static const int maxChunkChars = 12 * 1024;
  static const int maxChunks = 256;
  static const int maxAssembledChars = 2 * 1024 * 1024;
  static const int maxConcurrentChunkGroups = 8;

  /// Encodes a routing envelope and splits payloads exceeding SCTP-safe chunk
  /// limits into sequential `chunk` envelopes matching backend reassembly.
  static List<String> encodeAndChunkMessage(
    SecureRoutingProtocol protocol,
    String sessionId,
    String type,
    Map<String, dynamic> payload, {
    int chunkSize = maxChunkChars,
  }) {
    final envelope = protocol.build(sessionId, type, payload);
    final raw = envelope.encode();
    if (raw.length <= chunkSize) {
      return [raw];
    }
    final total = (raw.length + chunkSize - 1) ~/ chunkSize;
    if (total > maxChunks) {
      throw StateError('Outbound WebRTC message exceeds chunk cap');
    }
    final chunks = <String>[];
    for (var i = 0; i < total; i++) {
      final start = i * chunkSize;
      final end = (start + chunkSize < raw.length) ? start + chunkSize : raw.length;
      final chunkEnv = protocol.build(sessionId, 'chunk', {
        'groupId': envelope.messageId,
        'index': i,
        'total': total,
        'data': raw.substring(start, end),
      });
      chunks.add(chunkEnv.encode());
    }
    return chunks;
  }
}

class _AndroidRoutePeer {
  static const Duration _connectTimeout = Duration(seconds: 20);

  final String sessionId;
  final String authToken;
  final RTCPeerConnection peerConnection;
  final SignalingEmitter emit;
  final String nodeId;
  final SecureRoutingProtocol protocol = SecureRoutingProtocol();
  final SecureRouteLifecycle lifecycle = SecureRouteLifecycle();
  RTCDataChannel? dataChannel;
  Timer? connectTimer;
  bool disposed = false;
  bool _terminating = false;
  bool taskInProgress = false;
  PublicFetchCancellation? fetchCancellation;
  BrowserPageInspectCancellation? browserCancellation;

  bool get isTerminating => _terminating;

  _AndroidRoutePeer({
    required this.sessionId,
    required this.authToken,
    required this.peerConnection,
    required this.emit,
    required this.nodeId,
  });

  void startConnectTimeout() {
    connectTimer?.cancel();
    connectTimer = Timer(_connectTimeout, () {
      fail('WebRTC DataChannel connection timed out');
    });
  }

  void bindDataChannel(RTCDataChannel channel) {
    if (disposed || _terminating) {
      channel.close();
      return;
    }
    connectTimer?.cancel();
    connectTimer = null;
    dataChannel = channel;
    lifecycle.transition(SecureRouteState.open);
    channel.onMessage = (message) {
      if (message.isBinary || message.text.length > 2 * 1024 * 1024) {
        fail('Binary or oversized DataChannel message rejected');
        return;
      }
      unawaited(_handleMessage(message.text));
    };
    channel.onDataChannelState = (state) {
      if (state == RTCDataChannelState.RTCDataChannelClosed &&
          !disposed &&
          lifecycle.state != SecureRouteState.resultSent &&
          lifecycle.state != SecureRouteState.closed) {
        fail('DataChannel closed before route completion');
      }
    };
  }

  final Map<String, Map<String, dynamic>> _inboundChunks = {};

  Future<void> _handleMessage(String raw) async {
    final message = SecureRoutingMessage.parse(
      raw,
      expectedSessionId: sessionId,
    );
    if (message == null || !protocol.acceptOnce(message.messageId)) return;

    if (message.type == 'chunk') {
      final p = message.payload;
      final groupId = (p['groupId'] is String) ? (p['groupId'] as String).trim() : '';
      final index = p['index'];
      final total = p['total'];
      final data = p['data'];
      if (groupId.isEmpty ||
          groupId.length > 80 ||
          total is! int ||
          total < 1 ||
          total > AndroidWebRtcService.maxChunks ||
          index is! int ||
          index < 0 ||
          index >= total ||
          data is! String ||
          data.length > 16 * 1024) {
        return;
      }
      var slot = _inboundChunks[groupId];
      if (slot == null) {
        if (_inboundChunks.length >= AndroidWebRtcService.maxConcurrentChunkGroups) {
          return;
        }
        slot = {
          'total': total,
          'received': 0,
          'chars': 0,
          'parts': List<String?>.filled(total, null),
        };
        _inboundChunks[groupId] = slot;
      }
      if (slot['total'] != total) {
        _inboundChunks.remove(groupId);
        return;
      }
      final parts = slot['parts'] as List<String?>;
      if (parts[index] != null) return;
      final nextChars = (slot['chars'] as int) + data.length;
      if (nextChars > AndroidWebRtcService.maxAssembledChars) {
        _inboundChunks.remove(groupId);
        return;
      }
      parts[index] = data;
      slot['received'] = (slot['received'] as int) + 1;
      slot['chars'] = nextChars;
      if (slot['received'] == total) {
        _inboundChunks.remove(groupId);
        final assembled = parts.map((e) => e ?? '').join('');
        await _handleMessage(assembled);
      }
      return;
    }

    if (message.type == 'ping') {
      await send('pong', {'echo': message.messageId});
      return;
    }
    if (message.type != 'task_request') return;

    AuthorizedTaskRequest task;
    try {
      task = AuthorizedTaskRequest.fromMessage(message);
    } catch (error) {
      if (message.payload['serviceType'] == 'PUBLIC_DATA_FETCH' ||
          message.payload['serviceType'] ==
              BrowserPageInspectAuthorization.serviceType ||
          message.payload['serviceType'] == SslCheckAuthorization.serviceType ||
          message.payload['serviceType'] ==
              IntelligenceDocumentFetchAuthorization.serviceType) {
        fail('Invalid task authorization: $error');
        return;
      }
      await send('task_result', _failurePayload('', 403, error.toString()));
      return;
    }

    if ((task.serviceType == 'PUBLIC_DATA_FETCH' ||
            task.serviceType == BrowserPageInspectAuthorization.serviceType ||
            task.serviceType == SslCheckAuthorization.serviceType ||
            task.serviceType ==
                IntelligenceDocumentFetchAuthorization.serviceType) &&
        nodeId.isEmpty) {
      fail('Verified node identity is unavailable');
      return;
    }

    if (taskInProgress ||
        !AndroidWebRtcService.markTaskForExecution(task.taskId)) {
      await send('ack', {
        'receivedMsgId': message.messageId,
        'duplicate': true,
      });
      return;
    }
    if (!AndroidWebRtcService.vpnLease.acquire(sessionId)) {
      await send(
        'task_result',
        _taskFailure(
          task,
          'Android VPN is serving another authorized task',
          legacyStatus: 503,
        ),
      );
      return;
    }
    taskInProgress = true;
    EgressProbeService.beginTaskExecution();
    lifecycle.transition(SecureRouteState.executing);

    ExternalVpnPassthroughFetchVpn? externalVpnAdapter;
    DirectPassthroughFetchVpn? directPassthroughAdapter;
    VoidCallback? midTaskEgressWatcher;
    var usingExternalVpnPassthrough = false;
    var usingInternalTun = false;
    final startRevision = EgressProbeService.current.networkRevision;
    final startCountryCode = EgressProbeService.current.countryCode;

    bool hasEgressTransitionedMidTask() {
      final now = EgressProbeService.current;
      if (usingExternalVpnPassthrough) {
        if (now.networkRevision != startRevision || !now.externalVpnActive) {
          return true;
        }
      } else {
        if (now.externalVpnActive) {
          return true;
        }
      }
      if (startCountryCode.isNotEmpty &&
          startCountryCode != 'UNKNOWN' &&
          now.countryCode != 'UNKNOWN' &&
          now.countryCode != startCountryCode) {
        return true;
      }
      return false;
    }

    Future<Map<String, dynamic>> readLatestNetwork() async {
      if (EgressProbeService.networkStateReader != null) {
        return EgressProbeService.networkStateReader!();
      }
      return NetShareVpnBridge.readNativeNetworkState();
    }

    try {
      await send('ack', {'receivedMsgId': message.messageId});
      final netSnapshot = await readLatestNetwork();
      final decision = NetworkExecutionPolicy.resolve(
        nativeNetwork: netSnapshot,
        egressExternalVpnActive: EgressProbeService.current.externalVpnActive,
        verificationStatus: EgressProbeService.current.verificationStatus,
        verified: EgressProbeService.current.verified,
      );
      usingExternalVpnPassthrough =
          decision.mode == NetworkExecutionMode.externalVpnPassthrough;

      final isFetch = task.serviceType == 'PUBLIC_DATA_FETCH';
      final isIntelDocFetch =
          task.serviceType ==
          IntelligenceDocumentFetchAuthorization.serviceType;
      final isBrowserInspect =
          task.serviceType == BrowserPageInspectAuthorization.serviceType;
      final isSslCheck = task.serviceType == SslCheckAuthorization.serviceType;
      // Real-device page load: performance_testing with a server pageLoad authorization.
      final isPageLoad =
          task.serviceType == 'performance_testing' && task.pageLoad != null;
      final isRestrictedHttpsTunTask =
          isFetch || isBrowserInspect || isSslCheck || isIntelDocFetch;

      if (decision.mode == NetworkExecutionMode.unavailable ||
          decision.mode == NetworkExecutionMode.verifying) {
        await send(
          'task_result',
          _taskFailure(task, decision.reason, legacyStatus: 503),
        );
        lifecycle.transition(SecureRouteState.resultSent);
        return;
      }

      if (usingExternalVpnPassthrough) {
        externalVpnAdapter = ExternalVpnPassthroughFetchVpn(
          expectedRevision: startRevision,
          expectedCountryCode: startCountryCode,
        );
      } else if (!isBrowserInspect && !isPageLoad) {
        directPassthroughAdapter = DirectPassthroughFetchVpn(
          expectedRevision: startRevision,
          expectedCountryCode: startCountryCode,
        );
      }

      final PublicFetchVpn? activePassthroughVpn =
          externalVpnAdapter ?? directPassthroughAdapter;

      final fetchExecutor = PublicDataFetchExecutor(
        vpn: activePassthroughVpn,
      );

      final bool hasInternalPerm = (isBrowserInspect || isPageLoad) && !usingExternalVpnPassthrough
          ? await NetShareVpnBridge.checkPermission()
          : true;
      final unsupportedReason = NetworkExecutionPolicy.unsupportedReason(
        decision: decision,
        serviceType: task.serviceType,
        trafficPolicy: task.trafficPolicy,
        hasInternalVpnPermission: hasInternalPerm,
      );
      if (unsupportedReason != null) {
        await send(
          'task_result',
          _taskFailure(task, unsupportedReason, legacyStatus: 503),
        );
        lifecycle.transition(SecureRouteState.resultSent);
        return;
      }

      if (isPageLoad) {
        final refusal = usingExternalVpnPassthrough
            ? 'Page-load tests need the direct NetShare tunnel (an external VPN is active)'
            : await PageLoadExecutor.refusalReason(netSnapshot);
        if (refusal != null) {
          await send('task_result', _taskFailure(task, refusal, legacyStatus: 503));
          lifecycle.transition(SecureRouteState.resultSent);
          return;
        }
      }

      usingInternalTun = (isBrowserInspect || isPageLoad) && !usingExternalVpnPassthrough;

      if (!isRestrictedHttpsTunTask) {
        final targetError = await TaskExecutorService.validateTarget(
          task.targetUrl,
          authorizedHost: task.authorizedHost,
          authorizedPort: task.authorizedPort,
          authorizedMethod: task.authorizedMethod,
        );
        if (targetError != null) {
          await send(
            'task_result',
            _taskFailure(task, targetError, legacyStatus: 403),
          );
          lifecycle.transition(SecureRouteState.resultSent);
          return;
        }
      }

      final intelExecutor = IntelligenceDocumentFetchExecutor(
        vpn: activePassthroughVpn,
      );
      final authorizedIps = isRestrictedHttpsTunTask
          ? (isIntelDocFetch
              ? (await intelExecutor.resolveRouteIps(
                  Uri.parse(task.targetUrl),
                  authorizedHost: task.authorizedHost,
                  authorizedPort: task.authorizedPort,
                  timeout: Duration(milliseconds: task.timeoutMs),
                )).map((ip) => ip.address).toList()
              : (await fetchExecutor.resolveRouteIps(
                  Uri.parse(task.targetUrl),
                  authorizedHost: task.authorizedHost,
                  authorizedPort: task.authorizedPort,
                  timeout: Duration(milliseconds: task.timeoutMs),
                  allowIpv6: usingExternalVpnPassthrough,
                )).map((ip) => ip.address).toList())
          : await TaskExecutorService.resolveAuthorizedIpv4(
              task.targetUrl,
              authorizedHost: task.authorizedHost,
              authorizedPort: task.authorizedPort,
              authorizedMethod: task.authorizedMethod,
            );

      if (disposed || !AndroidWebRtcService.vpnLease.owns(sessionId)) {
        throw StateError('Routing session closed');
      }
      if (usingInternalTun) {
        // Re-check live native network state right before touching NetShareVpnService
        // so external VPN bring-up in this window can never be interrupted.
        final preStartNet = await readLatestNetwork();
        final preStartDecision = NetworkExecutionPolicy.resolve(
          nativeNetwork: preStartNet,
          egressExternalVpnActive: EgressProbeService.current.externalVpnActive,
          verificationStatus: EgressProbeService.current.verificationStatus,
          verified: EgressProbeService.current.verified,
        );
        if (!preStartDecision.canAcquireInternalVpn) {
          throw StateError(
            'External VPN became active; aborted internal TUN startup',
          );
        }
        await NetShareVpnBridge.stopService().catchError(
          (_) => <String, dynamic>{},
        );
        await _waitForVpnStopped();
        if (disposed || !AndroidWebRtcService.vpnLease.owns(sessionId)) {
          throw StateError('Routing session closed');
        }
        await NetShareVpnBridge.startService(
          trafficPolicy: task.trafficPolicy,
          sessionName: 'NetShare-$sessionId',
          routingSessionId: sessionId,
          authorizedHost: task.authorizedHost,
          authorizedPort: task.authorizedPort,
          authorizedMethod: task.authorizedMethod,
          authorizedIps: authorizedIps,
        );
        await _waitForVpn(sessionId);
      }

      midTaskEgressWatcher = () {
        if (hasEgressTransitionedMidTask()) {
          fetchCancellation?.cancel();
          browserCancellation?.cancel();
        }
      };
      EgressProbeService.statusNotifier.addListener(midTaskEgressWatcher);

      if (isBrowserInspect) {
        final cancellation = BrowserPageInspectCancellation();
        browserCancellation = cancellation;
        final result = await BrowserPageInspectExecutor(
          broker: BrowserResourceBroker(taskScopedEgressEnforced: true),
          vpn: AndroidPublicFetchVpn(),
          renderer: NativeAndroidBrowserRenderer(),
          screenshotUploader: HttpScreenshotUploader(),
        ).execute(
          task,
          nodeId: nodeId,
          installedIps: authorizedIps,
          cancellation: cancellation,
        );
        if (disposed || !AndroidWebRtcService.vpnLease.owns(sessionId)) return;
        if (hasEgressTransitionedMidTask()) {
          throw StateError('Node network or region changed during task execution');
        }
        await send(
          'task_result',
          result.toPayload(
            taskId: task.taskId,
            sessionId: sessionId,
            nodeId: nodeId,
            targetRegion: task.targetRegion,
          ),
        );
        lifecycle.transition(SecureRouteState.resultSent);
        return;
      }

      if (isSslCheck) {
        final cancellation = PublicFetchCancellation();
        fetchCancellation = cancellation;
        final result = await SslCheckExecutor(
          vpn: activePassthroughVpn,
        ).execute(
          task,
          nodeId: nodeId,
          installedIps: authorizedIps,
          cancellation: cancellation,
        );
        if (disposed || !AndroidWebRtcService.vpnLease.owns(sessionId)) return;
        if (hasEgressTransitionedMidTask()) {
          throw StateError('Node network or region changed during task execution');
        }
        await send(
          'task_result',
          result.toPayload(
            taskId: task.taskId,
            sessionId: sessionId,
            nodeId: nodeId,
            targetRegion: task.targetRegion,
          ),
        );
        lifecycle.transition(SecureRouteState.resultSent);
        return;
      }

      if (isIntelDocFetch) {
        final cancellation = PublicFetchCancellation();
        fetchCancellation = cancellation;
        final result = await intelExecutor.execute(
          task,
          nodeId: nodeId,
          installedIps: authorizedIps,
          cancellation: cancellation,
        );
        if (disposed || !AndroidWebRtcService.vpnLease.owns(sessionId)) return;
        if (hasEgressTransitionedMidTask()) {
          throw StateError('Node network or region changed during task execution');
        }
        await send(
          'task_result',
          result.toPayload(
            taskId: task.taskId,
            sessionId: sessionId,
            nodeId: nodeId,
            targetRegion: task.targetRegion,
          ),
        );
        lifecycle.transition(SecureRouteState.resultSent);
        return;
      }

      if (isFetch) {
        final cancellation = PublicFetchCancellation();
        fetchCancellation = cancellation;
        final result = await fetchExecutor.execute(
          task,
          nodeId: nodeId,
          installedIps: authorizedIps,
          cancellation: cancellation,
        );
        if (disposed || !AndroidWebRtcService.vpnLease.owns(sessionId)) return;
        if (hasEgressTransitionedMidTask()) {
          throw StateError('Node network or region changed during task execution');
        }
        await send(
          'task_result',
          result.toPayload(
            taskId: task.taskId,
            sessionId: sessionId,
            nodeId: nodeId,
            targetRegion: task.targetRegion,
          ),
        );
        lifecycle.transition(SecureRouteState.resultSent);
        return;
      }

      if (isPageLoad) {
        final payload = await PageLoadExecutor().execute(
          task,
          nodeId: nodeId,
          installedIps: authorizedIps,
        );
        if (disposed || !AndroidWebRtcService.vpnLease.owns(sessionId)) return;
        if (hasEgressTransitionedMidTask()) {
          throw StateError('Node network or region changed during task execution');
        }
        await send('task_result', payload);
        lifecycle.transition(SecureRouteState.resultSent);
        return;
      }

      final result = await TaskExecutorService.executeRequestBatch(
        executionLimit: task.executionLimit,
        timeoutMs: task.timeoutMs,
        repeatIntervalMs: task.repeatIntervalMs,
        stopOnFailure: task.serviceType != 'performance_testing',
        execute: (remainingMs) =>
            TaskExecutorService.executeHttpPerformanceTest(
              task.targetUrl,
              serviceType: task.serviceType,
              timeoutMs: remainingMs,
              authorizedHost: task.authorizedHost,
              authorizedPort: task.authorizedPort,
              authorizedMethod: task.authorizedMethod,
              requireTunForwarding: false,
              installedIps: authorizedIps,
            ),
      );
      if (hasEgressTransitionedMidTask()) {
        throw StateError('Node network or region changed during task execution');
      }
      final payload = result.toMap(task.taskId)
        ..['routingSessionId'] = sessionId
        ..['targetRegion'] = task.targetRegion;
      await send('task_result', payload);
      lifecycle.transition(SecureRouteState.resultSent);
    } catch (error) {
      if (!disposed) {
        await send('task_result', _taskFailure(task, error.toString()));
      }
      if (lifecycle.state == SecureRouteState.executing) {
        lifecycle.transition(SecureRouteState.resultSent);
      }
    } finally {
      if (midTaskEgressWatcher != null) {
        EgressProbeService.statusNotifier.removeListener(midTaskEgressWatcher);
      }
      externalVpnAdapter?.dispose();
      directPassthroughAdapter?.dispose();
      fetchCancellation?.cancel();
      fetchCancellation = null;
      browserCancellation?.cancel();
      browserCancellation = null;
      if (usingInternalTun) {
        await releaseVpn();
      } else {
        AndroidWebRtcService.vpnLease.release(sessionId, () async {});
      }
      EgressProbeService.endTaskExecution();
      taskInProgress = false;
    }
  }

  Future<void> _waitForVpn(String expectedRoutingSessionId) async {
    for (var attempt = 0; attempt < 50; attempt += 1) {
      final status = await NetShareVpnBridge.getStatus();
      if (status.matchesConnectedSession(expectedRoutingSessionId) &&
          await NetShareVpnBridge.isNetworkReady()) {
        return;
      }
      if (status.state == VpnState.revoked) {
        throw StateError('Android VPN permission was revoked');
      }
      await Future<void>.delayed(const Duration(milliseconds: 100));
    }
    throw TimeoutException('VpnService did not become ready');
  }

  Future<void> _waitForVpnStopped() async {
    for (var attempt = 0; attempt < 50; attempt += 1) {
      final status = await NetShareVpnBridge.getStatus();
      if (!status.isRunning && status.state != VpnState.connecting) return;
      await Future<void>.delayed(const Duration(milliseconds: 100));
    }
    throw TimeoutException('Previous VpnService did not stop');
  }

  Future<void> releaseVpn() =>
      AndroidWebRtcService.vpnLease.release(sessionId, () async {
        await NetShareVpnBridge.stopService().catchError(
          (_) => <String, dynamic>{},
        );
      });

  Map<String, dynamic> _taskFailure(
    AuthorizedTaskRequest task,
    String error, {
    int legacyStatus = 500,
  }) {
    if (task.serviceType == BrowserPageInspectAuthorization.serviceType) {
      final authorization = task.browserPageInspect;
      final viewport = authorization?.viewport ??
          const BrowserViewport(
            width: 1365,
            height: 768,
            deviceScaleFactor: 1,
          );
      return BrowserPageInspectResult(
        success: false,
        finalUrl: task.targetUrl,
        httpStatus: 0,
        pageTitle: null,
        viewport: viewport,
        textContent: null,
        textSizeBytes: 0,
        screenshotArtifact: null,
        resourceCount: 0,
        blockedResourceCount: 0,
        transferredBytes: 0,
        ttfbMs: 0,
        pageLoadTimeMs: 0,
        totalTimeMs: 0,
        error: error.length > 500 ? error.substring(0, 500) : error,
        executedAt: DateTime.now().toUtc(),
      ).toPayload(
        taskId: task.taskId,
        sessionId: sessionId,
        nodeId: nodeId,
        targetRegion: task.targetRegion,
      );
    }
    if (task.serviceType == SslCheckAuthorization.serviceType) {
      return SslCheckResult(
        success: false,
        finalUrl: task.targetUrl,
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
        totalTimeMs: 0,
        downloadMB: 0,
        uploadMB: 0,
        tunForwarding: null,
        error: error.length > 500 ? error.substring(0, 500) : error,
        executedAt: DateTime.now().toUtc(),
      ).toPayload(
        taskId: task.taskId,
        sessionId: sessionId,
        nodeId: nodeId,
        targetRegion: task.targetRegion,
      );
    }
    if (task.serviceType == IntelligenceDocumentFetchAuthorization.serviceType) {
      return IntelligenceDocumentFetchResult(
        success: false,
        httpStatus: 0,
        content: null,
        documentArtifact: null,
        contentType: null,
        finalUrl: task.targetUrl,
        responseSizeBytes: 0,
        ttfbMs: 0,
        totalTimeMs: 0,
        downloadMB: 0,
        uploadMB: 0,
        error: error.length > 500 ? error.substring(0, 500) : error,
        executedAt: DateTime.now().toUtc(),
      ).toPayload(
        taskId: task.taskId,
        sessionId: sessionId,
        nodeId: nodeId,
        targetRegion: task.targetRegion,
      );
    }
    if (task.serviceType != 'PUBLIC_DATA_FETCH') {
      return _failurePayload(task.taskId, legacyStatus, error);
    }
    return PublicDataFetchResult(
      success: false,
      httpStatus: 0,
      content: null,
      contentType: null,
      finalUrl: task.targetUrl,
      responseSizeBytes: 0,
      ttfbMs: 0,
      totalTimeMs: 0,
      downloadMB: 0,
      uploadMB: 0,
      error: error.length > 500 ? error.substring(0, 500) : error,
      executedAt: DateTime.now().toUtc(),
    ).toPayload(
      taskId: task.taskId,
      sessionId: sessionId,
      nodeId: nodeId,
      targetRegion: task.targetRegion,
    );
  }

  Map<String, dynamic> _failurePayload(
    String taskId,
    int statusCode,
    String message,
  ) => {
    'taskId': taskId,
    'success': false,
    'statusCode': 0,
    'latencyMs': 0,
    'bandwidthUsedMB': 0,
    'downloadBandwidthMB': 0,
    'uploadBandwidthMB': 0,
    'packetLoss': null,
    'successRate': 0,
    'resultData': {'error': message, 'errorCode': statusCode},
    'completedAt': DateTime.now().toUtc().toIso8601String(),
  };

  Future<void> send(String type, Map<String, dynamic> payload) async {
    final channel = dataChannel;
    if (channel == null) throw StateError('DataChannel is unavailable');
    final messages = AndroidWebRtcService.encodeAndChunkMessage(
      protocol,
      sessionId,
      type,
      payload,
    );
    for (final raw in messages) {
      await channel.send(RTCDataChannelMessage(raw));
    }
  }

  void fail(String reason) {
    if (disposed || _terminating) return;
    _terminating = true;
    connectTimer?.cancel();
    connectTimer = null;
    fetchCancellation?.cancel();
    browserCancellation?.cancel();
    if (lifecycle.state == SecureRouteState.resultSent) {
      unawaited(AndroidWebRtcService.closeSession(sessionId));
      return;
    }
    if (lifecycle.state != SecureRouteState.failed &&
        lifecycle.state != SecureRouteState.closed) {
      lifecycle.transition(SecureRouteState.failed);
    }
    AndroidWebRtcService.onLog?.call('Secure route failure: $reason');
    emit('webrtc:close', {
      'routingSessionId': sessionId,
      'authToken': authToken,
      'reason': reason,
    });
    unawaited(AndroidWebRtcService.closeSession(sessionId));
  }

  Future<void> dispose() async {
    if (disposed) return;
    disposed = true;
    _terminating = true;
    connectTimer?.cancel();
    connectTimer = null;
    fetchCancellation?.cancel();
    browserCancellation?.cancel();
    if (lifecycle.state == SecureRouteState.executing) {
      lifecycle.transition(SecureRouteState.failed);
    }
    if (lifecycle.state != SecureRouteState.closed) {
      lifecycle.transition(SecureRouteState.closed);
    }
    peerConnection.onIceCandidate = null;
    peerConnection.onDataChannel = null;
    peerConnection.onIceConnectionState = null;
    peerConnection.onConnectionState = null;
    dataChannel?.onMessage = null;
    dataChannel?.onDataChannelState = null;
    await releaseVpn();
    try {
      await dataChannel?.close();
    } catch (_) {}
    try {
      await peerConnection.close();
    } catch (_) {}
    try {
      await peerConnection.dispose();
    } catch (_) {}
    protocol.clear();
  }
}

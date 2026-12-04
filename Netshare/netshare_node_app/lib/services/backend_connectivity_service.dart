import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../core/config/backend_config.dart';

enum BackendConnectionState {
  checking,
  connected,
  starting,
  unreachable,
  timedOut,
  authenticationRequired,
  unavailable,
}

@immutable
class BackendConnectionSnapshot {
  final BackendConnectionState state;
  final String message;
  final DateTime checkedAt;
  final int attempts;

  const BackendConnectionSnapshot({
    required this.state,
    required this.message,
    required this.checkedAt,
    this.attempts = 0,
  });

  bool get isConnected => state == BackendConnectionState.connected;
}

class BackendConnectivityService {
  BackendConnectivityService({
    http.Client? client,
    this.requestTimeout = const Duration(seconds: 4),
    this.maxAttempts = 3,
    this.initialBackoff = const Duration(milliseconds: 350),
    Future<void> Function(Duration)? delay,
  }) : _clientFactory = client == null ? http.Client.new : (() => client),
       _ownsProbeClients = client == null,
       _delay = delay ?? Future<void>.delayed;

  static final BackendConnectivityService instance =
      BackendConnectivityService();

  final http.Client Function() _clientFactory;
  final bool _ownsProbeClients;
  final Duration requestTimeout;
  final int maxAttempts;
  final Duration initialBackoff;
  final Future<void> Function(Duration) _delay;
  int _generation = 0;
  http.Client? _activeProbeClient;

  final ValueNotifier<BackendConnectionSnapshot> status = ValueNotifier(
    BackendConnectionSnapshot(
      state: BackendConnectionState.checking,
      message: 'Checking backend connection…',
      checkedAt: DateTime.fromMillisecondsSinceEpoch(0),
    ),
  );

  Future<BackendConnectionSnapshot> check({bool retry = true}) async {
    cancelObsoleteChecks();
    final generation = ++_generation;
    final probeClient = _clientFactory();
    _activeProbeClient = probeClient;
    _publish(
      BackendConnectionState.checking,
      'Checking backend connection…',
      attempts: 0,
      generation: generation,
    );

    final attempts = retry ? maxAttempts : 1;
    BackendConnectionSnapshot? latest;
    try {
      for (var attempt = 1; attempt <= attempts; attempt++) {
        latest = await _probe(probeClient, attempt);
        if (generation != _generation) return status.value;
        if (latest.isConnected ||
            latest.state == BackendConnectionState.authenticationRequired) {
          status.value = latest;
          return latest;
        }
        if (attempt < attempts) {
          _publish(
            latest.state == BackendConnectionState.starting
                ? BackendConnectionState.starting
                : BackendConnectionState.checking,
            latest.state == BackendConnectionState.starting
                ? 'Backend starting… retrying.'
                : 'Connection interrupted. Retrying…',
            attempts: attempt,
            generation: generation,
          );
          await _delay(initialBackoff * (1 << (attempt - 1)));
          if (generation != _generation) return status.value;
        }
      }

      status.value = latest!;
      return latest;
    } finally {
      if (identical(_activeProbeClient, probeClient)) {
        _activeProbeClient = null;
      }
      if (_ownsProbeClients) probeClient.close();
    }
  }

  void cancelObsoleteChecks() {
    _generation++;
    final active = _activeProbeClient;
    _activeProbeClient = null;
    if (_ownsProbeClients) active?.close();
  }

  void markAuthenticationRequired() {
    cancelObsoleteChecks();
    status.value = BackendConnectionSnapshot(
      state: BackendConnectionState.authenticationRequired,
      message: 'Authentication required. Sign in again.',
      checkedAt: DateTime.now(),
    );
  }

  void markConnected() {
    cancelObsoleteChecks();
    status.value = BackendConnectionSnapshot(
      state: BackendConnectionState.connected,
      message: 'Connected successfully.',
      checkedAt: DateTime.now(),
    );
  }

  Future<BackendConnectionSnapshot> _probe(
    http.Client client,
    int attempt,
  ) async {
    try {
      final live = await client
          .get(BackendConfig.liveHealthUri)
          .timeout(requestTimeout);
      if (live.statusCode == 401 || live.statusCode == 403) {
        return _snapshot(
          BackendConnectionState.authenticationRequired,
          'Authentication required by the backend health endpoint.',
          attempt,
        );
      }
      if (live.statusCode == 503) {
        return _snapshot(
          BackendConnectionState.starting,
          'Backend starting. Readiness checks are not complete.',
          attempt,
        );
      }
      if (live.statusCode < 200 || live.statusCode >= 300) {
        return _snapshot(
          BackendConnectionState.unavailable,
          'Backend unavailable (HTTP ${live.statusCode}).',
          attempt,
        );
      }

      final ready = await client
          .get(BackendConfig.readyHealthUri)
          .timeout(requestTimeout);
      if (ready.statusCode >= 200 && ready.statusCode < 300) {
        return _snapshot(
          BackendConnectionState.connected,
          'Connected successfully.',
          attempt,
        );
      }
      if (ready.statusCode == 503) {
        return _snapshot(
          BackendConnectionState.starting,
          'Backend starting. Database or transaction readiness is pending.',
          attempt,
        );
      }
      if (ready.statusCode == 401 || ready.statusCode == 403) {
        return _snapshot(
          BackendConnectionState.authenticationRequired,
          'Authentication required by the backend health endpoint.',
          attempt,
        );
      }
      return _snapshot(
        BackendConnectionState.unavailable,
        'Backend unavailable (HTTP ${ready.statusCode}).',
        attempt,
      );
    } on TimeoutException {
      return _snapshot(
        BackendConnectionState.timedOut,
        'Connection timed out.',
        attempt,
      );
    } on SocketException {
      return _snapshot(
        BackendConnectionState.unreachable,
        kIsWeb
            ? 'Backend unreachable. Ensure backend server is running on port 8000.'
            : 'Backend unreachable. Check USB and ADB reverse.',
        attempt,
      );
    } on http.ClientException {
      return _snapshot(
        BackendConnectionState.unreachable,
        kIsWeb
            ? 'Backend unreachable. Ensure backend server is running on port 8000.'
            : 'Backend unreachable. Check USB and ADB reverse.',
        attempt,
      );
    } catch (_) {
      return _snapshot(
        BackendConnectionState.unreachable,
        kIsWeb
            ? 'Backend unreachable. Ensure backend server is running on port 8000.'
            : 'Backend unreachable. Check USB and ADB reverse.',
        attempt,
      );
    }
  }

  BackendConnectionSnapshot _snapshot(
    BackendConnectionState state,
    String message,
    int attempts,
  ) => BackendConnectionSnapshot(
    state: state,
    message: message,
    checkedAt: DateTime.now(),
    attempts: attempts,
  );

  void _publish(
    BackendConnectionState state,
    String message, {
    required int attempts,
    required int generation,
  }) {
    if (generation != _generation) return;
    status.value = _snapshot(state, message, attempts);
  }

  void dispose() {
    cancelObsoleteChecks();
    status.dispose();
  }
}

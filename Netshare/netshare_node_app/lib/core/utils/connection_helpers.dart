import 'package:flutter/foundation.dart';

import '../config/backend_config.dart';
import '../../services/api_service.dart';
import '../../services/backend_connectivity_service.dart';

/// User-facing connection categories required across Node UI screens.
enum NodeConnectionCategory {
  connecting,
  connected,
  reconnecting,
  offline,
  backendUnavailable,
  authenticationRequired,
}

NodeConnectionCategory classifyConnection(
  BackendConnectionSnapshot snapshot, {
  bool isSocketConnected = false,
  bool isParticipating = false,
  bool hasNetworkConnectivity = true,
}) {
  if (!hasNetworkConnectivity) return NodeConnectionCategory.offline;
  switch (snapshot.state) {
    case BackendConnectionState.checking:
      return isParticipating && !isSocketConnected
          ? NodeConnectionCategory.reconnecting
          : NodeConnectionCategory.connecting;
    case BackendConnectionState.starting:
      return NodeConnectionCategory.reconnecting;
    case BackendConnectionState.connected:
      if (isParticipating && !isSocketConnected) {
        return NodeConnectionCategory.reconnecting;
      }
      return NodeConnectionCategory.connected;
    case BackendConnectionState.authenticationRequired:
      return NodeConnectionCategory.authenticationRequired;
    case BackendConnectionState.unreachable:
      return NodeConnectionCategory.offline;
    case BackendConnectionState.timedOut:
    case BackendConnectionState.unavailable:
      return NodeConnectionCategory.backendUnavailable;
  }
}

String connectionCategoryLabel(NodeConnectionCategory category) {
  switch (category) {
    case NodeConnectionCategory.connecting:
      return 'Connecting';
    case NodeConnectionCategory.connected:
      return 'Connected';
    case NodeConnectionCategory.reconnecting:
      return 'Reconnecting';
    case NodeConnectionCategory.offline:
      return 'Offline';
    case NodeConnectionCategory.backendUnavailable:
      return 'Backend unavailable';
    case NodeConnectionCategory.authenticationRequired:
      return 'Authentication required';
  }
}

String connectionCategorySubtitle(NodeConnectionCategory category) {
  switch (category) {
    case NodeConnectionCategory.connecting:
      return 'Checking connection to NetShare...';
    case NodeConnectionCategory.connected:
      return 'Connected to NetShare services';
    case NodeConnectionCategory.reconnecting:
      return 'Reconnecting to NetShare...';
    case NodeConnectionCategory.offline:
      return 'Unable to reach NetShare. Check your connection and retry.';
    case NodeConnectionCategory.backendUnavailable:
      return 'Service temporarily unavailable. Please retry shortly.';
    case NodeConnectionCategory.authenticationRequired:
      return 'Session expired. Sign in again to continue.';
  }
}

/// Converts exceptions into safe, plain-language user copy without exposing
/// localhost URLs, stack traces, or raw JSON infrastructure payloads.
String userFriendlyError(Object? error, {String fallback = 'Unable to complete request. Please try again.'}) {
  if (error == null) return fallback;
  if (error is ApiException) {
    switch (error.kind) {
      case ApiFailureKind.authenticationRequired:
        return 'Session expired. Please sign in again.';
      case ApiFailureKind.timedOut:
        return 'Connection timed out. Please check your connection and retry.';
      case ApiFailureKind.unreachable:
        return 'Unable to reach NetShare. Check your connection and retry.';
      case ApiFailureKind.unavailable:
        return 'Service temporarily unavailable. Please try again shortly.';
      default:
        final msg = error.message.trim();
        if (msg.isNotEmpty && !_looksTechnicalOrInternal(msg)) {
          return msg;
        }
        return fallback;
    }
  }

  var text = error.toString().trim();
  for (final prefix in const ['Exception: ', 'StateError: ', 'ApiException: ']) {
    if (text.startsWith(prefix)) {
      text = text.substring(prefix.length).trim();
    }
  }
  if (text.isEmpty || _looksTechnicalOrInternal(text)) {
    return fallback;
  }
  return text;
}

bool _looksTechnicalOrInternal(String msg) {
  final lower = msg.toLowerCase();
  return lower.contains('127.0.0.1') ||
      lower.contains('10.0.2.2') ||
      lower.contains('localhost') ||
      lower.contains('socketexception') ||
      lower.contains('clientexception') ||
      lower.contains('stacktrace') ||
      lower.contains('<html') ||
      lower.contains('errno');
}

bool isConnectivityError(Object? error) {
  if (error is ApiException) {
    return error.kind == ApiFailureKind.unreachable ||
        error.kind == ApiFailureKind.timedOut ||
        error.kind == ApiFailureKind.unavailable;
  }
  return true;
}

bool isAuthError(Object? error) {
  return error is ApiException &&
      error.kind == ApiFailureKind.authenticationRequired;
}

/// Strictly non-release diagnostic metadata for developer troubleshooting.
Map<String, String> buildDevConnectionDiagnostics() {
  if (kReleaseMode) return const {};
  const explicitUrl = String.fromEnvironment('NETSHARE_API_URL');
  final hasTunnel = explicitUrl.contains('trycloudflare.com') || explicitUrl.isNotEmpty;
  final targetMode = hasTunnel
      ? 'Tunnel / Custom (${BackendConfig.environment.name.toUpperCase()})'
      : BackendConfig.environment.name.toUpperCase();
  return {
    'Transport Mode': targetMode,
    'API Endpoint': BackendConfig.apiBaseUrl,
    'Socket Origin': BackendConfig.socketOrigin,
    if (!hasTunnel && BackendConfig.environment == NetShareEnvironment.usb)
      'USB Hint': 'Run: adb reverse tcp:8000 tcp:8000',
  };
}

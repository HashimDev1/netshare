import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

import '../core/config/backend_config.dart';
import 'api_service.dart';
import 'page_load_settings.dart';
import 'secure_routing_protocol.dart';

/// Real-device page load (performance_testing, performanceProfile "pageload").
///
/// Runs PerformancePageLoadRenderer.kt over the active task tunnel, uploads the final
/// PNG and filmstrip frames through the screenshot artifact flow (role "final" /
/// "frame"), and returns the task_result payload. Values the WebView could not
/// measure are sent as null, never 0.
class PageLoadFailure implements Exception {
  final String message;
  const PageLoadFailure(this.message);
  @override
  String toString() => message;
}

class PageLoadArtifactUploader {
  final http.Client? client;
  PageLoadArtifactUploader({this.client});

  Future<Map<String, dynamic>> upload({
    required String taskId,
    required String nodeId,
    required String routingSessionId,
    required Uint8List bytes,
    required String sha256,
    required String contentType,
    required String role,
    int? frameIndex,
    int? timestampMs,
  }) async {
    final token = await ApiService.getToken();
    if (token == null || token.isEmpty) {
      throw const PageLoadFailure('Node authentication token missing for artifact upload');
    }
    final httpClient = client ?? http.Client();
    final ownsClient = client == null;
    try {
      final grantRes = await httpClient
          .post(
            BackendConfig.apiUri('/tasks/$taskId/browser-artifacts/upload-grant'),
            headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer $token'},
            body: jsonEncode({
              'nodeId': nodeId,
              'routingSessionId': routingSessionId,
              'contentType': contentType,
              'sizeBytes': bytes.length,
              'sha256': sha256,
              'role': role,
              'frameIndex': ?frameIndex,
              'timestampMs': ?timestampMs,
            }),
          )
          .timeout(const Duration(seconds: 15));
      if (grantRes.statusCode != 201) {
        throw PageLoadFailure('Artifact upload grant rejected (${grantRes.statusCode})');
      }
      final grant = jsonDecode(grantRes.body) as Map<String, dynamic>;
      final upload = grant['upload'] as Map<String, dynamic>?;
      final grantToken = upload?['grantToken']?.toString() ?? '';
      final path = upload?['path']?.toString() ?? '';
      if (grantToken.isEmpty || path.isEmpty) {
        throw const PageLoadFailure('Malformed artifact upload grant response');
      }
      final putRes = await httpClient
          .put(
            BackendConfig.serverOrigin.resolve(path),
            headers: {
              'Authorization': 'Bearer $token',
              'X-NetShare-Artifact-Grant': grantToken,
              'Content-Type': contentType,
            },
            body: bytes,
          )
          .timeout(const Duration(seconds: 20));
      if (putRes.statusCode != 201) {
        throw PageLoadFailure('Artifact upload failed (${putRes.statusCode})');
      }
      final stored = (jsonDecode(putRes.body) as Map<String, dynamic>)['artifact'];
      if (stored is! Map) throw const PageLoadFailure('Artifact upload returned no metadata');
      return Map<String, dynamic>.from(stored);
    } finally {
      if (ownsClient) httpClient.close();
    }
  }
}

class PageLoadExecutor {
  static const MethodChannel _channel = MethodChannel('io.netshare.node/page_load');
  final PageLoadArtifactUploader uploader;

  PageLoadExecutor({PageLoadArtifactUploader? uploader})
      : uploader = uploader ?? PageLoadArtifactUploader();

  /// Owner consent + network check. Returns a refusal reason, or null when allowed.
  static Future<String?> refusalReason(Map<String, dynamic> nativeNetwork) async {
    if (!await PageLoadSettings.isAllowed()) {
      return 'Node owner has not enabled full page-load tests';
    }
    final networkType = nativeNetwork['networkType']?.toString().toLowerCase() ?? 'unknown';
    if (await PageLoadSettings.isWifiOnly() && networkType != 'wifi') {
      return 'Page-load tests are limited to Wi-Fi on this node';
    }
    return null;
  }

  Future<Map<String, dynamic>> execute(
    AuthorizedTaskRequest task, {
    required String nodeId,
    required List<String> installedIps,
  }) async {
    final auth = task.pageLoad!;
    final raw = await _channel.invokeMapMethod<String, dynamic>('loadPage', {
          'targetUrl': task.targetUrl,
          'routingSessionId': task.routingSessionId,
          'authorizedHost': task.authorizedHost,
          'installedIps': installedIps,
          'timeoutMs': auth.timeoutMs,
          'maxRequests': auth.maxRequests,
          'maxBytes': auth.maxBytes,
          'captureFilmstrip': auth.captureFilmstrip,
        }) ??
        const <String, dynamic>{};

    final success = raw['success'] == true;
    Map<String, dynamic>? finalArtifact;
    final filmstrip = <Map<String, dynamic>>[];
    String? artifactError;

    if (success) {
      try {
        final png = raw['finalPng'];
        final pngSha = raw['finalPngSha256']?.toString();
        if (png is Uint8List && pngSha != null) {
          finalArtifact = await uploader.upload(
            taskId: task.taskId,
            nodeId: nodeId,
            routingSessionId: task.routingSessionId,
            bytes: png,
            sha256: pngSha,
            contentType: 'image/png',
            role: 'final',
          );
        }
        final frames = raw['frames'];
        if (frames is List) {
          for (var i = 0; i < frames.length && i < 10; i += 1) {
            final f = frames[i];
            if (f is! Map) continue;
            final bytes = f['bytes'];
            final sha = f['sha256']?.toString();
            final timing = (f['timingMs'] as num?)?.toInt();
            if (bytes is! Uint8List || sha == null) continue;
            final ref = await uploader.upload(
              taskId: task.taskId,
              nodeId: nodeId,
              routingSessionId: task.routingSessionId,
              bytes: bytes,
              sha256: sha,
              contentType: f['contentType']?.toString() ?? 'image/jpeg',
              role: 'frame',
              frameIndex: i,
              timestampMs: timing,
            );
            filmstrip.add({...ref, 'frameIndex': i, 'timingMs': timing});
          }
        }
      } catch (e) {
        // Metrics are still valid without images; record why images are missing.
        artifactError = e.toString();
      }
    }

    final totalBytes = (raw['totalBytes'] as num?)?.toInt() ?? 0;
    final metrics = raw['metrics'] is Map ? Map<String, dynamic>.from(raw['metrics'] as Map) : <String, dynamic>{};
    final httpStatus = (raw['httpStatus'] as num?)?.toInt() ?? 0;
    final pageFinishedMs = (raw['pageFinishedMs'] as num?)?.toInt();
    final executedAt = DateTime.now().toUtc().toIso8601String();
    final error = raw['error']?.toString();

    return {
      'contractVersion': PageLoadAuthorization.version,
      'serviceType': 'performance_testing',
      'performanceProfile': 'pageload',
      'taskId': task.taskId,
      'routingSessionId': task.routingSessionId,
      'nodeId': nodeId,
      'executedAt': executedAt,
      'success': success,
      'successRate': success ? 100 : 0,
      'statusCode': httpStatus,
      // Summary field must be numeric; the true value (or null) stays in pageLoad.pageFinishedMs.
      'latencyMs': pageFinishedMs ?? 0,
      'bandwidthUsedMB': totalBytes / (1024 * 1024),
      'uploadBandwidthMB': 0,
      'packetLoss': null,
      'targetRegion': task.targetRegion,
      'resultData': {
        'pageLoad': {
          'contractVersion': PageLoadAuthorization.version,
          'finalUrl': raw['finalUrl']?.toString() ?? task.targetUrl,
          'httpStatus': httpStatus,
          'injectionMethod': raw['injectionMethod']?.toString() ?? 'none',
          'metrics': metrics,
          'requests': raw['requests'] is List ? raw['requests'] : const [],
          'totalRequests': (raw['totalRequests'] as num?)?.toInt() ?? 0,
          'totalBytes': totalBytes,
          'limitsHit': raw['limitsHit'] is List ? raw['limitsHit'] : const [],
          'pageFinishedMs': pageFinishedMs,
          'device': raw['device'] is Map ? raw['device'] : const {},
          'finalScreenshotArtifact': finalArtifact,
          'filmstrip': filmstrip,
          'artifactError': artifactError,
          'error': error,
        },
        'executions': [
          {
            'execution': 1,
            'success': success,
            'statusCode': httpStatus,
            'latencyMs': pageFinishedMs,
            'ttfbMs': metrics['ttfbMs'],
            'responseSizeBytes': totalBytes,
            'completedAt': executedAt,
            'error': error,
          }
        ],
        'error': ?error,
      },
    };
  }
}

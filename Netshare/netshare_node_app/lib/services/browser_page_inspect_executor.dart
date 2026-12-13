import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

import '../core/config/backend_config.dart';
import 'api_service.dart';
import 'public_data_fetch_executor.dart';
import 'secure_routing_protocol.dart';

typedef BrowserDnsLookup = Future<List<InternetAddress>> Function(String host);

/// Native Android Chromium WebView rendering with TUN-pinned request
/// interception via [BrowserInspectRenderer] and [NetShareVpnService].
const bool browserPageInspectNetworkedRenderingAvailable = true;

class BrowserPageInspectFailure implements Exception {
  final String message;
  const BrowserPageInspectFailure(this.message);

  @override
  String toString() => message;
}

class BrowserPageInspectCancellation {
  bool _cancelled = false;
  bool get isCancelled => _cancelled;

  void cancel() => _cancelled = true;

  void check() {
    if (_cancelled) {
      throw const BrowserPageInspectFailure('Authorized route interrupted');
    }
  }
}

enum BrowserResourceKind { navigation, redirect, subresource, serviceWorker }

/// Describes an allowed request after DNS answers are pinned to routes already
/// installed for the task. It does not open a socket.
class AuthorizedBrowserResource {
  final Uri uri;
  final List<InternetAddress> pinnedIps;
  final BrowserResourceKind kind;

  const AuthorizedBrowserResource({
    required this.uri,
    required this.pinnedIps,
    required this.kind,
  });
}

/// Models the required native WebView/Chromium request broker. All request
/// kinds, including redirects and service-worker fetches, use this same policy.
class BrowserResourceBroker {
  final BrowserDnsLookup dnsLookup;
  final bool taskScopedEgressEnforced;

  BrowserResourceBroker({
    BrowserDnsLookup? dnsLookup,
    this.taskScopedEgressEnforced = false,
  }) : dnsLookup = dnsLookup ?? InternetAddress.lookup;

  Future<AuthorizedBrowserResource> authorize({
    required Uri uri,
    required BrowserPageInspectAuthorization authorization,
    required BrowserResourceKind kind,
    required Iterable<String> installedIps,
    Duration timeout = const Duration(seconds: 5),
  }) async {
    // Check this before DNS so an unavailable native policy can never leak a
    // browser lookup or socket onto the physical network.
    if (!taskScopedEgressEnforced) {
      throw const BrowserPageInspectFailure(
        'Browser network policy is unavailable; rendering is blocked',
      );
    }
    final source = Uri.tryParse(authorization.targetUrl);
    if (source == null) {
      throw const BrowserPageInspectFailure('Invalid browser task target');
    }
    final authorizationError = PublicDataFetchExecutor.validateUrl(
      uri,
      authorizedHost: source.host,
      authorizedPort: 443,
    );
    if (authorizationError != null || !_sameOrigin(source, uri)) {
      throw const BrowserPageInspectFailure(
        'Browser resource escaped the authorized HTTPS origin',
      );
    }

    List<InternetAddress> answers;
    try {
      answers = await dnsLookup(uri.host).timeout(timeout);
    } on TimeoutException {
      throw const BrowserPageInspectFailure('Browser DNS lookup timed out');
    } catch (error) {
      if (error is BrowserPageInspectFailure) rethrow;
      throw const BrowserPageInspectFailure('Browser DNS lookup failed');
    }
    final installed = installedIps.toSet();
    if (answers.isEmpty ||
        answers.any(
          (ip) =>
              ip.type != InternetAddressType.IPv4 ||
              !PublicDataFetchExecutor.isPublicAddress(ip) ||
              !installed.contains(ip.address),
        )) {
      throw const BrowserPageInspectFailure(
        'Browser DNS destination is not an installed public task route',
      );
    }
    return AuthorizedBrowserResource(uri: uri, pinnedIps: answers, kind: kind);
  }

  static bool _sameOrigin(Uri first, Uri second) =>
      first.scheme == 'https' &&
      second.scheme == 'https' &&
      first.host.toLowerCase() == second.host.toLowerCase() &&
      first.port == second.port;
}

class BrowserScreenshotCapturePreparation {
  const BrowserScreenshotCapturePreparation();

  BrowserScreenshotPlan prepare(BrowserPageInspectAuthorization authorization) =>
      BrowserScreenshotPlan(
        captureRequested: authorization.captureScreenshot,
        dataChannelTransferAllowed: false,
        artifactReference: null,
      );
}

class BrowserScreenshotPlan {
  final bool captureRequested;
  final bool dataChannelTransferAllowed;
  final Map<String, dynamic>? artifactReference;

  const BrowserScreenshotPlan({
    required this.captureRequested,
    required this.dataChannelTransferAllowed,
    required this.artifactReference,
  });
}

class BrowserRenderedCapture {
  final bool success;
  final String finalUrl;
  final int httpStatus;
  final String? pageTitle;
  final String? textContent;
  final Uint8List? pngBytes;
  final String? pngSha256;
  final int resourceCount;
  final int blockedResourceCount;
  final int transferredBytes;
  final int ttfbMs;
  final int pageLoadTimeMs;
  final int totalTimeMs;
  final String? error;
  final String? contentType;
  final Map<String, String>? responseHeaders;
  final List<Map<String, dynamic>>? redirectHistory;
  final List<String>? blockedResources;
  final List<Map<String, dynamic>>? resources;
  final List<Map<String, dynamic>>? browserErrors;
  final Map<String, dynamic>? layoutMetrics;
  final Map<String, dynamic>? timingBreakdown;
  final String? htmlSnapshot;
  final Map<String, dynamic>? accessibilityAudit;

  const BrowserRenderedCapture({
    required this.success,
    required this.finalUrl,
    required this.httpStatus,
    this.pageTitle,
    this.textContent,
    this.pngBytes,
    this.pngSha256,
    required this.resourceCount,
    required this.blockedResourceCount,
    required this.transferredBytes,
    required this.ttfbMs,
    required this.pageLoadTimeMs,
    required this.totalTimeMs,
    this.error,
    this.contentType,
    this.responseHeaders,
    this.redirectHistory,
    this.blockedResources,
    this.resources,
    this.browserErrors,
    this.layoutMetrics,
    this.timingBreakdown,
    this.htmlSnapshot,
    this.accessibilityAudit,
  });
}

abstract class BrowserRenderer {
  Future<BrowserRenderedCapture> render({
    required AuthorizedTaskRequest task,
    required BrowserPageInspectAuthorization authorization,
    required List<String> installedIps,
  });
}

abstract class BrowserScreenshotUploader {
  Future<Map<String, dynamic>> upload({
    required String taskId,
    required String nodeId,
    required String routingSessionId,
    required Uint8List pngBytes,
    required String sha256,
  });
}

class NativeAndroidBrowserRenderer implements BrowserRenderer {
  static const MethodChannel _channel = MethodChannel(
    'io.netshare.node/browser_inspect',
  );

  @override
  Future<BrowserRenderedCapture> render({
    required AuthorizedTaskRequest task,
    required BrowserPageInspectAuthorization authorization,
    required List<String> installedIps,
  }) async {
    final raw = await _channel.invokeMapMethod<String, dynamic>('inspectPage', {
      'targetUrl': task.targetUrl,
      'routingSessionId': task.routingSessionId,
      'authorizedHost': task.authorizedHost,
      'authorizedPort': task.authorizedPort,
      'installedIps': installedIps,
      'width': authorization.viewport.width,
      'height': authorization.viewport.height,
      'deviceScaleFactor': authorization.viewport.deviceScaleFactor,
      'pageLoadTimeoutMs': authorization.pageLoadTimeoutMs,
      'maxTextBytes': authorization.allowedTextBytes,
      'captureScreenshot': authorization.captureScreenshot,
      'runAccessibilityAudit': authorization.runAccessibilityAudit,
      'maxScreenshotBytes': BrowserPageInspectAuthorization.maxScreenshotBytes,
      'maxResources': BrowserPageInspectAuthorization.maxResources,
      'maxTotalBytes': BrowserPageInspectAuthorization.maxTotalBytes,
    });
    if (raw == null) {
      throw const BrowserPageInspectFailure(
        'Native Android browser renderer returned no response',
      );
    }
    final rawPng = raw['pngBytes'];
    Uint8List? pngBytes;
    if (rawPng is Uint8List) {
      pngBytes = rawPng;
    } else if (rawPng is List) {
      pngBytes = Uint8List.fromList(rawPng.cast<int>());
    }
    return BrowserRenderedCapture(
      success: raw['success'] == true,
      finalUrl: raw['finalUrl']?.toString() ?? task.targetUrl,
      httpStatus: (raw['httpStatus'] as num?)?.toInt() ?? 0,
      pageTitle: raw['pageTitle']?.toString(),
      textContent: raw['textContent']?.toString(),
      pngBytes: pngBytes,
      pngSha256: raw['pngSha256']?.toString(),
      resourceCount: (raw['resourceCount'] as num?)?.toInt() ?? 0,
      blockedResourceCount: (raw['blockedResourceCount'] as num?)?.toInt() ?? 0,
      transferredBytes: (raw['transferredBytes'] as num?)?.toInt() ?? 0,
      ttfbMs: (raw['ttfbMs'] as num?)?.toInt() ?? 0,
      pageLoadTimeMs: (raw['pageLoadTimeMs'] as num?)?.toInt() ?? 0,
      totalTimeMs: (raw['totalTimeMs'] as num?)?.toInt() ?? 0,
      error: raw['error']?.toString(),
      contentType: raw['contentType']?.toString(),
      responseHeaders: raw['responseHeaders'] is Map
          ? Map<String, String>.from(
              (raw['responseHeaders'] as Map).map(
                (k, v) => MapEntry(k.toString(), v?.toString() ?? ''),
              ),
            )
          : null,
      redirectHistory: raw['redirectHistory'] is List
          ? (raw['redirectHistory'] as List)
              .whereType<Map>()
              .map((m) => Map<String, dynamic>.from(m))
              .toList()
          : null,
      blockedResources: raw['blockedResources'] is List
          ? (raw['blockedResources'] as List).map((e) => e.toString()).toList()
          : null,
      resources: raw['resources'] is List
          ? (raw['resources'] as List)
              .whereType<Map>()
              .map((m) => Map<String, dynamic>.from(m))
              .toList()
          : null,
      browserErrors: raw['browserErrors'] is List
          ? (raw['browserErrors'] as List)
              .whereType<Map>()
              .map((m) => Map<String, dynamic>.from(m))
              .toList()
          : null,
      layoutMetrics: raw['layoutMetrics'] is Map
          ? Map<String, dynamic>.from(raw['layoutMetrics'] as Map)
          : null,
      timingBreakdown: raw['timingBreakdown'] is Map
          ? Map<String, dynamic>.from(raw['timingBreakdown'] as Map)
          : null,
      htmlSnapshot: raw['htmlContent']?.toString(),
      accessibilityAudit: raw['accessibilityAudit'] is Map
          ? Map<String, dynamic>.from(raw['accessibilityAudit'] as Map)
          : null,
    );
  }
}

class HttpScreenshotUploader implements BrowserScreenshotUploader {
  final http.Client? client;

  HttpScreenshotUploader({this.client});

  @override
  Future<Map<String, dynamic>> upload({
    required String taskId,
    required String nodeId,
    required String routingSessionId,
    required Uint8List pngBytes,
    required String sha256,
  }) async {
    final token = await ApiService.getToken();
    if (token == null || token.isEmpty) {
      throw const BrowserPageInspectFailure(
        'Node authentication token missing for screenshot upload',
      );
    }
    final httpClient = client ?? http.Client();
    final ownsClient = client == null;
    try {
      final grantUri = BackendConfig.apiUri(
        '/tasks/$taskId/browser-artifacts/upload-grant',
      );
      final grantRes = await httpClient
          .post(
            grantUri,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
            },
            body: jsonEncode({
              'nodeId': nodeId,
              'routingSessionId': routingSessionId,
              'contentType': 'image/png',
              'sizeBytes': pngBytes.length,
              'sha256': sha256,
            }),
          )
          .timeout(const Duration(seconds: 15));
      if (grantRes.statusCode != 201) {
        throw BrowserPageInspectFailure(
          'Screenshot upload grant rejected (${grantRes.statusCode})',
        );
      }
      final grantJson = jsonDecode(grantRes.body) as Map<String, dynamic>;
      final uploadMap = grantJson['upload'] as Map<String, dynamic>?;
      final artifactMap = grantJson['artifact'] as Map<String, dynamic>?;
      final grantToken = uploadMap?['grantToken']?.toString() ?? '';
      final uploadPath = uploadMap?['path']?.toString() ?? '';
      if (grantToken.isEmpty || uploadPath.isEmpty || artifactMap == null) {
        throw const BrowserPageInspectFailure(
          'Malformed screenshot upload grant response',
        );
      }

      final putUri = BackendConfig.serverOrigin.resolve(uploadPath);
      final putRes = await httpClient
          .put(
            putUri,
            headers: {
              'Authorization': 'Bearer $token',
              'X-NetShare-Artifact-Grant': grantToken,
              'Content-Type': 'image/png',
            },
            body: pngBytes,
          )
          .timeout(const Duration(seconds: 20));
      if (putRes.statusCode != 201) {
        throw BrowserPageInspectFailure(
          'Screenshot PNG upload failed (${putRes.statusCode})',
        );
      }
      final uploadedJson = jsonDecode(putRes.body) as Map<String, dynamic>;
      final storedArtifact = uploadedJson['artifact'];
      if (storedArtifact is! Map<String, dynamic>) {
        throw const BrowserPageInspectFailure(
          'Screenshot upload response did not return artifact metadata',
        );
      }
      return Map<String, dynamic>.from(storedArtifact);
    } finally {
      if (ownsClient) httpClient.close();
    }
  }
}

class ControlledAndroidBrowserRenderer {
  final BrowserResourceBroker broker;
  final BrowserRenderer? delegate;

  const ControlledAndroidBrowserRenderer(this.broker, {this.delegate});

  Future<BrowserRenderedCapture> render(
    AuthorizedTaskRequest task,
    BrowserPageInspectAuthorization authorization, {
    required List<String> installedIps,
  }) async {
    if (!browserPageInspectNetworkedRenderingAvailable ||
        !broker.taskScopedEgressEnforced ||
        installedIps.isEmpty) {
      throw const BrowserPageInspectFailure(
        'Networked browser rendering is blocked until task-scoped egress is enforceable',
      );
    }
    final activeDelegate = delegate ?? NativeAndroidBrowserRenderer();
    return activeDelegate.render(
      task: task,
      authorization: authorization,
      installedIps: installedIps,
    );
  }
}

class BrowserPageInspectResult {
  final bool success;
  final String finalUrl;
  final int httpStatus;
  final String? pageTitle;
  final BrowserViewport viewport;
  final String? textContent;
  final int textSizeBytes;
  final Map<String, dynamic>? screenshotArtifact;
  final int resourceCount;
  final int blockedResourceCount;
  final int transferredBytes;
  final int ttfbMs;
  final int pageLoadTimeMs;
  final int totalTimeMs;
  final double downloadMB;
  final double uploadMB;
  final String? error;
  final DateTime executedAt;
  final Map<String, dynamic>? pageInspection;
  final Map<String, dynamic>? accessibilityAudit;

  const BrowserPageInspectResult({
    required this.success,
    required this.finalUrl,
    required this.httpStatus,
    required this.pageTitle,
    required this.viewport,
    required this.textContent,
    required this.textSizeBytes,
    required this.screenshotArtifact,
    required this.resourceCount,
    required this.blockedResourceCount,
    required this.transferredBytes,
    required this.ttfbMs,
    required this.pageLoadTimeMs,
    required this.totalTimeMs,
    this.downloadMB = 0,
    this.uploadMB = 0,
    required this.error,
    required this.executedAt,
    this.pageInspection,
    this.accessibilityAudit,
  });

  Map<String, dynamic> toPayload({
    required String taskId,
    required String sessionId,
    required String nodeId,
    required String targetRegion,
  }) => {
    'contractVersion': BrowserPageInspectAuthorization.version,
    'serviceType': BrowserPageInspectAuthorization.serviceType,
    'taskId': taskId,
    'routingSessionId': sessionId,
    'nodeId': nodeId,
    'executedAt': executedAt.toUtc().toIso8601String(),
    'success': success,
    'successRate': success ? 100 : 0,
    'statusCode': httpStatus,
    'latencyMs': totalTimeMs,
    'bandwidthUsedMB': downloadMB,
    'uploadBandwidthMB': uploadMB,
    'packetLoss': null,
    'targetRegion': targetRegion,
    'resultData': {
      'schemaVersion': BrowserPageInspectAuthorization.version,
      'finalUrl': finalUrl,
      'httpStatus': httpStatus,
      'pageTitle': pageTitle,
      'viewport': viewport.toPayload(),
      'textContent': textContent,
      'textSizeBytes': textSizeBytes,
      'screenshotArtifact': screenshotArtifact,
      'resourceCount': resourceCount,
      'blockedResourceCount': blockedResourceCount,
      'transferredBytes': transferredBytes,
      'ttfbMs': ttfbMs,
      'pageLoadTimeMs': pageLoadTimeMs,
      'totalTimeMs': totalTimeMs,
      'error': error,
      if (pageInspection != null) 'pageInspection': pageInspection,
      if (accessibilityAudit != null) 'accessibilityAudit': accessibilityAudit,
    },
  };
}

class BrowserPageInspectExecutor {
  final BrowserResourceBroker broker;
  final BrowserScreenshotCapturePreparation screenshotPreparation;
  final PublicFetchVpn? vpn;
  final BrowserRenderer? renderer;
  final BrowserScreenshotUploader? screenshotUploader;

  BrowserPageInspectExecutor({
    BrowserResourceBroker? broker,
    BrowserScreenshotCapturePreparation? screenshotPreparation,
    this.vpn,
    this.renderer,
    this.screenshotUploader,
  }) : broker = broker ?? BrowserResourceBroker(),
       screenshotPreparation =
           screenshotPreparation ?? const BrowserScreenshotCapturePreparation();

  Future<BrowserPageInspectResult> execute(
    AuthorizedTaskRequest task, {
    required String nodeId,
    List<String> installedIps = const [],
    required BrowserPageInspectCancellation cancellation,
  }) async {
    final timer = Stopwatch()..start();
    final authorization = task.browserPageInspect;
    final fallbackViewport = authorization?.viewport ??
        const BrowserViewport(width: 1365, height: 768, deviceScaleFactor: 1);
    BrowserPageInspectResult failure(
      String message, {
      int httpStatus = 0,
      String? finalUrl,
      int resourceCount = 0,
      int blockedResourceCount = 0,
      int transferredBytes = 0,
      int ttfbMs = 0,
      int pageLoadTimeMs = 0,
    }) {
      final elapsed = timer.elapsedMilliseconds.clamp(0, 30000);
      final safePageLoad = pageLoadTimeMs.clamp(
        0,
        authorization?.pageLoadTimeoutMs ?? 20000,
      );
      return BrowserPageInspectResult(
        success: false,
        finalUrl: finalUrl ?? task.targetUrl,
        httpStatus: httpStatus,
        pageTitle: null,
        viewport: fallbackViewport,
        textContent: null,
        textSizeBytes: 0,
        screenshotArtifact: null,
        resourceCount: resourceCount,
        blockedResourceCount: blockedResourceCount,
        transferredBytes: transferredBytes,
        ttfbMs: ttfbMs.clamp(0, elapsed),
        pageLoadTimeMs: safePageLoad,
        totalTimeMs: elapsed,
        error: _safeError(message),
        executedAt: DateTime.now().toUtc(),
      );
    }

    try {
      cancellation.check();
      if (task.serviceType != BrowserPageInspectAuthorization.serviceType ||
          authorization == null ||
          nodeId.isEmpty ||
          task.executionLimit != 1 ||
          task.authorizedMethod != 'GET' ||
          task.authorizedPort != 443 ||
          task.routingSessionId != authorization.routingSessionId ||
          task.taskId != authorization.taskId ||
          task.targetUrl != authorization.targetUrl ||
          task.targetRegion != authorization.targetRegion) {
        throw const BrowserPageInspectFailure(
          'Invalid browser task, node, or routing-session binding',
        );
      }
      final uri = Uri.tryParse(task.targetUrl);
      if (uri == null ||
          PublicDataFetchExecutor.validateUrl(
                uri,
                authorizedHost: task.authorizedHost,
                authorizedPort: task.authorizedPort,
              ) !=
              null) {
        throw const BrowserPageInspectFailure(
          'Browser target authorization rejected',
        );
      }
      cancellation.check();
      screenshotPreparation.prepare(authorization);
      if (!browserPageInspectNetworkedRenderingAvailable ||
          !broker.taskScopedEgressEnforced ||
          installedIps.isEmpty) {
        throw const BrowserPageInspectFailure(
          'Networked browser rendering is blocked until every WebView request is confined to the authorized TUN route',
        );
      }

      Map<String, dynamic>? tunBefore;
      if (vpn != null) {
        if (!await vpn!.ready(task.routingSessionId)) {
          throw const BrowserPageInspectFailure(
            'Authorized TUN route is unavailable',
          );
        }
        tunBefore = await vpn!.metrics();
      }

      final rendered = await ControlledAndroidBrowserRenderer(
        broker,
        delegate: renderer,
      ).render(task, authorization, installedIps: installedIps);
      cancellation.check();

      if (!rendered.success ||
          rendered.httpStatus < 200 ||
          rendered.httpStatus >= 300) {
        return failure(
          rendered.error ?? 'Browser inspection failed to render page',
          httpStatus:
              rendered.httpStatus >= 400 && rendered.httpStatus <= 599
                  ? rendered.httpStatus
                  : 0,
          finalUrl: rendered.finalUrl,
          resourceCount: rendered.resourceCount,
          blockedResourceCount: rendered.blockedResourceCount,
          transferredBytes: rendered.transferredBytes,
          ttfbMs: rendered.ttfbMs,
          pageLoadTimeMs: rendered.pageLoadTimeMs,
        );
      }

      var downloadMB = rendered.transferredBytes / (1024 * 1024);
      var uploadMB = 0.0;
      if (vpn != null && tunBefore != null) {
        final tunAfter = await vpn!.metrics();
        final inBytes =
            ((tunAfter['bytesIn'] as num?)?.toInt() ?? 0) -
            ((tunBefore['bytesIn'] as num?)?.toInt() ?? 0);
        final outBytes =
            ((tunAfter['bytesOut'] as num?)?.toInt() ?? 0) -
            ((tunBefore['bytesOut'] as num?)?.toInt() ?? 0);
        if (inBytes > 0) uploadMB = inBytes / (1024 * 1024);
        if (outBytes > 0) downloadMB = outBytes / (1024 * 1024);
      }
      final inspectedElapsedMs = timer.elapsedMilliseconds;

      Map<String, dynamic>? screenshotArtifact;
      if (authorization.captureScreenshot) {
        final pngBytes = rendered.pngBytes;
        final pngSha = rendered.pngSha256;
        if (pngBytes == null ||
            pngBytes.isEmpty ||
            pngBytes.length > BrowserPageInspectAuthorization.maxScreenshotBytes ||
            pngSha == null ||
            !RegExp(r'^[a-f0-9]{64}$').hasMatch(pngSha)) {
          throw const BrowserPageInspectFailure(
            'Screenshot capture missing or invalid PNG integrity',
          );
        }
        final uploader = screenshotUploader ?? HttpScreenshotUploader();
        screenshotArtifact = await uploader.upload(
          taskId: task.taskId,
          nodeId: nodeId,
          routingSessionId: task.routingSessionId,
          pngBytes: pngBytes,
          sha256: pngSha,
        );
      }

      final safeTitle = _cleanControl(
        rendered.pageTitle ?? '',
      ).trim().takeMaxChars(512);
      final safeText = _truncateUtf8(
        _cleanControl(rendered.textContent ?? ''),
        authorization.allowedTextBytes,
      );
      final textSizeBytes = utf8.encode(safeText).length;
      final totalMs = inspectedElapsedMs
          .clamp(rendered.pageLoadTimeMs, 30000);
      final safeTtfb = rendered.ttfbMs.clamp(0, totalMs);
      final safePageLoad = rendered.pageLoadTimeMs.clamp(
        0,
        authorization.pageLoadTimeoutMs,
      );

      Map<String, dynamic>? pageInspection;
      if (rendered.htmlSnapshot != null ||
          rendered.contentType != null ||
          (rendered.responseHeaders?.isNotEmpty ?? false) ||
          (rendered.redirectHistory?.isNotEmpty ?? false) ||
          (rendered.blockedResources?.isNotEmpty ?? false) ||
          (rendered.resources?.isNotEmpty ?? false) ||
          (rendered.browserErrors?.isNotEmpty ?? false) ||
          rendered.layoutMetrics != null ||
          rendered.timingBreakdown != null) {
        final safeHtml = rendered.htmlSnapshot != null
            ? _truncateUtf8(_cleanControl(rendered.htmlSnapshot!), 196608)
            : null;
        pageInspection = <String, dynamic>{
          if (rendered.contentType != null) 'contentType': rendered.contentType,
          if (rendered.responseHeaders != null)
            'responseHeaders': rendered.responseHeaders,
          if (rendered.redirectHistory != null)
            'redirectHistory': rendered.redirectHistory,
          if (rendered.blockedResources != null)
            'blockedResources': rendered.blockedResources!.take(32).toList(),
          if (rendered.resources != null)
            'resources': rendered.resources!.take(32).toList(),
          if (rendered.browserErrors != null)
            'browserErrors': rendered.browserErrors!.take(24).toList(),
          if (rendered.layoutMetrics != null)
            'layoutMetrics': rendered.layoutMetrics,
          if (rendered.timingBreakdown != null)
            'timingBreakdown': rendered.timingBreakdown,
          if (safeHtml != null && safeHtml.isNotEmpty) 'htmlSnapshot': safeHtml,
        };
      }

      return BrowserPageInspectResult(
        success: true,
        finalUrl: rendered.finalUrl,
        httpStatus: rendered.httpStatus,
        pageTitle: safeTitle,
        viewport: authorization.viewport,
        textContent: safeText,
        textSizeBytes: textSizeBytes,
        screenshotArtifact: screenshotArtifact,
        resourceCount: rendered.resourceCount.clamp(
          0,
          BrowserPageInspectAuthorization.maxResources,
        ),
        blockedResourceCount: rendered.blockedResourceCount.clamp(
          0,
          rendered.resourceCount.clamp(
            0,
            BrowserPageInspectAuthorization.maxResources,
          ),
        ),
        transferredBytes: rendered.transferredBytes.clamp(
          0,
          BrowserPageInspectAuthorization.maxTotalBytes,
        ),
        ttfbMs: safeTtfb,
        pageLoadTimeMs: safePageLoad,
        totalTimeMs: totalMs,
        downloadMB: downloadMB,
        uploadMB: uploadMB,
        error: null,
        executedAt: DateTime.now().toUtc(),
        pageInspection: pageInspection,
        accessibilityAudit: rendered.accessibilityAudit,
      );
    } on BrowserPageInspectFailure catch (error) {
      return failure(error.message);
    } catch (_) {
      return failure('Browser inspection failed closed');
    } finally {
      timer.stop();
    }
  }

  static String _cleanControl(String value) =>
      value.replaceAll(RegExp(r'[\x00-\x08\x0B\x0C\x0E-\x1F]'), ' ');

  static String _truncateUtf8(String value, int maxBytes) {
    if (maxBytes <= 0) return '';
    final bytes = utf8.encode(value);
    if (bytes.length <= maxBytes) return value;
    var end = maxBytes;
    while (end > 0 && (bytes[end] & 0xC0) == 0x80) {
      end -= 1;
    }
    return utf8.decode(bytes.sublist(0, end), allowMalformed: true);
  }

  static String _safeError(String value) {
    final withoutBearer = value.replaceAll(
      RegExp(r'Bearer\s+[^\s,;]+', caseSensitive: false),
      'Bearer [redacted]',
    );
    final redacted = withoutBearer
        .replaceAllMapped(
          RegExp(
            r'([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+',
            caseSensitive: false,
          ),
          (match) => '${match.group(1)}[redacted]',
        )
        .replaceAll(RegExp(r'[\x00-\x08\x0B\x0C\x0E-\x1F]'), ' ');
    return redacted.length <= 500 ? redacted : redacted.substring(0, 500);
  }
}

extension _TakeMaxChars on String {
  String takeMaxChars(int max) => length <= max ? this : substring(0, max);
}

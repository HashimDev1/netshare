import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../core/config/backend_config.dart';
import 'api_service.dart';
import 'public_data_fetch_executor.dart';
import 'secure_routing_protocol.dart';
import 'ssl_check_executor.dart';
import 'vpn_service.dart';

class IntelligenceDocumentFetchFailure implements Exception {
  final String message;
  const IntelligenceDocumentFetchFailure(this.message);
  @override
  String toString() => message;
}

abstract class IntelligenceDocumentUploader {
  Future<Map<String, dynamic>> upload({
    required String taskId,
    required String nodeId,
    required String routingSessionId,
    required String contentType,
    required Uint8List bytes,
    required String sha256,
  });
}

class HttpIntelligenceDocumentUploader implements IntelligenceDocumentUploader {
  final http.Client? client;
  HttpIntelligenceDocumentUploader({this.client});

  @override
  Future<Map<String, dynamic>> upload({
    required String taskId,
    required String nodeId,
    required String routingSessionId,
    required String contentType,
    required Uint8List bytes,
    required String sha256,
  }) async {
    final token = await ApiService.getToken();
    if (token == null || token.isEmpty) {
      throw const IntelligenceDocumentFetchFailure(
        'Node auth token missing for document upload',
      );
    }
    final httpClient = client ?? http.Client();
    final ownsClient = client == null;
    try {
      final grantUri = BackendConfig.apiUri(
        '/tasks/$taskId/document-artifacts/upload-grant',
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
              'contentType': contentType,
              'sizeBytes': bytes.length,
              'sha256': sha256,
            }),
          )
          .timeout(const Duration(seconds: 15));
      if (grantRes.statusCode != 201) {
        throw IntelligenceDocumentFetchFailure(
          'Document upload grant rejected (${grantRes.statusCode})',
        );
      }
      final grantJson = jsonDecode(grantRes.body) as Map<String, dynamic>;
      final uploadToken = grantJson['uploadToken']?.toString() ?? '';
      final uploadUrl = grantJson['uploadUrl']?.toString() ?? '';
      if (uploadToken.isEmpty || uploadUrl.isEmpty) {
        throw const IntelligenceDocumentFetchFailure(
          'Malformed document upload grant response',
        );
      }

      final putUri = BackendConfig.serverOrigin.resolve(uploadUrl);
      final putRes = await httpClient
          .put(
            putUri,
            headers: {
              'Authorization': 'Bearer $token',
              'X-NetShare-Artifact-Grant': uploadToken,
              'Content-Type': contentType,
            },
            body: bytes,
          )
          .timeout(const Duration(seconds: 25));
      if (putRes.statusCode != 201) {
        throw IntelligenceDocumentFetchFailure(
          'Document upload failed (${putRes.statusCode})',
        );
      }
      final uploadedJson = jsonDecode(putRes.body) as Map<String, dynamic>;
      final artifact = uploadedJson['artifact'];
      if (artifact is! Map<String, dynamic>) {
        throw const IntelligenceDocumentFetchFailure(
          'Document upload did not return artifact metadata',
        );
      }
      return Map<String, dynamic>.from(artifact);
    } finally {
      if (ownsClient) httpClient.close();
    }
  }
}

class AndroidIntelligenceDocumentTransport implements PublicFetchTransport {
  @override
  Future<PublicFetchResponse> get(
    Uri uri,
    InternetAddress pinnedIp,
    Duration timeout,
    PublicFetchCancellation cancellation,
  ) async {
    final targetPort = uri.hasPort
        ? uri.port
        : (uri.scheme == 'https' ? 443 : 80);
    final client = HttpClient()
      ..findProxy = ((_) => 'DIRECT')
      ..autoUncompress = false
      ..connectionTimeout = timeout;
    client.connectionFactory = (url, proxyHost, proxyPort) async {
      final expectedPort = url.scheme == 'https' ? 443 : 80;
      if (proxyHost != null ||
          proxyPort != null ||
          (url.scheme != 'https' && url.scheme != 'http') ||
          url.host.toLowerCase() != uri.host.toLowerCase() ||
          url.port != expectedPort ||
          url.port != targetPort) {
        throw const IntelligenceDocumentFetchFailure(
          'Unauthorized socket destination',
        );
      }
      final rawTask = await Socket.startConnect(pinnedIp, url.port);
      if (url.scheme == 'http') return rawTask;
      return ConnectionTask.fromSocket(
        rawTask.socket.then((socket) async {
          try {
            cancellation.check();
            return await SecureSocket.secure(socket, host: uri.host);
          } catch (_) {
            socket.destroy();
            rethrow;
          }
        }),
        rawTask.cancel,
      );
    };
    cancellation.attach(() => client.close(force: true));
    try {
      cancellation.check();
      final request = await client.getUrl(uri).timeout(timeout);
      request.followRedirects = false;
      request.persistentConnection = false;
      request.headers.set(
        HttpHeaders.acceptHeader,
        'application/pdf,text/csv,text/markdown,text/html,application/json,text/plain',
      );
      request.headers.set(HttpHeaders.acceptEncodingHeader, 'gzip, deflate');
      final response = await request.close().timeout(timeout);
      cancellation.check();
      return PublicFetchResponse(
        statusCode: response.statusCode,
        contentType: response.headers.value(HttpHeaders.contentTypeHeader),
        contentEncoding: response.headers.value(
          HttpHeaders.contentEncodingHeader,
        ),
        location: response.headers.value(HttpHeaders.locationHeader),
        contentLength: response.contentLength,
        body: response,
        close: () => client.close(force: true),
      );
    } catch (_) {
      client.close(force: true);
      rethrow;
    }
  }
}

class IntelligenceDocumentFetchResult {
  final bool success;
  final int httpStatus;
  final String? content;
  final Map<String, dynamic>? documentArtifact;
  final String? contentType;
  final String finalUrl;
  final int responseSizeBytes;
  final int ttfbMs;
  final int totalTimeMs;
  final double downloadMB;
  final double uploadMB;
  final String? error;
  final DateTime executedAt;

  const IntelligenceDocumentFetchResult({
    required this.success,
    required this.httpStatus,
    required this.content,
    required this.documentArtifact,
    required this.contentType,
    required this.finalUrl,
    required this.responseSizeBytes,
    required this.ttfbMs,
    required this.totalTimeMs,
    required this.downloadMB,
    required this.uploadMB,
    required this.error,
    required this.executedAt,
  });

  Map<String, dynamic> toPayload({
    required String taskId,
    required String sessionId,
    required String nodeId,
    required String targetRegion,
  }) => {
    'contractVersion': IntelligenceDocumentFetchAuthorization.version,
    'serviceType': IntelligenceDocumentFetchAuthorization.serviceType,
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
      'schemaVersion': IntelligenceDocumentFetchAuthorization.version,
      'finalUrl': finalUrl,
      'contentType': contentType,
      'content': content,
      'documentArtifact': documentArtifact,
      'responseSizeBytes': responseSizeBytes,
      'httpStatus': httpStatus,
      'ttfbMs': ttfbMs,
      'totalTimeMs': totalTimeMs,
      'error': error,
    },
  };
}

class IntelligenceDocumentFetchExecutor {
  final PublicDnsLookup dnsLookup;
  final PublicFetchTransport transport;
  final PublicFetchVpn vpn;
  final IntelligenceDocumentUploader uploader;

  IntelligenceDocumentFetchExecutor({
    PublicDnsLookup? dnsLookup,
    PublicFetchTransport? transport,
    PublicFetchVpn? vpn,
    IntelligenceDocumentUploader? uploader,
  }) : dnsLookup = dnsLookup ?? InternetAddress.lookup,
       transport = transport ?? AndroidIntelligenceDocumentTransport(),
       vpn = vpn ?? AndroidPublicFetchVpn(),
       uploader = uploader ?? HttpIntelligenceDocumentUploader();

  static String? validateUrl(
    Uri uri, {
    required String authorizedHost,
    required int authorizedPort,
  }) {
    final port = uri.hasPort ? uri.port : (uri.scheme == 'https' ? 443 : 80);
    if (uri.toString().length > 2048 ||
        (uri.scheme != 'https' && uri.scheme != 'http') ||
        uri.host.isEmpty ||
        uri.host.toLowerCase() != authorizedHost.toLowerCase() ||
        ![80, 443].contains(port) ||
        port != authorizedPort ||
        uri.userInfo.isNotEmpty ||
        uri.hasFragment ||
        InternetAddress.tryParse(uri.host) != null ||
        RegExp(
          r'(^|\.)(localhost|local|internal|lan|home|onion)$',
          caseSensitive: false,
        ).hasMatch(uri.host) ||
        uri.queryParameters.keys.any(
          (key) => RegExp(
            r'(token|api[_-]?key|password|secret|credential|signature|auth|session|cookie)',
            caseSensitive: false,
          ).hasMatch(key),
        )) {
      return 'Public document target authorization rejected';
    }
    return null;
  }

  Future<List<InternetAddress>> resolveRouteIps(
    Uri uri, {
    required String authorizedHost,
    required int authorizedPort,
    Duration timeout = const Duration(seconds: 5),
  }) async {
    final err = validateUrl(
      uri,
      authorizedHost: authorizedHost,
      authorizedPort: authorizedPort,
    );
    if (err != null) throw IntelligenceDocumentFetchFailure(err);
    final answers = await dnsLookup(uri.host).timeout(timeout);
    if (answers.isEmpty ||
        answers.any((ip) => !PublicDataFetchExecutor.isPublicAddress(ip))) {
      throw const IntelligenceDocumentFetchFailure(
        'DNS resolved to an unsafe destination',
      );
    }
    final ipv4 = answers
        .where((ip) => ip.type == InternetAddressType.IPv4)
        .toList();
    if (ipv4.isNotEmpty) return ipv4;
    final ipv6 = answers
        .where((ip) => ip.type == InternetAddressType.IPv6)
        .toList();
    if (ipv6.isNotEmpty) return ipv6;
    throw const IntelligenceDocumentFetchFailure(
      'Authorized host has no routed public IP address',
    );
  }

  Future<IntelligenceDocumentFetchResult> execute(
    AuthorizedTaskRequest task, {
    required String nodeId,
    required List<String> installedIps,
    required PublicFetchCancellation cancellation,
  }) async {
    final auth = task.intelligenceDocumentFetch;
    final maxBytes =
        auth?.maxResponseBytes ??
        IntelligenceDocumentFetchAuthorization.maxBytes;
    final timer = Stopwatch()..start();
    var uri = Uri.parse(task.targetUrl);
    var ttfbMs = 0;
    final deadline = Timer(
      Duration(milliseconds: task.timeoutMs),
      cancellation.cancel,
    );

    Future<T> beforeDeadline<T>(Future<T> op) async {
      final remaining = task.timeoutMs - timer.elapsedMilliseconds;
      if (remaining <= 0) throw TimeoutException('Task deadline exceeded');
      final val = await op.timeout(Duration(milliseconds: remaining));
      cancellation.check();
      return val;
    }

    StreamSubscription<VpnState>? vpnEvents;
    IntelligenceDocumentFetchResult failure(String msg, {int status = 0}) {
      final elapsed = timer.elapsedMilliseconds.clamp(0, 300000);
      return IntelligenceDocumentFetchResult(
        success: false,
        httpStatus: status,
        content: null,
        documentArtifact: null,
        contentType: null,
        finalUrl: uri.toString(),
        responseSizeBytes: 0,
        ttfbMs: ttfbMs.clamp(0, elapsed),
        totalTimeMs: elapsed,
        downloadMB: 0,
        uploadMB: 0,
        error: msg.length > 500 ? msg.substring(0, 500) : msg,
        executedAt: DateTime.now().toUtc(),
      );
    }

    try {
      if (task.serviceType !=
              IntelligenceDocumentFetchAuthorization.serviceType ||
          auth == null ||
          nodeId.isEmpty ||
          task.executionLimit != 1 ||
          task.authorizedMethod != 'GET' ||
          task.routingSessionId != auth.routingSessionId) {
        throw const IntelligenceDocumentFetchFailure(
          'Invalid intelligence document fetch task binding',
        );
      }
      if (installedIps.isEmpty ||
          !await beforeDeadline(vpn.ready(task.routingSessionId))) {
        throw const IntelligenceDocumentFetchFailure(
          'Authorized TUN route is unavailable',
        );
      }
      vpnEvents = vpn.states.listen((state) {
        if (state != VpnState.connected) cancellation.cancel();
      }, onError: (_) => cancellation.cancel());

      final before = await beforeDeadline(vpn.metrics());
      if (!_activeMetrics(before, task.routingSessionId)) {
        throw const IntelligenceDocumentFetchFailure(
          'TUN session binding is unavailable',
        );
      }

      for (var redirects = 0; redirects <= 3; redirects++) {
        cancellation.check();
        final dnsRemaining = task.timeoutMs - timer.elapsedMilliseconds;
        if (dnsRemaining <= 0) throw TimeoutException('Task deadline exceeded');

        final curPort = uri.hasPort
            ? uri.port
            : (uri.scheme == 'https' ? 443 : 80);
        final ips = await resolveRouteIps(
          uri,
          authorizedHost: task.authorizedHost,
          authorizedPort: curPort,
          timeout: Duration(milliseconds: dnsRemaining),
        );
        if (ips.any((ip) => !installedIps.contains(ip.address))) {
          throw const IntelligenceDocumentFetchFailure(
            'DNS resolved outside installed TUN routes',
          );
        }

        final remaining = task.timeoutMs - timer.elapsedMilliseconds;
        if (remaining <= 0) throw TimeoutException('Task deadline exceeded');
        final response = await transport.get(
          uri,
          ips.first,
          Duration(milliseconds: remaining),
          cancellation,
        );
        try {
          cancellation.check();
          ttfbMs = timer.elapsedMilliseconds;
          if ({301, 302, 303, 307, 308}.contains(response.statusCode)) {
            final loc = response.location;
            if (loc == null || redirects == 3) {
              throw const IntelligenceDocumentFetchFailure(
                'Redirect limit or location rejected',
              );
            }
            final next = uri.resolve(loc);
            final nextPort = next.hasPort
                ? next.port
                : (next.scheme == 'https' ? 443 : 80);
            if (next.host.toLowerCase() != uri.host.toLowerCase() ||
                nextPort != task.authorizedPort ||
                validateUrl(
                      next,
                      authorizedHost: task.authorizedHost,
                      authorizedPort: nextPort,
                    ) !=
                    null) {
              throw const IntelligenceDocumentFetchFailure(
                'Unsafe cross-origin or cross-port redirect rejected',
              );
            }
            uri = next;
            continue;
          }
          if (response.statusCode < 200 || response.statusCode >= 300) {
            return failure(
              'HTTP ${response.statusCode}',
              status: response.statusCode >= 400 ? response.statusCode : 0,
            );
          }

          final contentType = response.contentType ?? '';
          final baseMedia = contentType.split(';').first.trim().toLowerCase();
          if (!auth.acceptedMediaTypes.contains(baseMedia)) {
            throw IntelligenceDocumentFetchFailure(
              'Unsupported document media type: $baseMedia',
            );
          }
          final rawEncoding = response.contentEncoding?.toLowerCase().trim();
          final isIdentity =
              rawEncoding == null ||
              rawEncoding.isEmpty ||
              rawEncoding == 'identity';
          final isCompressed =
              rawEncoding == 'gzip' || rawEncoding == 'deflate';
          if (!isIdentity && !isCompressed) {
            throw const IntelligenceDocumentFetchFailure(
              'Unsupported Content-Encoding',
            );
          }
          if (response.contentLength > maxBytes) {
            throw IntelligenceDocumentFetchFailure(
              'Document exceeds $maxBytes bytes',
            );
          }

          final builder = BytesBuilder(copy: false);
          await for (final chunk in response.body) {
            cancellation.check();
            if (builder.length + chunk.length > maxBytes) {
              throw IntelligenceDocumentFetchFailure(
                'Document exceeds $maxBytes bytes',
              );
            }
            builder.add(chunk);
          }
          var bodyBytes = builder.takeBytes();
          if (isCompressed) {
            bodyBytes = _decodeBounded(bodyBytes, rawEncoding!, maxBytes);
          }

          final after = await beforeDeadline(vpn.metrics());
          if (!_activeMetrics(after, task.routingSessionId)) {
            throw const IntelligenceDocumentFetchFailure(
              'TUN session binding changed',
            );
          }
          final passthrough =
              _isPassthroughMetrics(before) &&
              _isPassthroughMetrics(after) &&
              before['executionMode'] == after['executionMode'];
          if (!passthrough &&
              (_isPassthroughMetrics(before) || _isPassthroughMetrics(after))) {
            throw const IntelligenceDocumentFetchFailure(
              'TUN session binding changed',
            );
          }
          final inBytes =
              ((after['bytesIn'] as num?)?.toInt() ?? 0) -
              ((before['bytesIn'] as num?)?.toInt() ?? 0);
          final outBytes =
              ((after['bytesOut'] as num?)?.toInt() ?? 0) -
              ((before['bytesOut'] as num?)?.toInt() ?? 0);
          final inPkts =
              ((after['packetsIn'] as num?)?.toInt() ?? 0) -
              ((before['packetsIn'] as num?)?.toInt() ?? 0);
          final outPkts =
              ((after['packetsOut'] as num?)?.toInt() ?? 0) -
              ((before['packetsOut'] as num?)?.toInt() ?? 0);
          if (!passthrough &&
              (inBytes <= 0 || outBytes <= 0 || inPkts <= 0 || outPkts <= 0)) {
            throw const IntelligenceDocumentFetchFailure(
              'Authorized TUN forwarding not confirmed',
            );
          }

          String? inlineContent;
          Map<String, dynamic>? uploadedArtifact;

          if (baseMedia == 'application/pdf') {
            if (bodyBytes.length < 8 ||
                String.fromCharCodes(Uint8List.sublistView(bodyBytes, 0, 5)) !=
                    '%PDF-') {
              throw const IntelligenceDocumentFetchFailure(
                'Response lacks valid %PDF- signature',
              );
            }
            final hash = sha256Hex(bodyBytes);
            uploadedArtifact = await uploader.upload(
              taskId: task.taskId,
              nodeId: nodeId,
              routingSessionId: task.routingSessionId,
              contentType: 'application/pdf',
              bytes: bodyBytes,
              sha256: hash,
            );
          } else {
            String decoded;
            try {
              decoded = utf8.decode(bodyBytes);
            } on FormatException {
              throw const IntelligenceDocumentFetchFailure(
                'Invalid UTF-8 text response',
              );
            }
            if (decoded.codeUnits.contains(0)) {
              throw const IntelligenceDocumentFetchFailure(
                'Text payload contains NUL bytes',
              );
            }
            if (baseMedia == 'application/json') {
              try {
                jsonDecode(decoded);
              } on FormatException {
                throw const IntelligenceDocumentFetchFailure(
                  'Invalid JSON document',
                );
              }
            }
            if (bodyBytes.length <= PublicDataFetchAuthorization.maxBytes) {
              inlineContent = decoded;
            } else {
              final hash = sha256Hex(bodyBytes);
              uploadedArtifact = await uploader.upload(
                taskId: task.taskId,
                nodeId: nodeId,
                routingSessionId: task.routingSessionId,
                contentType: baseMedia,
                bytes: bodyBytes,
                sha256: hash,
              );
            }
          }

          final elapsed = timer.elapsedMilliseconds.clamp(0, 300000);
          return IntelligenceDocumentFetchResult(
            success: true,
            httpStatus: response.statusCode,
            content: inlineContent,
            documentArtifact: uploadedArtifact,
            contentType: baseMedia,
            finalUrl: uri.toString(),
            responseSizeBytes: bodyBytes.length,
            ttfbMs: ttfbMs.clamp(0, elapsed),
            totalTimeMs: elapsed,
            downloadMB: passthrough
                ? bodyBytes.length / (1024 * 1024)
                : outBytes / (1024 * 1024),
            uploadMB: passthrough
                ? uri.toString().length / (1024 * 1024)
                : inBytes / (1024 * 1024),
            error: null,
            executedAt: DateTime.now().toUtc(),
          );
        } finally {
          response.close();
        }
      }
      return failure('Redirect limit exceeded');
    } on IntelligenceDocumentFetchFailure catch (e) {
      return failure(e.message);
    } on PublicFetchFailure catch (e) {
      return failure(e.message);
    } on TimeoutException {
      return failure('Task deadline exceeded');
    } catch (e) {
      return failure(
        cancellation.isCancelled ? 'Authorized route interrupted' : '$e',
      );
    } finally {
      deadline.cancel();
      await vpnEvents?.cancel();
      timer.stop();
    }
  }

  static bool _isPassthroughMetrics(Map<String, dynamic> values) {
    final mode = values['executionMode']?.toString();
    return mode == 'direct' || mode == 'external_vpn_passthrough';
  }

  static bool _activeMetrics(Map<String, dynamic> values, String sessionId) =>
      (values['state'] == 'connected' &&
          values['routingSessionId'] == sessionId) ||
      _isPassthroughMetrics(values);

  static Uint8List _decodeBounded(
    Uint8List compressed,
    String encoding,
    int maxBytes,
  ) {
    final codec = encoding == 'gzip' ? gzip : zlib;
    final builder = BytesBuilder(copy: false);
    final sink = ByteConversionSink.withCallback((bytes) {
      if (builder.length + bytes.length > maxBytes) {
        throw IntelligenceDocumentFetchFailure(
          'Decompressed payload exceeds $maxBytes bytes',
        );
      }
      builder.add(bytes);
    });
    final decoder = codec.decoder.startChunkedConversion(sink);
    const sliceSize = 16384;
    for (var offset = 0; offset < compressed.length; offset += sliceSize) {
      final end = (offset + sliceSize < compressed.length)
          ? offset + sliceSize
          : compressed.length;
      decoder.add(Uint8List.sublistView(compressed, offset, end));
    }
    decoder.close();
    return builder.takeBytes();
  }
}

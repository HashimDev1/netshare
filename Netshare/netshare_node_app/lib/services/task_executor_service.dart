import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/foundation.dart';
import 'vpn_service.dart';

class TaskExecutionResult {
  final bool success;
  final int statusCode;
  final int latencyMs;
  final double bandwidthUsedMB;
  final double downloadBandwidthMB;
  final double uploadBandwidthMB;
  final int? packetLoss;
  final int successRate;
  final Map<String, dynamic> resultData;
  final String? finalUrl;
  final String? contentType;
  final int? responseSizeBytes;
  final DateTime? startedAt;
  final DateTime? completedAt;

  TaskExecutionResult({
    required this.success,
    required this.statusCode,
    required this.latencyMs,
    required this.bandwidthUsedMB,
    required this.downloadBandwidthMB,
    required this.uploadBandwidthMB,
    required this.packetLoss,
    required this.successRate,
    required this.resultData,
    this.finalUrl,
    this.contentType,
    this.responseSizeBytes,
    this.startedAt,
    this.completedAt,
  });

  Map<String, dynamic> toMap(String taskId) {
    return {
      'taskId': taskId,
      'success': success,
      'statusCode': statusCode,
      'latencyMs': latencyMs,
      'bandwidthUsedMB': bandwidthUsedMB,
      'downloadBandwidthMB': downloadBandwidthMB,
      'uploadBandwidthMB': uploadBandwidthMB,
      'packetLoss': packetLoss,
      'successRate': successRate,
      'resultData': resultData,
      'completedAt': (completedAt ?? DateTime.now()).toUtc().toIso8601String(),
    };
  }
}

class TaskExecutorService {
  static Map<String, dynamic> serviceEvidence({
    required String serviceType,
    required int statusCode,
    required Map<String, String> headers,
    required List<int> bodyBytes,
    required int latencyMs,
    int? ttfbMs,
    int? dnsLookupMs,
    int? tcpConnectMs,
    int? tlsHandshakeMs,
    int? contentDownloadMs,
    int? redirectCount,
  }) {
    if (serviceType == 'accessibility_testing') {
      final result = <String, dynamic>{
        'httpReachable': true,
        'httpSuccess': statusCode >= 200 && statusCode < 400,
        'totalResponseBytes': bodyBytes.length,
        'htmlTruncated': bodyBytes.length > 262144,
      };
      final contentType = (headers['content-type'] ?? '').toLowerCase();
      final isHtml =
          contentType.contains('text/html') ||
          contentType.contains('application/xhtml+xml');

      String? readHtmlAttr(String tag, String attrName) {
        final match = RegExp(
          '(?:^|[\\s<])$attrName\\s*=\\s*(?:"([^"]*)"|\x27([^\x27]*)\x27|([^\\s"\x27=<>`]+))',
          caseSensitive: false,
        ).firstMatch(tag);
        if (match == null) return null;
        return (match.group(1) ?? match.group(2) ?? match.group(3))?.trim();
      }

      if (isHtml && bodyBytes.isNotEmpty) {
        final sample = utf8.decode(
          bodyBytes.take(262144).toList(),
          allowMalformed: true,
        );
        result['htmlSample'] = sample;

        final htmlTagMatch = RegExp(
          r'<html\b[^>]*>',
          caseSensitive: false,
        ).firstMatch(sample);
        final langVal = htmlTagMatch != null
            ? readHtmlAttr(htmlTagMatch.group(0) ?? '', 'lang')
            : null;
        result['hasHtmlLang'] = langVal != null && langVal.isNotEmpty;
        if (langVal != null && langVal.isNotEmpty) {
          result['htmlLangValue'] = langVal.length > 64
              ? langVal.substring(0, 64)
              : langVal;
        }

        final titleMatch = RegExp(
          r'<title\b[^>]*>([\s\S]*?)</title>',
          caseSensitive: false,
        ).firstMatch(sample);
        final titleText = (titleMatch?.group(1) ?? '')
            .replaceAll(RegExp(r'\s+'), ' ')
            .trim();
        result['hasDocumentTitle'] = titleText.isNotEmpty;
        if (titleText.isNotEmpty) {
          result['documentTitleText'] = titleText.length > 240
              ? titleText.substring(0, 240)
              : titleText;
        }

        result['hasMainLandmark'] = RegExp(
          r'<main\b|\brole\s*=\s*(?:"main"|\x27main\x27|main(?:\s|>|/))',
          caseSensitive: false,
        ).hasMatch(sample);

        final metaTags = RegExp(
          r'<meta\b[^>]*>',
          caseSensitive: false,
        ).allMatches(sample);
        String? viewportContent;
        var hasViewport = false;
        for (final metaMatch in metaTags) {
          final tag = metaMatch.group(0) ?? '';
          final nameVal = (readHtmlAttr(tag, 'name') ?? '').toLowerCase();
          if (nameVal == 'viewport') {
            hasViewport = true;
            viewportContent = readHtmlAttr(tag, 'content');
            break;
          }
        }
        result['hasViewportMeta'] = hasViewport;
        if (viewportContent != null && viewportContent.isNotEmpty) {
          result['viewportContent'] = viewportContent.length > 240
              ? viewportContent.substring(0, 240)
              : viewportContent;
        }

        final h1Matches = RegExp(
          r'<h1\b[^>]*>[\s\S]*?</h1>',
          caseSensitive: false,
        ).allMatches(sample).toList();
        result['h1Count'] = h1Matches.length;
        result['hasH1Heading'] = h1Matches.isNotEmpty;

        final imgTags = RegExp(
          r'<img\b[^>]*>',
          caseSensitive: false,
        ).allMatches(sample).toList();
        result['imageCount'] = imgTags.length;
        var missingAlt = 0;
        var emptyAlt = 0;
        for (final img in imgTags) {
          final tag = img.group(0) ?? '';
          final altVal = readHtmlAttr(tag, 'alt');
          if (altVal == null &&
              !RegExp(r'\balt\s*=', caseSensitive: false).hasMatch(tag)) {
            missingAlt += 1;
          } else if (altVal != null && altVal.isEmpty) {
            emptyAlt += 1;
          }
        }
        result['imagesMissingAlt'] = missingAlt;
        if (emptyAlt > 0) result['imagesEmptyAltCount'] = emptyAlt;

        final navCount = RegExp(
          r'<nav\b|\brole\s*=\s*(?:"navigation"|\x27navigation\x27|navigation(?:\s|>|/))',
          caseSensitive: false,
        ).allMatches(sample).length;
        final headerCount = RegExp(
          r'<header\b|\brole\s*=\s*(?:"banner"|\x27banner\x27|banner(?:\s|>|/))',
          caseSensitive: false,
        ).allMatches(sample).length;
        final footerCount = RegExp(
          r'<footer\b|\brole\s*=\s*(?:"contentinfo"|\x27contentinfo\x27|contentinfo(?:\s|>|/))',
          caseSensitive: false,
        ).allMatches(sample).length;
        if (navCount > 0) result['navCount'] = navCount;
        if (headerCount > 0) result['headerCount'] = headerCount;
        if (footerCount > 0) result['footerCount'] = footerCount;

        final hasSkipLink = RegExp(
          r'<a\b[^>]*href\s*=\s*(?:"#|\x27#|#)[^\s"\x27>]+["\x27]?[^>]*>[\s\S]*?(?:skip|main|content)',
          caseSensitive: false,
        ).hasMatch(sample);
        if (hasSkipLink) result['hasSkipLink'] = true;

        final labelForIds = RegExp(r'<label\b[^>]*>', caseSensitive: false)
            .allMatches(sample)
            .map((m) => readHtmlAttr(m.group(0) ?? '', 'for') ?? '')
            .where((s) => s.isNotEmpty)
            .toSet();
        final controlTags = RegExp(
          r'<(?:input|select|textarea)\b[^>]*>',
          caseSensitive: false,
        ).allMatches(sample);
        var unlabeledCount = 0;
        for (final match in controlTags) {
          final tag = match.group(0) ?? '';
          final typeVal = (readHtmlAttr(tag, 'type') ?? '').toLowerCase();
          if (const {'hidden', 'submit', 'button', 'reset', 'image'}
              .contains(typeVal)) {
            continue;
          }
          final ariaLabel = readHtmlAttr(tag, 'aria-label') ?? '';
          final ariaLabelledBy = readHtmlAttr(tag, 'aria-labelledby') ?? '';
          final titleAttr = readHtmlAttr(tag, 'title') ?? '';
          final idVal = readHtmlAttr(tag, 'id') ?? '';
          final hasMatchingLabel =
              idVal.isNotEmpty && labelForIds.contains(idVal);
          final hasAria = ariaLabel.isNotEmpty ||
              ariaLabelledBy.isNotEmpty ||
              titleAttr.isNotEmpty;
          if (!hasAria && !hasMatchingLabel) {
            unlabeledCount += 1;
          }
        }
        result['unlabeledFormFields'] = unlabeledCount;

        final positiveTabIndexCount = RegExp(
          r'\btabindex\s*=\s*["\x27]?([1-9]\d*)',
          caseSensitive: false,
        ).allMatches(sample).length;
        if (positiveTabIndexCount > 0) {
          result['positiveTabIndexCount'] = positiveTabIndexCount;
        }

        final idCounts = <String, int>{};
        for (final idTag in RegExp(r'\bid\s*=\s*(?:"([^"]*)"|\x27([^\x27]*)\x27|([^\s"\x27=<>`]+))', caseSensitive: false).allMatches(sample)) {
          final idVal = (idTag.group(1) ?? idTag.group(2) ?? idTag.group(3) ?? '').trim();
          if (idVal.isNotEmpty) {
            idCounts[idVal] = (idCounts[idVal] ?? 0) + 1;
          }
        }
        final duplicateIdCount = idCounts.values.where((c) => c > 1).length;
        result['duplicateIdCount'] = duplicateIdCount;
      }

      return result;
    }
    if (serviceType == 'performance_testing') {
      return {
        'httpReachable': true,
        'httpSuccess': statusCode >= 200 && statusCode < 400,
        'responseSizeBytes': bodyBytes.length,
        'durationMs': latencyMs,
        'ttfbMs': ?ttfbMs,
        'dnsLookupMs': ?dnsLookupMs,
        'tcpConnectMs': ?tcpConnectMs,
        'tlsHandshakeMs': ?tlsHandshakeMs,
        'contentDownloadMs': ?contentDownloadMs,
        'redirectCount': ?redirectCount,
        if (ttfbMs != null && latencyMs > 0 && bodyBytes.isNotEmpty)
          'throughputBytesPerSec': ((bodyBytes.length * 1000) / latencyMs).round(),
      };
    }
    if (serviceType == 'localization_testing') {
      final contentType = (headers['content-type'] ?? '').toLowerCase();
      final isHtml = contentType.contains('text/html') || contentType.contains('application/xhtml+xml');
      String? htmlLanguage;
      String? metaLanguage;
      String? textDirection;
      int hreflangCount = 0;
      List<String> hreflangLocales = const [];
      if (isHtml && bodyBytes.isNotEmpty) {
        final sample = utf8.decode(
          bodyBytes.take(262144).toList(),
          allowMalformed: true,
        );
        htmlLanguage = RegExp(
          r'<html\b[^>]*\blang\s*=\s*["\x27]([^"\x27]+)',
          caseSensitive: false,
        ).firstMatch(sample)?.group(1);
        textDirection = (RegExp(
          r'<html\b[^>]*\bdir\s*=\s*["\x27]([^"\x27]+)',
          caseSensitive: false,
        ).firstMatch(sample)?.group(1) ??
            RegExp(
              r'<body\b[^>]*\bdir\s*=\s*["\x27]([^"\x27]+)',
              caseSensitive: false,
            ).firstMatch(sample)?.group(1))?.toLowerCase();
        metaLanguage = (RegExp(
          r'<meta\b[^>]*(?:http-equiv\s*=\s*["\x27]content-language["\x27]|name\s*=\s*["\x27]language["\x27])[^>]*\bcontent\s*=\s*["\x27]([^"\x27]+)',
          caseSensitive: false,
        ).firstMatch(sample)?.group(1) ??
            RegExp(
              r'<meta\b[^>]*\bcontent\s*=\s*["\x27]([^"\x27]+)["\x27][^>]*(?:http-equiv\s*=\s*["\x27]content-language["\x27]|name\s*=\s*["\x27]language["\x27])',
              caseSensitive: false,
            ).firstMatch(sample)?.group(1));
        final hreflangMatches = RegExp(
          r'<link\b[^>]*\bhreflang\s*=\s*["\x27]([^"\x27]+)["\x27]',
          caseSensitive: false,
        ).allMatches(sample).toList();
        hreflangCount = hreflangMatches.length;
        if (hreflangCount > 0) {
          hreflangLocales = hreflangMatches
              .map((m) => (m.group(1) ?? '').trim())
              .where((s) => s.isNotEmpty)
              .toSet()
              .take(25)
              .toList();
        }
      }
      return {
        'contentLanguage': headers['content-language'],
        'htmlLanguage': htmlLanguage,
        'metaLanguage': ?metaLanguage,
        'textDirection': ?textDirection,
        if (hreflangCount > 0) 'hreflangCount': hreflangCount,
        if (hreflangLocales.isNotEmpty) 'hreflangLocales': hreflangLocales,
        'responseHeaders': {
          for (final key in ['content-language', 'content-type', 'vary'])
            if (headers[key] != null) key: headers[key],
        },
      };
    }
    throw const FormatException('Unsupported test behavior');
  }

  static const blockedHostnames = [
    'localhost',
    'metadata.google.internal',
    'metadata.gke.internal',
  ];

  static const blockedExactIps = [
    '127.0.0.1',
    '169.254.169.254',
    '::1',
    'fe80::1',
    '0.0.0.0',
  ];

  /// Checks if an IPv4 address is in private (RFC1918) or loopback/link-local ranges
  static bool isPrivateOrBlockedIp(String ip) {
    if (blockedExactIps.contains(ip)) return true;

    final parts = ip.split('.').map(int.tryParse).toList();
    if (parts.length != 4 || parts.any((p) => p == null || p < 0 || p > 255)) {
      return false; // not a standard IPv4
    }

    final p0 = parts[0]!;
    final p1 = parts[1]!;

    // 127.0.0.0/8 loopback
    if (p0 == 127) return true;
    // 10.0.0.0/8 RFC1918
    if (p0 == 10) return true;
    // 172.16.0.0/12 RFC1918
    if (p0 == 172 && p1 >= 16 && p1 <= 31) return true;
    // 192.168.0.0/16 RFC1918
    if (p0 == 192 && p1 == 168) return true;
    // 169.254.0.0/16 Link-local / metadata
    if (p0 == 169 && p1 == 254) return true;
    // 0.0.0.0/8
    if (p0 == 0) return true;

    return false;
  }

  /// Node-side validation before initiating any network request
  static Future<String?> validateTarget(
    String targetUrl, {
    String? authorizedHost,
    int? authorizedPort,
    String? authorizedMethod,
  }) async {
    Uri uri;
    try {
      uri = Uri.parse(targetUrl);
    } catch (_) {
      return 'Malformed target URL';
    }

    if (!['http', 'https'].contains(uri.scheme.toLowerCase())) {
      return 'Unsupported protocol ${uri.scheme}. Only HTTP/HTTPS permitted.';
    }
    if (uri.userInfo.isNotEmpty) {
      return 'Target URL must not contain credentials';
    }
    if (uri.queryParameters.keys.any(
      (key) => RegExp(
        r'(token|api[_-]?key|password|secret|credential|signature|auth)',
        caseSensitive: false,
      ).hasMatch(key),
    )) {
      return 'Target URL must not contain credential-like query parameters';
    }

    final method = (authorizedMethod ?? 'GET').toUpperCase();
    if (method != 'GET' && method != 'HEAD') {
      return 'Unauthorized HTTP method $method. Only GET/HEAD permitted.';
    }

    const allowLocalhostTesting = bool.fromEnvironment(
      'ALLOW_LOCALHOST_TESTING',
      defaultValue: false,
    );
    const localhostHosts = ['localhost', '127.0.0.1', '::1'];
    final host = uri.host.toLowerCase();
    if (host.isEmpty) return 'Empty hostname in target URL';

    if (allowLocalhostTesting && localhostHosts.contains(host)) {
      if (uri.hasPort && (uri.port < 1 || uri.port > 65535)) {
        return 'Unauthorized port ${uri.port}';
      }
      return null;
    }

    if (blockedHostnames.contains(host) || blockedExactIps.contains(host)) {
      return 'Target host is blocked (internal/loopback/cloud metadata)';
    }

    if (authorizedHost != null && host != authorizedHost.toLowerCase()) {
      return 'Target host does not match authorized host ($authorizedHost)';
    }

    final defaultPort = uri.scheme.toLowerCase() == 'https' ? 443 : 80;
    final port = uri.hasPort ? uri.port : defaultPort;
    final allowedPorts = authorizedPort != null
        ? [authorizedPort]
        : [80, 443, 8080, 8443];

    if (!allowedPorts.contains(port)) {
      return 'Unauthorized port $port';
    }

    // Check raw IP
    if (isPrivateOrBlockedIp(host)) {
      return 'Direct targeting of private/loopback/metadata IP is strictly blocked';
    }

    // DNS resolution anti-SSRF verification
    try {
      final lookup = await InternetAddress.lookup(host);
      if (lookup.isEmpty) return 'DNS resolution returned no addresses';

      for (final addr in lookup) {
        if (isPrivateOrBlockedIp(addr.address)) {
          return 'DNS rebinding guard: host resolves to private/reserved IP ${addr.address}';
        }
      }
    } catch (e) {
      return 'DNS lookup failed: $e';
    }

    return null; // Valid
  }

  /// Resolves the already-authorized target to the public IPv4 addresses that
  /// may be installed as task-specific /32 routes in Android VpnService.
  static Future<List<String>> resolveAuthorizedIpv4(
    String targetUrl, {
    required String authorizedHost,
    required int authorizedPort,
    required String authorizedMethod,
    Future<List<InternetAddress>> Function(String host)? dnsLookup,
  }) async {
    final error = await validateTarget(
      targetUrl,
      authorizedHost: authorizedHost,
      authorizedPort: authorizedPort,
      authorizedMethod: authorizedMethod,
    );
    if (error != null) throw StateError(error);

    final lookupFn = dnsLookup ?? InternetAddress.lookup;
    final addresses = await lookupFn(authorizedHost);
    if (addresses.isEmpty ||
        addresses.any((address) => isPrivateOrBlockedIp(address.address))) {
      throw StateError('DNS resolution returned unsafe or empty addresses');
    }
    final ipv4 = addresses
        .where((address) => address.type == InternetAddressType.IPv4)
        .map((address) => address.address)
        .toSet()
        .toList(growable: false);
    if (ipv4.isEmpty) {
      throw StateError('Authorized host has no supported public IPv4 address');
    }
    return ipv4;
  }

  /// Validate every redirect against both SSRF policy and the immutable task
  /// authorization envelope. Cross-host/port redirects are never followed.
  static Future<String?> validateRedirect(
    String originalUrl,
    String redirectLocation, {
    required String authorizedHost,
    required int authorizedPort,
    String authorizedMethod = 'GET',
  }) async {
    Uri resolved;
    try {
      resolved = Uri.parse(originalUrl).resolve(redirectLocation);
    } catch (_) {
      return 'Invalid redirect URL';
    }

    final error = await validateTarget(
      resolved.toString(),
      authorizedHost: authorizedHost,
      authorizedPort: authorizedPort,
      authorizedMethod: authorizedMethod,
    );
    return error == null ? null : 'Unsafe redirect blocked: $error';
  }

  /// Executes an HTTP Performance/Accessibility/Localization test on the target URL.
  /// When [requireTunForwarding] is true, every TCP connection is pinned to an
  /// authorized IPv4 address in [installedIps] so OS DNS cannot bypass tun0.
  static Future<TaskExecutionResult> executeHttpPerformanceTest(
    String targetUrl, {
    String serviceType = 'performance_testing',
    int timeoutMs = 25000,
    String? authorizedHost,
    int? authorizedPort,
    String? authorizedMethod,
    int maxRedirects = 3,
    bool requireTunForwarding = false,
    List<String>? installedIps,
    Future<List<InternetAddress>> Function(String host)? dnsLookup,
    HttpClient Function()? httpClientFactory,
  }) async {
    if (!const {
      'accessibility_testing',
      'performance_testing',
      'localization_testing',
    }.contains(serviceType)) {
      throw const FormatException('Unsupported test behavior');
    }
    // 1. Independent node-side target validation
    final validationError = await validateTarget(
      targetUrl,
      authorizedHost: authorizedHost,
      authorizedPort: authorizedPort,
      authorizedMethod: authorizedMethod,
    );

    if (validationError != null) {
      return TaskExecutionResult(
        success: false,
        statusCode: 0,
        latencyMs: 0,
        bandwidthUsedMB: 0,
        downloadBandwidthMB: 0,
        uploadBandwidthMB: 0,
        packetLoss: null,
        successRate: 0,
        resultData: {'error': 'Security rejected target: $validationError'},
      );
    }

    if (requireTunForwarding) {
      final status = await NetShareVpnBridge.getStatus();
      if (!status.isRunning || status.state != VpnState.connected) {
        return TaskExecutionResult(
          success: false,
          statusCode: 0,
          latencyMs: 0,
          bandwidthUsedMB: 0,
          downloadBandwidthMB: 0,
          uploadBandwidthMB: 0,
          packetLoss: null,
          successRate: 0,
          resultData: const {
            'error': 'Authorized VpnService route is not active',
          },
        );
      }
      if (installedIps == null || installedIps.isEmpty) {
        return TaskExecutionResult(
          success: false,
          statusCode: 0,
          latencyMs: 0,
          bandwidthUsedMB: 0,
          downloadBandwidthMB: 0,
          uploadBandwidthMB: 0,
          packetLoss: null,
          successRate: 0,
          resultData: const {
            'error': 'Authorized TUN route is unavailable',
          },
        );
      }
    }

    final startedAt = DateTime.now().toUtc();
    final stopwatch = Stopwatch()..start();
    final lookupFn = dnsLookup ?? InternetAddress.lookup;
    final client = (httpClientFactory ?? HttpClient.new)()
      ..findProxy = ((_) => 'DIRECT')
      ..connectionTimeout = Duration(milliseconds: timeoutMs);
    int? dnsLookupMs;
    int? tcpConnectMs;
    int? tlsHandshakeMs;
    int? contentDownloadMs;

    try {
      var uri = Uri.parse(targetUrl);
      var redirectCount = 0;
      int? responseHeadersMs;
      final method = (authorizedMethod ?? 'GET').toUpperCase();

      // Query TUN metrics before request
      final tunBefore = await NetShareVpnBridge.getTunMetrics();

      late int finalStatusCode;
      late Map<String, String> responseHeaders;
      late List<int> bodyBytes;

      while (true) {
        final dnsSw = Stopwatch()..start();
        final resolved = await lookupFn(uri.host).timeout(
          Duration(milliseconds: timeoutMs),
        );
        dnsSw.stop();
        dnsLookupMs = (dnsLookupMs ?? 0) + dnsSw.elapsedMilliseconds;
        if (resolved.isEmpty ||
            resolved.any((ip) => isPrivateOrBlockedIp(ip.address))) {
          return TaskExecutionResult(
            success: false,
            statusCode: 0,
            latencyMs: stopwatch.elapsedMilliseconds,
            bandwidthUsedMB: 0,
            downloadBandwidthMB: 0,
            uploadBandwidthMB: 0,
            packetLoss: null,
            successRate: 0,
            resultData: {
              'error': 'DNS resolved to an unsafe or empty destination',
              'failureCategory': 'dns_failure',
              'dnsLookupMs': dnsLookupMs,
            },
            startedAt: startedAt,
            completedAt: DateTime.now().toUtc(),
          );
        }
        final ipv4 = resolved
            .where((ip) => ip.type == InternetAddressType.IPv4)
            .toList(growable: false);
        if (ipv4.isEmpty) {
          return TaskExecutionResult(
            success: false,
            statusCode: 0,
            latencyMs: stopwatch.elapsedMilliseconds,
            bandwidthUsedMB: 0,
            downloadBandwidthMB: 0,
            uploadBandwidthMB: 0,
            packetLoss: null,
            successRate: 0,
            resultData: {
              'error': 'Authorized host has no routed public IPv4 address',
              'failureCategory': 'dns_failure',
              'dnsLookupMs': dnsLookupMs,
            },
            startedAt: startedAt,
            completedAt: DateTime.now().toUtc(),
          );
        }
        if (installedIps != null &&
            installedIps.isNotEmpty &&
            ipv4.any((ip) => !installedIps.contains(ip.address))) {
          return TaskExecutionResult(
            success: false,
            statusCode: 0,
            latencyMs: stopwatch.elapsedMilliseconds,
            bandwidthUsedMB: 0,
            downloadBandwidthMB: 0,
            uploadBandwidthMB: 0,
            packetLoss: null,
            successRate: 0,
            resultData: {
              'error': 'DNS changed outside installed TUN routes',
              'failureCategory': 'dns_failure',
              'dnsLookupMs': dnsLookupMs,
            },
            startedAt: startedAt,
            completedAt: DateTime.now().toUtc(),
          );
        }

        final pinnedIp = ipv4.first;
        final expectedPort = uri.hasPort
            ? uri.port
            : (uri.scheme.toLowerCase() == 'https' ? 443 : 80);

        client.connectionFactory = (url, proxyHost, proxyPort) async {
          final targetPort = url.hasPort
              ? url.port
              : (url.scheme.toLowerCase() == 'https' ? 443 : 80);
          if (proxyHost != null ||
              proxyPort != null ||
              url.host.toLowerCase() != uri.host.toLowerCase() ||
              targetPort != expectedPort ||
              (url.scheme.toLowerCase() != 'http' &&
                  url.scheme.toLowerCase() != 'https')) {
            throw const HttpException('Unauthorized socket destination');
          }
          final tcpSw = Stopwatch()..start();
          final rawTask = await Socket.startConnect(pinnedIp, expectedPort);
          final isHttps = url.scheme.toLowerCase() == 'https';
          return ConnectionTask.fromSocket(
            rawTask.socket.then((socket) async {
              tcpSw.stop();
              tcpConnectMs = (tcpConnectMs ?? 0) + tcpSw.elapsedMilliseconds;
              if (!isHttps) {
                return socket;
              }
              final tlsSw = Stopwatch()..start();
              try {
                final secured = await SecureSocket.secure(socket, host: url.host);
                tlsSw.stop();
                tlsHandshakeMs = (tlsHandshakeMs ?? 0) + tlsSw.elapsedMilliseconds;
                return secured;
              } catch (_) {
                tlsSw.stop();
                socket.destroy();
                rethrow;
              }
            }),
            rawTask.cancel,
          );
        };

        final request = await client
            .openUrl(method, uri)
            .timeout(Duration(milliseconds: timeoutMs));
        request.followRedirects = false;
        request.maxRedirects = 0;
        request.persistentConnection = false;
        request.headers.set(HttpHeaders.userAgentHeader, 'NetShare-Mobile-Agent/1.0');
        request.headers.set(HttpHeaders.acceptHeader, '*/*');

        final ioResponse = await request.close().timeout(
          Duration(milliseconds: timeoutMs),
        );

        final location = ioResponse.headers.value(HttpHeaders.locationHeader);
        final isRedirect =
            const [
              301,
              302,
              303,
              307,
              308,
            ].contains(ioResponse.statusCode) &&
            location != null;

        if (!isRedirect) {
          responseHeadersMs = stopwatch.elapsedMilliseconds;
          final headersMap = <String, String>{};
          ioResponse.headers.forEach((name, values) {
            if (values.isNotEmpty) {
              headersMap[name.toLowerCase()] = values.join(', ');
            }
          });
          final downloadSw = Stopwatch()..start();
          final collected = BytesBuilder(copy: false);
          await for (final chunk in ioResponse.timeout(
            Duration(milliseconds: timeoutMs),
          )) {
            collected.add(chunk);
          }
          downloadSw.stop();
          contentDownloadMs = downloadSw.elapsedMilliseconds;
          finalStatusCode = ioResponse.statusCode;
          responseHeaders = headersMap;
          bodyBytes = collected.takeBytes();
          break;
        }

        await ioResponse.drain<void>().timeout(
          Duration(milliseconds: timeoutMs),
        );
        if (redirectCount >= maxRedirects) {
          return TaskExecutionResult(
            success: false,
            statusCode: ioResponse.statusCode,
            latencyMs: stopwatch.elapsedMilliseconds,
            bandwidthUsedMB: 0,
            downloadBandwidthMB: 0,
            uploadBandwidthMB: 0,
            packetLoss: null,
            successRate: 0,
            resultData: const {'error': 'Exceeded maximum redirect limit'},
          );
        }

        final redirectError = await validateRedirect(
          uri.toString(),
          location,
          authorizedHost: authorizedHost ?? uri.host,
          authorizedPort: authorizedPort ?? expectedPort,
          authorizedMethod: method,
        );
        if (redirectError != null) {
          return TaskExecutionResult(
            success: false,
            statusCode: ioResponse.statusCode,
            latencyMs: stopwatch.elapsedMilliseconds,
            bandwidthUsedMB: 0,
            downloadBandwidthMB: 0,
            uploadBandwidthMB: 0,
            packetLoss: null,
            successRate: 0,
            resultData: {'error': redirectError},
          );
        }

        uri = uri.resolve(location);
        redirectCount += 1;
      }
      stopwatch.stop();

      // Query TUN metrics after request
      final tunAfter = await NetShareVpnBridge.getTunMetrics();

      final latencyMs = stopwatch.elapsedMilliseconds;
      final bodySizeBytes = bodyBytes.length;
      final sizeMB = bodySizeBytes / (1024 * 1024);
      final contentType = responseHeaders['content-type'];

      final packetsInDelta =
          ((tunAfter['packetsIn'] as num?) ?? 0) -
          ((tunBefore['packetsIn'] as num?) ?? 0);
      final bytesInDelta =
          ((tunAfter['bytesIn'] as num?) ?? 0) -
          ((tunBefore['bytesIn'] as num?) ?? 0);
      final bytesOutDelta =
          ((tunAfter['bytesOut'] as num?) ?? 0) -
          ((tunBefore['bytesOut'] as num?) ?? 0);
      final packetsOutDelta =
          ((tunAfter['packetsOut'] as num?) ?? 0) -
          ((tunBefore['packetsOut'] as num?) ?? 0);
      final downloadMB = requireTunForwarding
          ? bytesOutDelta.clamp(0, double.infinity) / (1024 * 1024)
          : sizeMB;
      final uploadMB = requireTunForwarding
          ? bytesInDelta.clamp(0, double.infinity) / (1024 * 1024)
          : 0.0;

      final tunConfirmed = packetsInDelta > 0 && bytesInDelta > 0;
      debugPrint(
        'Authorized task TUN counters: packetsInDelta=$packetsInDelta '
        'packetsOutDelta=$packetsOutDelta bytesInDelta=$bytesInDelta '
        'bytesOutDelta=$bytesOutDelta confirmed=$tunConfirmed',
      );
      final isSuccess =
          finalStatusCode >= 200 &&
          finalStatusCode < 400 &&
          (!requireTunForwarding || tunConfirmed);

      return TaskExecutionResult(
        success: isSuccess,
        statusCode: finalStatusCode,
        latencyMs: latencyMs,
        bandwidthUsedMB: downloadMB,
        downloadBandwidthMB: downloadMB,
        uploadBandwidthMB: uploadMB,
        packetLoss: null,
        successRate: isSuccess ? 100 : 0,
        resultData: {
          'statusCode': finalStatusCode,
          'finalUrl': uri.toString(),
          'contentType': contentType,
          'contentLengthBytes': bodySizeBytes,
          'latencyMs': latencyMs,
          'ttfbMs': responseHeadersMs,
          'dnsLookupMs': dnsLookupMs,
          'tcpConnectMs': ?tcpConnectMs,
          'tlsHandshakeMs': ?tlsHandshakeMs,
          'contentDownloadMs': contentDownloadMs,
          'redirectCount': redirectCount,
          'packetLossMeasured': false,
          'serviceEvidence': serviceEvidence(
            serviceType: serviceType,
            statusCode: finalStatusCode,
            headers: responseHeaders,
            bodyBytes: bodyBytes,
            latencyMs: latencyMs,
            ttfbMs: responseHeadersMs,
            dnsLookupMs: dnsLookupMs,
            tcpConnectMs: tcpConnectMs,
            tlsHandshakeMs: tlsHandshakeMs,
            contentDownloadMs: contentDownloadMs,
            redirectCount: redirectCount,
          ),
          if (!isSuccess)
            'failureCategory': !tunConfirmed && requireTunForwarding
                ? 'node_network_error'
                : 'http_error',
          if (!isSuccess)
            'error': !tunConfirmed && requireTunForwarding
                ? 'Authorized TUN forwarding was not confirmed'
                : 'HTTP status $finalStatusCode',
          'tunForwarding': {
            'active': tunAfter['state'] == 'connected',
            'confirmed': tunConfirmed,
            'packetsInDelta': packetsInDelta,
            'bytesInDelta': bytesInDelta,
            'bytesOutDelta': bytesOutDelta,
            'packetsOutDelta': packetsOutDelta,
            'packetsIn': tunAfter['packetsIn'],
            'bytesIn': tunAfter['bytesIn'],
          },
        },
        finalUrl: uri.toString(),
        contentType: contentType,
        responseSizeBytes: bodySizeBytes,
        startedAt: startedAt,
        completedAt: DateTime.now().toUtc(),
      );
    } catch (e) {
      stopwatch.stop();
      final msg = e.toString();
      final lower = msg.toLowerCase();
      final failureCategory = e is TimeoutException || lower.contains('timed out')
          ? 'timeout'
          : e is HandshakeException || e is TlsException || lower.contains('tls') || lower.contains('certificate')
          ? 'tls_failure'
          : lower.contains('dns') || lower.contains('failed host lookup')
          ? 'dns_failure'
          : 'network_error';
      return TaskExecutionResult(
        success: false,
        statusCode: 0,
        latencyMs: stopwatch.elapsedMilliseconds,
        bandwidthUsedMB: 0,
        downloadBandwidthMB: 0,
        uploadBandwidthMB: 0,
        packetLoss: null,
        successRate: 0,
        resultData: {
          'error': msg,
          'failureCategory': failureCategory,
          'dnsLookupMs': ?dnsLookupMs,
          'tcpConnectMs': ?tcpConnectMs,
          'tlsHandshakeMs': ?tlsHandshakeMs,
        },
        startedAt: startedAt,
        completedAt: DateTime.now().toUtc(),
      );
    } finally {
      client.close(force: true);
    }
  }

  /// Execute the server-authorized count under one total deadline. Task replay
  /// protection remains outside this batch, so duplicate envelopes never rerun it.
  static Future<TaskExecutionResult> executeRequestBatch({
    required int executionLimit,
    required int timeoutMs,
    int repeatIntervalMs = 0,
    bool stopOnFailure = true,
    required Future<TaskExecutionResult> Function(int remainingMs) execute,
  }) async {
    if (executionLimit < 1 || executionLimit > 100 || timeoutMs <= 0 || repeatIntervalMs < 0) {
      throw const FormatException('Invalid execution count or deadline');
    }
    final elapsed = Stopwatch()..start();
    final results = <TaskExecutionResult>[];
    final executionRecords = <Map<String, dynamic>>[];
    String? error;
    for (var index = 0; index < executionLimit; index++) {
      final remaining = timeoutMs - elapsed.elapsedMilliseconds;
      if (remaining <= 0) {
        error ??= 'Task deadline exceeded';
        break;
      }
      final attemptStarted = DateTime.now().toUtc();
      try {
        final result = await execute(
          remaining,
        ).timeout(Duration(milliseconds: remaining));
        results.add(result);
        executionRecords.add({
          'execution': index + 1,
          'startedAt': (result.startedAt ?? attemptStarted).toIso8601String(),
          'completedAt': (result.completedAt ?? DateTime.now().toUtc())
              .toIso8601String(),
          'success': result.success,
          'statusCode': result.statusCode,
          'finalUrl': result.finalUrl,
          'contentType': result.contentType,
          'latencyMs': result.latencyMs,
          'responseSizeBytes': result.responseSizeBytes,
          'downloadBandwidthMB': result.downloadBandwidthMB,
          'uploadBandwidthMB': result.uploadBandwidthMB,
          'serviceEvidence': result.resultData['serviceEvidence'],
          'ttfbMs': result.resultData['ttfbMs'],
          if (result.resultData['dnsLookupMs'] != null)
            'dnsLookupMs': result.resultData['dnsLookupMs'],
          if (result.resultData['tcpConnectMs'] != null)
            'tcpConnectMs': result.resultData['tcpConnectMs'],
          if (result.resultData['tlsHandshakeMs'] != null)
            'tlsHandshakeMs': result.resultData['tlsHandshakeMs'],
          if (result.resultData['contentDownloadMs'] != null)
            'contentDownloadMs': result.resultData['contentDownloadMs'],
          if (result.resultData['redirectCount'] != null)
            'redirectCount': result.resultData['redirectCount'],
          if (result.resultData['failureCategory'] != null)
            'failureCategory': result.resultData['failureCategory'],
          'tunForwarding': result.resultData['tunForwarding'],
          'error': result.resultData['error'],
        });
        if (!result.success) {
          error ??=
              result.resultData['error']?.toString() ??
              'Authorized request failed';
          final errLower = error.toLowerCase();
          if (stopOnFailure || errLower.contains('security rejected')) {
            break;
          }
        }
        if (repeatIntervalMs > 0 && index < executionLimit - 1) {
          final remainingAfter = timeoutMs - elapsed.elapsedMilliseconds;
          if (remainingAfter <= repeatIntervalMs) {
            error ??= 'Task deadline exceeded during test interval';
            break;
          }
          await Future.delayed(Duration(milliseconds: repeatIntervalMs));
        }
      } catch (failure) {
        error ??= failure.toString();
        executionRecords.add({
          'execution': index + 1,
          'startedAt': attemptStarted.toIso8601String(),
          'completedAt': DateTime.now().toUtc().toIso8601String(),
          'success': false,
          'statusCode': 0,
          'failureCategory': failure is TimeoutException ? 'timeout' : 'network_error',
          'error': failure.toString(),
        });
        if (stopOnFailure) {
          break;
        }
      }
    }
    elapsed.stop();
    final completed = results.where((result) => result.success).length;
    final success = error == null && completed == executionLimit;
    final download = results.fold<double>(
      0,
      (total, result) => total + result.downloadBandwidthMB,
    );
    final upload = results.fold<double>(
      0,
      (total, result) => total + result.uploadBandwidthMB,
    );
    return TaskExecutionResult(
      success: success,
      statusCode: results.isEmpty ? 0 : results.last.statusCode,
      latencyMs: results.isEmpty
          ? 0
          : (results.fold<int>(0, (total, result) => total + result.latencyMs) /
                    results.length)
                .round(),
      bandwidthUsedMB: download,
      downloadBandwidthMB: download,
      uploadBandwidthMB: upload,
      packetLoss: null,
      successRate: (completed / executionLimit * 100).round(),
      resultData: {
        'schemaVersion': 2,
        'requestedExecutions': executionLimit,
        'attemptedExecutions': executionRecords.length,
        'completedExecutions': completed,
        'executions': executionRecords,
        'totalDurationMs': elapsed.elapsedMilliseconds,
        'averageLatencyMs': results.isEmpty
            ? null
            : (results.fold<int>(
                        0,
                        (total, result) => total + result.latencyMs,
                      ) /
                      results.length)
                  .round(),
        'totalResponseSizeBytes': results.fold<int>(
          0,
          (total, result) => total + (result.responseSizeBytes ?? 0),
        ),
        'packetLossMeasured': false,
        if (results.isNotEmpty) 'lastResponse': results.last.resultData,
        'error': ?error,
      },
      finalUrl: results.isEmpty ? null : results.last.finalUrl,
      contentType: results.isEmpty ? null : results.last.contentType,
      responseSizeBytes: results.fold<int>(
        0,
        (total, result) => total + (result.responseSizeBytes ?? 0),
      ),
      completedAt: DateTime.now().toUtc(),
    );
  }

  /// HTTP probe failures are request failures, not measured IP packet loss.
  static Future<TaskExecutionResult> executePingTest(
    String targetUrl, {
    int samples = 3,
    String? authorizedHost,
    int? authorizedPort,
  }) async {
    final latencies = <int>[];
    if (samples < 1 || samples > 100) {
      throw const FormatException('Invalid probe count');
    }
    int failures = 0;
    double downloaded = 0, uploaded = 0;

    for (int i = 0; i < samples; i++) {
      final sample = await executeHttpPerformanceTest(
        targetUrl,
        timeoutMs: 5000,
        authorizedHost: authorizedHost,
        authorizedPort: authorizedPort,
      );
      if (sample.success) {
        latencies.add(sample.latencyMs);
      } else {
        failures++;
      }
      downloaded += sample.downloadBandwidthMB;
      uploaded += sample.uploadBandwidthMB;
      if (i < samples - 1) {
        await Future.delayed(const Duration(milliseconds: 100));
      }
    }

    final packetLoss = ((failures / samples) * 100).round();
    final avgLatency = latencies.isNotEmpty
        ? (latencies.reduce((a, b) => a + b) / latencies.length).round()
        : 0;

    return TaskExecutionResult(
      success: packetLoss < 100,
      statusCode: failures == samples ? 500 : 200,
      latencyMs: avgLatency,
      bandwidthUsedMB: downloaded,
      downloadBandwidthMB: downloaded,
      uploadBandwidthMB: uploaded,
      packetLoss: null,
      successRate: 100 - packetLoss,
      resultData: {
        'samples': samples,
        'requestFailureRatePercent': packetLoss,
        'packetLossMeasured': false,
        'avgLatencyMs': avgLatency,
      },
    );
  }
}

extension SafeMap on Map<String, String> {
  Map<String, String> sublistSafe() {
    final safe = <String, String>{};
    forEach((k, v) {
      if (['content-type', 'server', 'date'].contains(k.toLowerCase())) {
        safe[k] = v;
      }
    });
    return safe;
  }
}

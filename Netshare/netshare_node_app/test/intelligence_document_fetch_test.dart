import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/services/intelligence_document_fetch_executor.dart';
import 'package:netshare_node_app/services/public_data_fetch_executor.dart';
import 'package:netshare_node_app/services/secure_routing_protocol.dart';
import 'package:netshare_node_app/services/vpn_service.dart';

const intelSessionId = 'route-intel-1';
final publicIp = InternetAddress('8.8.8.8');

AuthorizedTaskRequest intelRequest({
  String url = 'https://example.com/brief.pdf',
  int port = 443,
}) {
  final payload = {
    'taskId': 'task-intel-1',
    'routingSessionId': intelSessionId,
    'targetUrl': url,
    'authorizedHost': 'example.com',
    'authorizedPort': port,
    'authorizedMethod': 'GET',
    'serviceType': IntelligenceDocumentFetchAuthorization.serviceType,
    'targetRegion': 'Pakistan',
    'executionLimit': 1,
    'timeoutMs': 8000,
    'issuedAt': DateTime.now().toUtc().toIso8601String(),
    'intelligenceDocumentFetch': {
      'contractVersion': 1,
      'serviceType': IntelligenceDocumentFetchAuthorization.serviceType,
      'taskId': 'task-intel-1',
      'routingSessionId': intelSessionId,
      'targetUrl': url,
      'method': 'GET',
      'maxResponseBytes': IntelligenceDocumentFetchAuthorization.maxBytes,
      'acceptedMediaTypes': [
        'application/pdf',
        'text/csv',
        'text/markdown',
        'text/html',
        'application/json',
        'text/plain',
      ],
      'redirectPolicy': 'public-http-https-validated',
      'credentials': 'omit',
    },
  };
  return AuthorizedTaskRequest.fromMessage(
    SecureRoutingProtocol().build(intelSessionId, 'task_request', payload),
  );
}

class FakeDocTransport implements PublicFetchTransport {
  final PublicFetchResponse response;
  FakeDocTransport(this.response);

  @override
  Future<PublicFetchResponse> get(
    Uri uri,
    InternetAddress pinnedIp,
    Duration timeout,
    PublicFetchCancellation cancellation,
  ) async => response;
}

class FakeDocVpn implements PublicFetchVpn {
  int reads = 0;
  @override
  Future<bool> ready(String sessionId) async => sessionId == intelSessionId;

  @override
  Future<Map<String, dynamic>> metrics() async {
    reads += 1;
    final bump = reads >= 2 ? 4096 : 0;
    return {
      'state': 'connected',
      'routingSessionId': intelSessionId,
      'bytesIn': 100 + bump,
      'bytesOut': 100 + bump,
      'packetsIn': 1 + (reads >= 2 ? 4 : 0),
      'packetsOut': 1 + (reads >= 2 ? 4 : 0),
    };
  }

  @override
  Stream<VpnState> get states => const Stream<VpnState>.empty();
}

class FakeUploader implements IntelligenceDocumentUploader {
  int uploadCalls = 0;
  @override
  Future<Map<String, dynamic>> upload({
    required String taskId,
    required String nodeId,
    required String routingSessionId,
    required String contentType,
    required Uint8List bytes,
    required String sha256,
  }) async {
    uploadCalls += 1;
    return {
      'artifactId': '0123456789abcdef0123456789abcdef',
      'contentType': contentType,
      'sizeBytes': bytes.length,
      'sha256': sha256,
    };
  }
}

void main() {
  test('collects valid PDF via pinned TUN socket and uploads artifact metadata', () async {
    final pdfBytes = Uint8List.fromList(utf8.encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n'));
    final uploader = FakeUploader();
    final executor = IntelligenceDocumentFetchExecutor(
      dnsLookup: (_) async => [publicIp],
      transport: FakeDocTransport(
        PublicFetchResponse(
          statusCode: 200,
          contentType: 'application/pdf',
          contentEncoding: null,
          location: null,
          contentLength: pdfBytes.length,
          body: Stream.value(pdfBytes),
          close: () {},
        ),
      ),
      vpn: FakeDocVpn(),
      uploader: uploader,
    );

    final result = await executor.execute(
      intelRequest(),
      nodeId: 'node-1',
      installedIps: [publicIp.address],
      cancellation: PublicFetchCancellation(),
    );
    expect(result.success, true);
    expect(result.content, isNull);
    expect(result.documentArtifact?['contentType'], 'application/pdf');
    expect(uploader.uploadCalls, 1);
  });

  test('rejects invalid %PDF- header and private DNS targets', () async {
    final badPdf = Uint8List.fromList(utf8.encode('<html>Not a PDF</html>'));
    final uploader = FakeUploader();
    final executor = IntelligenceDocumentFetchExecutor(
      dnsLookup: (_) async => [publicIp],
      transport: FakeDocTransport(
        PublicFetchResponse(
          statusCode: 200,
          contentType: 'application/pdf',
          contentEncoding: null,
          location: null,
          contentLength: badPdf.length,
          body: Stream.value(badPdf),
          close: () {},
        ),
      ),
      vpn: FakeDocVpn(),
      uploader: uploader,
    );
    final res = await executor.execute(
      intelRequest(),
      nodeId: 'node-1',
      installedIps: [publicIp.address],
      cancellation: PublicFetchCancellation(),
    );
    expect(res.success, false);
    expect(res.error, contains('%PDF-'));
    expect(uploader.uploadCalls, 0);

    final ssrfExecutor = IntelligenceDocumentFetchExecutor(
      dnsLookup: (_) async => [InternetAddress('100.64.0.5')],
      vpn: FakeDocVpn(),
      uploader: uploader,
    );
    final ssrfRes = await ssrfExecutor.execute(
      intelRequest(),
      nodeId: 'node-1',
      installedIps: ['100.64.0.5'],
      cancellation: PublicFetchCancellation(),
    );
    expect(ssrfRes.success, false);
    expect(ssrfRes.error, contains('unsafe destination'));
  });

  test('collects CSV text inline cleanly within 1 MiB', () async {
    const csv = 'model,price\nA55,139999\n';
    final csvBytes = Uint8List.fromList(utf8.encode(csv));
    final uploader = FakeUploader();
    final executor = IntelligenceDocumentFetchExecutor(
      dnsLookup: (_) async => [publicIp],
      transport: FakeDocTransport(
        PublicFetchResponse(
          statusCode: 200,
          contentType: 'text/csv; charset=utf-8',
          contentEncoding: null,
          location: null,
          contentLength: csvBytes.length,
          body: Stream.value(csvBytes),
          close: () {},
        ),
      ),
      vpn: FakeDocVpn(),
      uploader: uploader,
    );

    final res = await executor.execute(
      intelRequest(url: 'https://example.com/prices.csv'),
      nodeId: 'node-1',
      installedIps: [publicIp.address],
      cancellation: PublicFetchCancellation(),
    );
    expect(res.success, true);
    expect(res.content, csv);
    expect(res.documentArtifact, isNull);
    expect(uploader.uploadCalls, 0);
  });
}

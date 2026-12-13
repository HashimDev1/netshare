import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/services/task_executor_service.dart';
import 'package:netshare_node_app/widgets/result_evidence_view.dart';

void main() {
  test(
    'missing numeric evidence stays unavailable; real zero remains zero',
    () {
      expect(evidenceValue(null), 'Not recorded');
      expect(evidenceValue(''), 'Not recorded');
      expect(evidenceValue(double.nan), 'Not recorded');
      expect(evidenceValue(0), '0');
      expect(evidenceValue(107, 'ms'), '107 ms');
    },
  );

  test('batch serialization preserves measured TUN evidence', () async {
    final batch = await TaskExecutorService.executeRequestBatch(
      executionLimit: 1,
      timeoutMs: 5000,
      execute: (_) async => TaskExecutionResult(
        success: true,
        statusCode: 200,
        latencyMs: 107,
        bandwidthUsedMB: 0.01,
        downloadBandwidthMB: 0.01,
        uploadBandwidthMB: 0,
        packetLoss: null,
        successRate: 100,
        resultData: {
          'tunForwarding': {
            'bytesInDelta': 1246,
            'bytesOutDelta': 5629,
            'packetsInDelta': 15,
            'packetsOutDelta': 11,
          },
        },
        responseSizeBytes: 577,
      ),
    );
    final rows = batch.resultData['executions'] as List;
    expect(rows.first['tunForwarding']['bytesInDelta'], 1246);
    expect(rows.first['tunForwarding']['packetsOutDelta'], 11);
  });

  testWidgets(
    'failed task with no stored payload is not shown as awaiting success',
    (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: EvidenceTheme(
            child: Scaffold(
              body: ResultEvidenceView(
                task: {'status': 'failed'},
                evidence: {
                  'hasResult': false,
                  'origin': {'label': 'Persisted record'},
                  'metrics': {},
                },
              ),
            ),
          ),
        ),
      );
      expect(
        find.text('Task ended without recorded measurements.'),
        findsOneWidget,
      );
      expect(find.text('0 ms'), findsNothing);
    },
  );

  testWidgets(
    'populated task evidence renders metrics correctly',
    (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: EvidenceTheme(
            child: Scaffold(
              body: SingleChildScrollView(
                child: ResultEvidenceView(
                  task: {'status': 'completed', 'serviceType': 'performance_testing'},
                  evidence: {
                    'hasResult': true,
                    'recordedAt': '2026-11-24T00:00:00Z',
                    'origin': {'label': 'Node execution proof'},
                    'httpStatus': 200,
                    'metrics': {
                      'averageLatencyMs': 42.5,
                      'minLatencyMs': 38,
                      'maxLatencyMs': 55,
                      'transferredBytes': 1024,
                      'averageTtfbMs': 20,
                    },
                    'executions': [
                      {'latencyMs': 40},
                      {'latencyMs': 45},
                    ],
                  },
                ),
              ),
            ),
          ),
        ),
      );
      expect(find.text('42.50 ms'), findsOneWidget);
      expect(find.text('38 ms'), findsOneWidget);
      expect(find.text('55 ms'), findsOneWidget);
      expect(find.text('1024 bytes'), findsOneWidget);
      expect(find.text('200'), findsOneWidget);
    },
  );

  testWidgets('missing chart data has a visible empty state', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: StoredLineChart(rows: [])),
      ),
    );
    expect(find.text('No recorded latency samples.'), findsOneWidget);
  });

  test('accessibility extractor parses unquoted attributes and preserves explicit false hasH1Heading', () {
    const html =
        '<!doctype html><html lang=en dir=ltr><head>'
        '<meta data-rh=true name=viewport content="width=device-width, initial-scale=1.0">'
        '<title>Blog · React Native</title>'
        '</head><body><main><nav></nav>'
        '<img src="/a.png" alt="Hero"><img src="/b.png" alt="">'
        '<input type=text id=q><label for=user>User</label><input type=text id=user>'
        '<div id=dup></div><div id=dup></div>'
        '</main></body></html>';
    final ev = TaskExecutorService.serviceEvidence(
      serviceType: 'accessibility_testing',
      statusCode: 200,
      headers: const {'content-type': 'text/html; charset=utf-8'},
      bodyBytes: utf8.encode(html),
      latencyMs: 120,
    );
    expect(ev['hasHtmlLang'], isTrue);
    expect(ev['htmlLangValue'], 'en');
    expect(ev['hasViewportMeta'], isTrue);
    expect(ev['viewportContent'], 'width=device-width, initial-scale=1.0');
    expect(ev['hasDocumentTitle'], isTrue);
    expect(ev['documentTitleText'], 'Blog · React Native');
    expect(ev['hasMainLandmark'], isTrue);
    expect(ev['hasH1Heading'], isFalse);
    expect(ev['h1Count'], 0);
    expect(ev['imageCount'], 2);
    expect(ev['imagesMissingAlt'], 0);
    expect(ev['imagesEmptyAltCount'], 1);
    expect(ev['unlabeledFormFields'], 1);
    expect(ev['duplicateIdCount'], 1);
    expect(ev['htmlSample'], html);
    expect(ev['htmlTruncated'], isFalse);
  });
}

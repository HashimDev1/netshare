import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:netshare_node_app/services/client_api.dart';
import 'package:netshare_node_app/services/task_executor_service.dart';
import 'package:netshare_node_app/widgets/result_evidence_view.dart';
import 'package:netshare_node_app/dev/results_demo_screen.dart';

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
  test(
    'results API sends authentication and encoded filters without changing evidence',
    () async {
      final api = ClientApi(
        role: 'platform_client',
        tokenProvider: () async => 'owner-token',
        client: MockClient((request) async {
          expect(request.url.path, '/api/tasks/results');
          expect(request.url.queryParameters['region'], 'US East');
          expect(request.url.queryParameters['limit'], '25');
          expect(request.headers['Authorization'], 'Bearer owner-token');
          return http.Response(
            jsonEncode({
              'summary': {'total': 1},
              'services': ['performance_testing'],
              'regions': ['US East'],
              'tasks': [
                {
                  'evidence': {
                    'metrics': {'averageLatencyMs': null},
                  },
                },
              ],
            }),
            200,
          );
        }),
        baseUrl: 'https://netshare.test/api',
      );
      final data = await api.results(region: 'US East');
      expect(
        ((data['tasks'] as List)
            .first['evidence']['metrics'])['averageLatencyMs'],
        isNull,
      );
      api.close();
    },
  );
  test('node-only role cannot access client results', () async {
    var called = false;
    final api = ClientApi(
      role: 'node_participant',
      tokenProvider: () async => 'token',
      client: MockClient((_) async {
        called = true;
        return http.Response('{}', 200);
      }),
    );
    await expectLater(
      api.results(),
      throwsA(isA<ClientApiException>().having((e) => e.status, 'status', 403)),
    );
    expect(called, isFalse);
    api.close();
  });
  test('API failures and disabled services remain errors', () async {
    final api = ClientApi(
      role: 'platform_client',
      tokenProvider: () async => 'token',
      client: MockClient(
        (_) async => http.Response('{"message":"Service unavailable"}', 404),
      ),
    );
    await expectLater(api.results(), throwsA(isA<ClientApiException>()));
    await expectLater(
      api.uptimeMonitor('monitor'),
      throwsA(isA<ClientApiException>()),
    );
    api.close();
  });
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
  testWidgets('missing chart data has a visible empty state', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: StoredLineChart(rows: [])),
      ),
    );
    expect(find.text('No recorded latency samples.'), findsOneWidget);
  });
  testWidgets('presentation mode is opt in and unavailable by default', (
    tester,
  ) async {
    expect(resultsDemoEnabled, isFalse);
    await tester.pumpWidget(const MaterialApp(home: ResultsDemoScreen()));
    expect(
      find.text('Development presentation is unavailable.'),
      findsOneWidget,
    );
  });
}

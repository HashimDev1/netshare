import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:netshare_node_app/models/content_change_monitor.dart';
import 'package:netshare_node_app/services/client_api.dart';
import 'package:netshare_node_app/screens/client/content_change_monitors_screen.dart';
import 'package:netshare_node_app/screens/client/create_content_change_monitor_screen.dart';
import 'package:netshare_node_app/screens/client/content_change_monitor_details_screen.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final sampleMonitor = {
    '_id': 'ccm-123',
    'targetUrl': 'https://api.example.com/v1/page',
    'targetRegion': 'Pakistan',
    'intervalMinutes': 15,
    'maxRuns': 50,
    'creditBudget': 500,
    'perRunCredits': 10,
    'availableCredits': 450,
    'inFlightCredits': 10,
    'spentCredits': 40,
    'refundedCredits': 0,
    'scheduledRuns': 5,
    'inFlightRuns': 1,
    'completedRuns': 4,
    'failedRuns': 0,
    'changeStatus': 'changed',
    'baselineContentHash': 'a' * 64,
    'baselineObservedAt': '2026-10-16T11:00:00.000Z',
    'lastContentHash': 'b' * 64,
    'lastContentType': 'application/json',
    'totalChanges': 2,
    'status': 'active',
    'nextRunAt': '2026-10-16T12:00:00.000Z',
    'lastRunAt': '2026-10-16T11:45:00.000Z',
    'createdAt': '2026-10-16T10:00:00.000Z',
  };

  final sampleSummary = {
    'measuredChecks': 4,
    'failedExecutions': 0,
    'totalChanges': 2,
    'averageLatencyMs': 130.5,
    'p50LatencyMs': 125,
    'p95LatencyMs': 150,
    'trends': [
      {
        'date': '2026-10-16',
        'checks': 4,
        'changes': 2,
        'averageLatencyMs': 130.5,
      }
    ],
  };

  final sampleRuns = [
    {
      '_id': 'run-1',
      'sequence': 1,
      'region': 'Pakistan',
      'costCredits': 10,
      'scheduledAt': '2026-10-16T11:00:00.000Z',
      'completedAt': '2026-10-16T11:00:02.000Z',
      'status': 'first_observation',
      'contentHash': 'a' * 64,
      'contentType': 'application/json',
      'responseSizeBytes': 2048,
      'httpStatus': 200,
      'responseLatencyMs': 120,
      'comparedAgainstHash': null,
      'errorReason': null,
      'nodeRegion': 'Pakistan',
    },
    {
      '_id': 'run-2',
      'sequence': 2,
      'region': 'Pakistan',
      'costCredits': 10,
      'scheduledAt': '2026-10-16T11:15:00.000Z',
      'completedAt': '2026-10-16T11:15:02.000Z',
      'status': 'no_change',
      'contentHash': 'a' * 64,
      'contentType': 'application/json',
      'responseSizeBytes': 2048,
      'httpStatus': 200,
      'responseLatencyMs': 125,
      'comparedAgainstHash': 'a' * 64,
      'errorReason': null,
      'nodeRegion': 'Pakistan',
    },
    {
      '_id': 'run-3',
      'sequence': 3,
      'region': 'Pakistan',
      'costCredits': 10,
      'scheduledAt': '2026-10-16T11:30:00.000Z',
      'completedAt': '2026-10-16T11:30:02.000Z',
      'status': 'changed',
      'contentHash': 'b' * 64,
      'contentType': 'application/json',
      'responseSizeBytes': 2100,
      'httpStatus': 200,
      'responseLatencyMs': 135,
      'comparedAgainstHash': 'a' * 64,
      'errorReason': null,
      'nodeRegion': 'Pakistan',
    },
    {
      '_id': 'run-4',
      'sequence': 4,
      'region': 'Pakistan',
      'costCredits': 10,
      'scheduledAt': '2026-10-16T11:45:00.000Z',
      'completedAt': '2026-10-16T11:45:05.000Z',
      'status': 'failed',
      'contentHash': null,
      'contentType': null,
      'responseSizeBytes': null,
      'httpStatus': 503,
      'responseLatencyMs': 3000,
      'comparedAgainstHash': null,
      'errorReason': 'Upstream gateway timeout',
      'nodeRegion': 'Pakistan',
    },
  ];

  group('ClientApi Content Change Monitoring endpoints', () {
    test('sends correct GET request for monitor list', () async {
      http.Request? captured;
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'test-token',
        client: MockClient((req) async {
          captured = req;
          return http.Response(
            jsonEncode({
              'serviceType': 'CONTENT_CHANGE_MONITOR',
              'monitors': [sampleMonitor],
            }),
            200,
          );
        }),
      );

      final result = await api.contentChangeMonitors();
      expect(captured!.method, 'GET');
      expect(captured!.url.path, '/content-change-monitors');
      expect(captured!.url.queryParameters['limit'], '100');
      expect(captured!.headers['authorization'], 'Bearer test-token');
      expect(result['monitors'], isNotEmpty);
    });

    test('sends correct GET request for monitor details', () async {
      http.Request? captured;
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'test-token',
        client: MockClient((req) async {
          captured = req;
          return http.Response(
            jsonEncode({
              'serviceType': 'CONTENT_CHANGE_MONITOR',
              'monitor': sampleMonitor,
              'summary': sampleSummary,
              'runs': sampleRuns,
            }),
            200,
          );
        }),
      );

      final result = await api.contentChangeMonitor('ccm-123');
      expect(captured!.method, 'GET');
      expect(captured!.url.path, '/content-change-monitors/ccm-123');
      expect(result['monitor']['_id'], 'ccm-123');
      expect(result['summary']['totalChanges'], 2);
    });

    test('sends correct POST request with Idempotency-Key header', () async {
      http.Request? captured;
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'test-token',
        client: MockClient((req) async {
          captured = req;
          return http.Response(
            jsonEncode({
              'serviceType': 'CONTENT_CHANGE_MONITOR',
              'monitor': sampleMonitor,
              'pricePerRunCredits': 10,
            }),
            201,
          );
        }),
      );

      final payload = {
        'targetUrl': 'https://api.example.com/v1/page',
        'targetRegion': 'Pakistan',
        'intervalMinutes': 15,
        'maxRuns': 50,
        'creditBudget': 500,
      };

      await api.createContentChangeMonitor(payload, idempotencyKey: 'ccm-custom-key');
      expect(captured!.method, 'POST');
      expect(captured!.url.path, '/content-change-monitors');
      expect(captured!.headers['idempotency-key'], 'ccm-custom-key');
      final decoded = jsonDecode(captured!.body);
      expect(decoded['targetUrl'], 'https://api.example.com/v1/page');
      expect(decoded['maxRuns'], 50);
    });

    test('sends correct DELETE request to cancel monitor', () async {
      http.Request? captured;
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'test-token',
        client: MockClient((req) async {
          captured = req;
          return http.Response(
            jsonEncode({
              'serviceType': 'CONTENT_CHANGE_MONITOR',
              'monitor': {
                ...sampleMonitor,
                'status': 'cancelled',
                'refundedCredits': 450,
              },
              'cancelled': true,
            }),
            200,
          );
        }),
      );

      final result = await api.cancelContentChangeMonitor('ccm-123');
      expect(captured!.method, 'DELETE');
      expect(captured!.url.path, '/content-change-monitors/ccm-123');
      expect(result['cancelled'], true);
    });
  });

  group('ContentChangeMonitor Model parsing and status distinction', () {
    test('parses monitor json correctly', () {
      final monitor = ContentChangeMonitor.fromJson(sampleMonitor);
      expect(monitor.id, 'ccm-123');
      expect(monitor.targetUrl, 'https://api.example.com/v1/page');
      expect(monitor.targetRegion, 'Pakistan');
      expect(monitor.totalChanges, 2);
      expect(monitor.changeStatus, 'changed');
      expect(monitor.isActive, true);
      expect(monitor.canCancel, true);
    });

    test('distinguishes all run outcome statuses', () {
      final r1 = ContentChangeRun.fromJson(sampleRuns[0]);
      final r2 = ContentChangeRun.fromJson(sampleRuns[1]);
      final r3 = ContentChangeRun.fromJson(sampleRuns[2]);
      final r4 = ContentChangeRun.fromJson(sampleRuns[3]);

      expect(r1.status, 'first_observation');
      expect(r1.contentHash, isNotNull);
      expect(r1.comparedAgainstHash, isNull);

      expect(r2.status, 'no_change');
      expect(r2.contentHash, equals(r2.comparedAgainstHash));

      expect(r3.status, 'changed');
      expect(r3.contentHash, isNot(equals(r3.comparedAgainstHash)));

      expect(r4.status, 'failed');
      expect(r4.contentHash, isNull);
      expect(r4.httpStatus, 503);
      expect(r4.errorReason, 'Upstream gateway timeout');
    });

    test('parses summary metrics and trends correctly', () {
      final summary = ContentChangeSummary.fromJson(sampleSummary);
      expect(summary.measuredChecks, 4);
      expect(summary.totalChanges, 2);
      expect(summary.failedExecutions, 0);
      expect(summary.averageLatencyMs, 130.5);
      expect(summary.trends.length, 1);
      expect(summary.trends.first.changes, 2);
    });
  });

  group('Content Change Monitor UI screens', () {
    testWidgets('renders list screen with summary stats and cards', (tester) async {
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          if (req.url.path == '/tasks/capabilities') {
            return http.Response(
              jsonEncode({
                'contentChangeMonitorEnabled': true,
                'publicDataFetchEnabled': true,
              }),
              200,
            );
          }
          if (req.url.path == '/content-change-monitors') {
            return http.Response(
              jsonEncode({
                'serviceType': 'CONTENT_CHANGE_MONITOR',
                'monitors': [sampleMonitor],
              }),
              200,
            );
          }
          return http.Response('{}', 404);
        }),
      );

      await tester.pumpWidget(MaterialApp(
        home: ContentChangeMonitorsScreen(api: api),
      ));
      await tester.pumpAndSettle();

      expect(find.text('Content Change Monitors'), findsOneWidget);
      expect(find.text('https://api.example.com/v1/page'), findsOneWidget);
      expect(find.text('Changed (2)'), findsOneWidget);
      expect(find.text('New Monitor'), findsOneWidget);
    });

    testWidgets('renders details screen with SHA-256 baseline and execution history', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());
      addTearDown(() => tester.view.resetDevicePixelRatio());

      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          if (req.url.path == '/content-change-monitors/ccm-123') {
            return http.Response(
              jsonEncode({
                'serviceType': 'CONTENT_CHANGE_MONITOR',
                'monitor': sampleMonitor,
                'summary': sampleSummary,
                'runs': sampleRuns,
              }),
              200,
            );
          }
          return http.Response('{}', 404);
        }),
      );

      await tester.pumpWidget(MaterialApp(
        home: ContentChangeMonitorDetailsScreen(
          api: api,
          monitorId: 'ccm-123',
        ),
      ));
      await tester.pumpAndSettle();

      expect(find.text('Change Monitor Details'), findsOneWidget);
      expect(find.text('https://api.example.com/v1/page'), findsOneWidget);
      expect(find.text('FIRST OBSERVATION'), findsOneWidget);
      expect(find.text('NO CHANGE'), findsOneWidget);
      expect(find.text('CONTENT CHANGED'), findsOneWidget);
      expect(find.text('FETCH FAILED'), findsOneWidget);
      expect(find.text('Cancel & Refund'), findsOneWidget);
    });

    testWidgets('renders creation screen with fields and capability indicator', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());
      addTearDown(() => tester.view.resetDevicePixelRatio());

      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          if (req.url.path == '/tasks/capabilities') {
            return http.Response(
              jsonEncode({
                'contentChangeMonitorEnabled': true,
                'publicDataFetchEnabled': true,
              }),
              200,
            );
          }
          if (req.url.path == '/tasks/regions') {
            return http.Response(
              jsonEncode({
                'regions': [
                  {'region': 'Pakistan', 'activeNodes': 5}
                ]
              }),
              200,
            );
          }
          if (req.url.path == '/wallet') {
            return http.Response(
              jsonEncode({
                'wallet': {'balance': 1000}
              }),
              200,
            );
          }
          if (req.url.path == '/tasks/estimate') {
            return http.Response(
              jsonEncode({
                'estimatedCostCredits': 10,
              }),
              200,
            );
          }
          return http.Response('{}', 404);
        }),
      );

      await tester.pumpWidget(MaterialApp(
        home: CreateContentChangeMonitorScreen(api: api),
      ));
      await tester.pumpAndSettle();

      expect(find.text('Create Change Monitor'), findsOneWidget);
      expect(find.text('Target & Region'), findsOneWidget);
      expect(find.text('Schedule Monitor'), findsOneWidget);
    });
  });
}

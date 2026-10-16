import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:netshare_node_app/services/client_api.dart';
import 'package:netshare_node_app/screens/client/uptime_monitors_screen.dart';
import 'package:netshare_node_app/screens/client/create_uptime_monitor_screen.dart';
import 'package:netshare_node_app/screens/client/uptime_monitor_details_screen.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final sampleMonitor = {
    '_id': 'mon-123',
    'targetUrl': 'https://api.example.com/health',
    'targetRegion': 'Pakistan',
    'expectedStatusCode': 200,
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
    'status': 'active',
    'nextRunAt': '2026-10-16T12:00:00.000Z',
    'lastRunAt': '2026-10-16T11:45:00.000Z',
    'createdAt': '2026-10-16T10:00:00.000Z',
  };

  final sampleSummary = {
    'measuredChecks': 4,
    'failedExecutions': 0,
    'uptimePercent': 100.0,
    'averageLatencyMs': 125.5,
    'p50LatencyMs': 120,
    'p95LatencyMs': 140,
    'trends': [
      {
        'date': '2026-10-16',
        'checks': 4,
        'uptimePercent': 100.0,
        'averageLatencyMs': 125.5,
      }
    ],
  };

  final sampleRuns = [
    {
      '_id': 'run-1',
      'sequence': 1,
      'region': 'Pakistan',
      'expectedStatusCode': 200,
      'httpStatus': 200,
      'responseLatencyMs': 120,
      'availabilitySuccess': true,
      'errorReason': null,
      'nodeRegion': 'Pakistan',
      'costCredits': 10,
      'scheduledAt': '2026-10-16T11:45:00.000Z',
      'completedAt': '2026-10-16T11:45:02.000Z',
      'status': 'completed',
    }
  ];

  group('ClientApi Regional Uptime Monitoring endpoints', () {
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
              'serviceType': 'REGIONAL_UPTIME_MONITOR',
              'monitors': [sampleMonitor],
            }),
            200,
          );
        }),
      );

      final result = await api.uptimeMonitors();
      expect(captured!.method, 'GET');
      expect(captured!.url.path, '/uptime-monitors');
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
              'monitor': sampleMonitor,
              'summary': sampleSummary,
              'runs': sampleRuns,
            }),
            200,
          );
        }),
      );

      final result = await api.uptimeMonitor('mon-123');
      expect(captured!.method, 'GET');
      expect(captured!.url.path, '/uptime-monitors/mon-123');
      expect(result['monitor']['_id'], 'mon-123');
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
              'serviceType': 'REGIONAL_UPTIME_MONITOR',
              'monitor': sampleMonitor,
              'pricePerRunCredits': 10,
            }),
            201,
          );
        }),
      );

      final input = {
        'targetUrl': 'https://api.example.com/health',
        'targetRegion': 'Pakistan',
        'expectedStatusCode': 200,
        'intervalMinutes': 15,
        'maxRuns': 50,
        'creditBudget': 500,
      };

      await api.createUptimeMonitor(input, idempotencyKey: 'test-key-12345');
      expect(captured!.method, 'POST');
      expect(captured!.url.path, '/uptime-monitors');
      expect(captured!.headers['idempotency-key'], 'test-key-12345');
      final decodedBody = jsonDecode(captured!.body);
      expect(decodedBody['targetUrl'], 'https://api.example.com/health');
    });

    test('sends correct DELETE request for monitor cancellation', () async {
      http.Request? captured;
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'test-token',
        client: MockClient((req) async {
          captured = req;
          return http.Response(
            jsonEncode({
              'monitor': {...sampleMonitor, 'status': 'cancelled'},
              'cancelled': true,
            }),
            200,
          );
        }),
      );

      final result = await api.cancelUptimeMonitor('mon-123');
      expect(captured!.method, 'DELETE');
      expect(captured!.url.path, '/uptime-monitors/mon-123');
      expect(result['cancelled'], true);
      expect(result['monitor']['status'], 'cancelled');
    });
  });

  group('UptimeMonitorsScreen', () {
    testWidgets('displays warning banner when capability is disabled', (
      tester,
    ) async {
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          if (req.url.path == '/tasks/capabilities') {
            return http.Response(
              jsonEncode({'regionalUptimeMonitorEnabled': false}),
              200,
            );
          }
          if (req.url.path == '/uptime-monitors') {
            return http.Response(jsonEncode({'monitors': []}), 200);
          }
          return http.Response('{}', 404);
        }),
      );

      await tester.pumpWidget(MaterialApp(home: UptimeMonitorsScreen(api: api)));
      await tester.pumpAndSettle();

      expect(
        find.text(
          'Regional Uptime Monitoring is currently disabled by backend policy. Active monitors cannot be scheduled or executed.',
        ),
        findsOneWidget,
      );
      expect(find.text('No Uptime Monitors Yet'), findsOneWidget);
    });

    testWidgets('renders monitor list items with status and progress', (
      tester,
    ) async {
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          if (req.url.path == '/tasks/capabilities') {
            return http.Response(
              jsonEncode({'regionalUptimeMonitorEnabled': true}),
              200,
            );
          }
          if (req.url.path == '/uptime-monitors') {
            return http.Response(
              jsonEncode({
                'monitors': [sampleMonitor],
              }),
              200,
            );
          }
          return http.Response('{}', 404);
        }),
      );

      await tester.pumpWidget(MaterialApp(home: UptimeMonitorsScreen(api: api)));
      await tester.pumpAndSettle();

      expect(find.text('https://api.example.com/health'), findsOneWidget);
      expect(find.text('ACTIVE'), findsOneWidget);
      expect(find.text('Pakistan'), findsOneWidget);
      expect(find.text('Every 15m'), findsOneWidget);
      expect(find.text('HTTP 200'), findsOneWidget);
      expect(find.text('Runs: 4 / 50'), findsOneWidget);
    });
  });

  group('UptimeMonitorDetailsScreen', () {
    testWidgets('displays real metrics and does not fabricate missing data', (
      tester,
    ) async {
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          return http.Response(
            jsonEncode({
              'monitor': sampleMonitor,
              'summary': sampleSummary,
              'runs': sampleRuns,
            }),
            200,
          );
        }),
      );

      await tester.pumpWidget(
        MaterialApp(
          home: UptimeMonitorDetailsScreen(api: api, monitorId: 'mon-123'),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('100.00%'), findsOneWidget);
      expect(find.text('120 ms'), findsWidgets);
      expect(find.text('140 ms'), findsOneWidget);
      expect(find.text('125.5 ms'), findsOneWidget);
      expect(find.text('500 credits'), findsOneWidget);
      expect(find.text('450 credits'), findsOneWidget);
      expect(find.text('Cancel Monitor'), findsOneWidget);
    });

    testWidgets('shows N/A and -- when monitor has no executed runs', (
      tester,
    ) async {
      final emptySummary = {
        'measuredChecks': 0,
        'failedExecutions': 0,
        'uptimePercent': null,
        'averageLatencyMs': null,
        'p50LatencyMs': null,
        'p95LatencyMs': null,
        'trends': [],
      };

      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          return http.Response(
            jsonEncode({
              'monitor': {
                ...sampleMonitor,
                'completedRuns': 0,
                'spentCredits': 0,
                'scheduledRuns': 0,
              },
              'summary': emptySummary,
              'runs': [],
            }),
            200,
          );
        }),
      );

      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());
      addTearDown(() => tester.view.resetDevicePixelRatio());

      await tester.pumpWidget(
        MaterialApp(
          home: UptimeMonitorDetailsScreen(api: api, monitorId: 'mon-123'),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('N/A'), findsOneWidget);
      expect(find.text('--'), findsWidgets);
      expect(find.text('No execution runs recorded yet.'), findsOneWidget);
    });

    testWidgets('cancelling monitor invokes DELETE endpoint and confirms', (
      tester,
    ) async {
      var deleteCalled = false;
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          if (req.method == 'DELETE' && req.url.path == '/uptime-monitors/mon-123') {
            deleteCalled = true;
            return http.Response(
              jsonEncode({
                'monitor': {...sampleMonitor, 'status': 'cancelled'},
                'cancelled': true,
              }),
              200,
            );
          }
          return http.Response(
            jsonEncode({
              'monitor': sampleMonitor,
              'summary': sampleSummary,
              'runs': sampleRuns,
            }),
            200,
          );
        }),
      );

      await tester.pumpWidget(
        MaterialApp(
          home: UptimeMonitorDetailsScreen(api: api, monitorId: 'mon-123'),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Cancel Monitor'));
      await tester.pumpAndSettle();

      expect(find.text('Cancel Monitor?'), findsOneWidget);
      expect(
        find.textContaining('Remaining available credits (450)'),
        findsOneWidget,
      );

      await tester.tap(find.widgetWithText(FilledButton, 'Cancel Monitor'));
      await tester.pumpAndSettle();

      expect(deleteCalled, isTrue);
    });
  });

  group('CreateUptimeMonitorScreen', () {
    testWidgets('validates HTTPS target URL input format strictly', (
      tester,
    ) async {
      final api = ClientApi(
        role: 'platform_client',
        baseUrl: 'http://test',
        tokenProvider: () async => 'token',
        client: MockClient((req) async {
          if (req.url.path == '/tasks/capabilities') {
            return http.Response(
              jsonEncode({'regionalUptimeMonitorEnabled': true}),
              200,
            );
          }
          if (req.url.path == '/node/availability') {
            return http.Response(
              jsonEncode({
                'regions': [
                  {'region': 'Pakistan'}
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
                'quote': {'totalCredits': 10}
              }),
              200,
            );
          }
          return http.Response('{}', 200);
        }),
      );

      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());
      addTearDown(() => tester.view.resetDevicePixelRatio());

      await tester.pumpWidget(
        MaterialApp(home: CreateUptimeMonitorScreen(api: api)),
      );
      await tester.pumpAndSettle();

      // Enter invalid HTTP url
      await tester.enterText(
        find.byType(TextFormField).first,
        'http://insecure.test',
      );
      await tester.tap(find.text('Schedule Monitor'));
      await tester.pumpAndSettle();

      expect(find.text('Target URL must use https://'), findsOneWidget);
    });
  });
}

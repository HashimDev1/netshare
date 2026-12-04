import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/widgets/live_node_metrics.dart';

void main() {
  testWidgets(
    'live metrics show actual throughput/session and label packet loss unmeasured',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: LiveNodeMetrics(
              tunLoader: () async => {
                'state': 'connected',
                'uploadSpeedMbps': 1.25,
                'downloadSpeedMbps': 2.5,
                'routingSessionId': 'route1',
              },
              sessionLoader: () async => {
                'status': 'active',
                'sessionId': 'session1',
                'node': {'region': 'Pakistan'},
                'latency': 42,
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('1.250 Mbps'), findsOneWidget);
      await tester.tap(find.text('Connection details'));
      await tester.pumpAndSettle();
      expect(find.textContaining('session1'), findsOneWidget);
      expect(find.text('Packet loss'), findsOneWidget);
      expect(find.text('Not measured'), findsWidgets);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'unavailable live measurements do not display invented zero values',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: LiveNodeMetrics(
              tunLoader: () async => throw Exception('Unavailable'),
              sessionLoader: () async => {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Live metrics unavailable — retrying.'), findsOneWidget);
      expect(find.text('Upload'), findsOneWidget);
      expect(find.text('Not measured'), findsWidgets);
      expect(find.text('0.000 Mbps'), findsNothing);
      expect(find.text('0%'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'idle state shows routing off and unmeasured rates without fabricated traffic',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: LiveNodeMetrics(
              tunLoader: () async => {
                'state': 'idle',
                'uploadSpeedMbps': 0.0,
                'downloadSpeedMbps': 0.0,
                'routingSessionId': '',
              },
              sessionLoader: () async => {
                'status': 'standby',
                'sessionId': '',
                'node': {'region': 'Pakistan'},
                'latency': null,
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('ROUTING OFF'), findsOneWidget);
      expect(find.text('Not measured'), findsWidgets);
      await tester.pumpWidget(const SizedBox());
    },
  );
}

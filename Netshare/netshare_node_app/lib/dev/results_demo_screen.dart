import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../widgets/result_evidence_view.dart';

const resultsDemoEnabled =
    kDebugMode &&
    bool.fromEnvironment('NETSHARE_RESULTS_DEMO', defaultValue: false);

// Presentation fixtures only. No API, task submission, wallet or storage writes.
class ResultsDemoScreen extends StatelessWidget {
  const ResultsDemoScreen({super.key});
  @override
  Widget build(BuildContext context) {
    if (!resultsDemoEnabled) {
      return const Scaffold(
        body: Center(child: Text('Development presentation is unavailable.')),
      );
    }
    final rows = [182, 196, 171, 234, 198]
        .asMap()
        .entries
        .map(
          (entry) => <String, dynamic>{
            'execution': entry.key + 1,
            'success': true,
            'statusCode': 200,
            'latencyMs': entry.value,
            'responseSizeBytes': 2048,
            'completedAt': '2026-10-17T08:30:00Z',
          },
        )
        .toList();
    return EvidenceTheme(
      child: Scaffold(
        appBar: AppBar(title: const Text('DEMO DATA')),
        body: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Card(
              child: Padding(
                padding: EdgeInsets.all(18),
                child: Text(
                  'DEMO DATA — sample presentation fixtures. No live execution, transactions, or storage writes.',
                ),
              ),
            ),
            ResultEvidenceView(
              task: const {
                'serviceType': 'performance_testing',
                'status': 'settled',
              },
              evidence: {
                'origin': {'label': 'DEMO DATA · sample performance result'},
                'hasResult': true,
                'quality': 'structured',
                'recordedAt': '2026-10-17T08:30:00Z',
                'httpStatus': 200,
                'executions': rows,
                'metrics': {
                  'averageLatencyMs': 196.2,
                  'minLatencyMs': 171,
                  'maxLatencyMs': 234,
                  'transferredBytes': 10240,
                  'averageTtfbMs': null,
                },
                'tun': {'samples': 0},
              },
            ),
          ],
        ),
      ),
    );
  }
}

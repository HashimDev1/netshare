import 'dart:convert';
import 'package:flutter/material.dart';
import '../services/api_service.dart';
import '../widgets/client_widgets.dart';
import '../widgets/result_evidence_view.dart';

class NodeEvidenceScreen extends StatefulWidget {
  const NodeEvidenceScreen({super.key});
  @override
  State<NodeEvidenceScreen> createState() => _NodeEvidenceScreenState();
}

class _NodeEvidenceScreenState extends State<NodeEvidenceScreen> {
  late Future<Map<String, dynamic>> _data;
  @override
  void initState() {
    super.initState();
    _data = load();
  }

  Future<Map<String, dynamic>> load() =>
      ApiService.get('/node/evidence', auth: true);
  void refresh() => setState(() => _data = load());
  @override
  Widget build(BuildContext context) => EvidenceTheme(
    child: Scaffold(
      appBar: AppBar(
        title: const Text('Participation evidence'),
        actions: [TextButton(onPressed: refresh, child: const Text('Refresh'))],
      ),
      body: AsyncPanel(
        future: _data,
        retry: refresh,
        builder: (data) => ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Text(
              'Persisted results and completed task-reward ledger entries.',
              style: TextStyle(color: Colors.grey, fontSize: 12),
            ),
            const SizedBox(height: 14),
            EvidenceMetrics(
              values: {
                'Completed tasks': evidenceValue(data['completedTasks']),
                'Earned task credits': evidenceValue(
                  data['earnedCredits'],
                  'cr',
                ),
                'Participation sessions': evidenceValue(
                  data['participationSessions'],
                ),
                'Reward entries': evidenceValue(data['rewardTransactions']),
              },
            ),
            const SizedBox(height: 18),
            Text('${data['tunNote']}'),
            for (final row in evidenceRows(data['results']))
              Card(
                child: ExpansionTile(
                  title: Text('Task ${row['taskId']}'),
                  subtitle: Text('${row['targetUrl']}'),
                  children: [
                    ResultEvidenceView(
                      task: {
                        'serviceType': row['serviceType'],
                        'status': 'recorded',
                      },
                      evidence: Map<String, dynamic>.from(
                        row['evidence'] as Map,
                      ),
                    ),
                  ],
                ),
              ),
            const SizedBox(height: 12),
            const Text('Participation sessions · latest 25'),
            for (final row in evidenceRows(data['sessions']))
              Card(
                child: ExpansionTile(
                  title: Text('${row['status']} · ${row['startTime']}'),
                  children: [
                    Padding(
                      padding: const EdgeInsets.all(14),
                      child: SelectableText(
                        const JsonEncoder.withIndent('  ').convert(row),
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    ),
  );
}

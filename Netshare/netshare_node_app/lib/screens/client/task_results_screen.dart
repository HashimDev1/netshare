import 'package:flutter/material.dart';
import '../../services/client_api.dart';
import '../../widgets/client_widgets.dart';
import '../../widgets/result_evidence_view.dart';
import 'task_details_screen.dart';

class TaskResultsScreen extends StatefulWidget {
  final ClientApi api;
  const TaskResultsScreen({super.key, required this.api});
  @override
  State<TaskResultsScreen> createState() => _TaskResultsScreenState();
}

class _TaskResultsScreenState extends State<TaskResultsScreen> {
  late Future<Map<String, dynamic>> _data;
  String _service = 'all', _region = 'all', _status = 'all';
  int _page = 1, _limit = 25;
  @override
  void initState() {
    super.initState();
    _data = load();
  }

  Future<Map<String, dynamic>> load() => widget.api.results(
    service: _service,
    region: _region,
    status: _status,
    page: _page,
    limit: _limit,
  );
  void refresh() => setState(() => _data = load());
  Widget filter(
    String label,
    String value,
    List<String> options,
    void Function(String) change,
  ) => DropdownButtonFormField<String>(
    initialValue: value,
    decoration: InputDecoration(labelText: label),
    isExpanded: true,
    items: {'all', ...options}
        .map(
          (item) => DropdownMenuItem(
            value: item,
            child: Text(item.replaceAll('_', ' ')),
          ),
        )
        .toList(),
    onChanged: (value) {
      if (value != null) {
        setState(() {
          change(value);
          _page = 1;
          _data = load();
        });
      }
    },
  );
  @override
  Widget build(BuildContext context) => EvidenceTheme(
    child: Scaffold(
      appBar: AppBar(
        title: const Text('Results & evidence'),
        actions: [TextButton(onPressed: refresh, child: const Text('Refresh'))],
      ),
      body: AsyncPanel(
        future: _data,
        retry: refresh,
        builder: (data) {
          final summary = data['summary'] as Map? ?? {};
          final tasks = evidenceRows(data['tasks']);
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              const Text(
                'Persisted task records. Measurements appear only when execution evidence exists.',
                style: TextStyle(color: Colors.grey, fontSize: 12),
              ),
              const SizedBox(height: 14),
              EvidenceMetrics(
                values: {
                  'Total tasks': evidenceValue(summary['total']),
                  'Completed / settled': evidenceValue(summary['completed']),
                  'Failed tasks': evidenceValue(summary['failed']),
                  'Pending / running': evidenceValue(summary['pending']),
                },
              ),
              const SizedBox(height: 18),
              filter(
                'Service',
                _service,
                (data['services'] as List? ?? []).cast<String>(),
                (value) => _service = value,
              ),
              const SizedBox(height: 10),
              filter(
                'Region',
                _region,
                (data['regions'] as List? ?? []).cast<String>(),
                (value) => _region = value,
              ),
              const SizedBox(height: 10),
              filter('Status', _status, [
                'pending',
                'assigned',
                'running',
                'completed',
                'settled',
                'failed',
                'cancelled',
              ], (value) => _status = value),
              const SizedBox(height: 10),
              DropdownButtonFormField<int>(
                initialValue: _limit,
                decoration: const InputDecoration(labelText: 'Rows per page'),
                items: [20, 25, 50, 100]
                    .map(
                      (value) =>
                          DropdownMenuItem(value: value, child: Text('$value')),
                    )
                    .toList(),
                onChanged: (value) {
                  if (value != null) {
                    setState(() {
                      _limit = value;
                      _page = 1;
                      _data = load();
                    });
                  }
                },
              ),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  TextButton(
                    onPressed: _page > 1
                        ? () {
                            _page--;
                            refresh();
                          }
                        : null,
                    child: const Text('Previous'),
                  ),
                  Text(
                    'Page $_page of ${(data['pages'] as num?)?.toInt().clamp(1, 100000) ?? 1}',
                  ),
                  TextButton(
                    onPressed: _page < (data['pages'] as num? ?? 0)
                        ? () {
                            _page++;
                            refresh();
                          }
                        : null,
                    child: const Text('Next'),
                  ),
                ],
              ),
              if (tasks.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(28),
                  child: Text('No matching task records.'),
                ),
              for (final item in tasks)
                Builder(
                  builder: (context) {
                    final task = Map<String, dynamic>.from(item['task'] as Map);
                    final evidence = item['evidence'] as Map? ?? {};
                    return Card(
                      child: ListTile(
                        title: Text('${task['targetUrl']}'),
                        subtitle: Text(
                          '${task['displayServiceType'] ?? task['serviceType']} · ${task['targetRegion']}\n${task['status']} · ${evidence['recordedAt'] ?? task['createdAt']}\n${(evidence['origin'] as Map?)?['label'] ?? 'No result payload'}',
                        ),
                        isThreeLine: true,
                        onTap: () => Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => TaskDetailsScreen(
                              api: widget.api,
                              taskId: task['_id'].toString(),
                            ),
                          ),
                        ),
                      ),
                    );
                  },
                ),
            ],
          );
        },
      ),
    ),
  );
}

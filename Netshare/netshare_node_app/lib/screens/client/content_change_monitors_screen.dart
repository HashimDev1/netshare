import 'package:flutter/material.dart';
import '../../services/client_api.dart';
import '../../models/content_change_monitor.dart';
import '../../widgets/client_widgets.dart';
import 'create_content_change_monitor_screen.dart';
import 'content_change_monitor_details_screen.dart';

class ContentChangeMonitorsScreen extends StatefulWidget {
  final ClientApi api;
  const ContentChangeMonitorsScreen({super.key, required this.api});

  @override
  State<ContentChangeMonitorsScreen> createState() =>
      _ContentChangeMonitorsScreenState();
}

class _ContentChangeMonitorsScreenState
    extends State<ContentChangeMonitorsScreen> {
  late Future<List<Map<String, dynamic>>> _data;

  @override
  void initState() {
    super.initState();
    _data = load();
  }

  Future<List<Map<String, dynamic>>> load() async {
    return Future.wait([
      widget.api.capabilities(),
      widget.api.contentChangeMonitors(),
    ]);
  }

  void refresh() {
    setState(() {
      _data = load();
    });
  }

  Future<void> open(Widget screen) async {
    await Navigator.push(context, MaterialPageRoute(builder: (_) => screen));
    if (mounted) refresh();
  }

  Color _statusColor(String status) {
    switch (status) {
      case 'active':
        return Colors.green;
      case 'completed':
        return Colors.blue;
      case 'budget_exhausted':
        return Colors.amber.shade700;
      case 'cancelled':
        return Colors.grey;
      default:
        return Colors.blueGrey;
    }
  }

  String _statusLabel(String status) {
    switch (status) {
      case 'active':
        return 'ACTIVE';
      case 'completed':
        return 'COMPLETED';
      case 'budget_exhausted':
        return 'BUDGET EXHAUSTED';
      case 'cancelled':
        return 'CANCELLED';
      default:
        return status.toUpperCase();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Content Change Monitors'),
        actions: [
          IconButton(
            onPressed: refresh,
            icon: const Icon(Icons.refresh),
            tooltip: 'Refresh',
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () =>
            open(CreateContentChangeMonitorScreen(api: widget.api)),
        icon: const Icon(Icons.add),
        label: const Text('New Monitor'),
      ),
      body: AsyncPanel<List<Map<String, dynamic>>>(
        future: _data,
        retry: refresh,
        builder: (results) {
          final capabilities = results[0];
          final creationEnabled =
              capabilities['contentChangeMonitorEnabled'] == true &&
              capabilities['publicDataFetchEnabled'] == true;
          final rawMonitors = results[1]['monitors'] as List? ?? [];
          final monitors = rawMonitors
              .map((item) => ContentChangeMonitor.fromJson(
                  Map<String, dynamic>.from(item as Map)))
              .toList();

          final totalMonitors = monitors.length;
          final activeMonitors =
              monitors.where((m) => m.status == 'active').length;
          final totalChanges =
              monitors.fold<int>(0, (sum, m) => sum + m.totalChanges);
          final completedChecks =
              monitors.fold<int>(0, (sum, m) => sum + m.completedRuns);
          final creditUsage =
              monitors.fold<int>(0, (sum, m) => sum + m.spentCredits);

          return RefreshIndicator(
            onRefresh: () async => refresh(),
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (!creationEnabled)
                  Card(
                    color: Colors.red.shade900.withAlpha(50),
                    margin: const EdgeInsets.only(bottom: 16),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Icon(Icons.shield_outlined,
                              color: Colors.red.shade300, size: 24),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'Content Change Monitoring Disabled',
                                  style: TextStyle(
                                    fontWeight: FontWeight.bold,
                                    color: Colors.red.shade200,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  'Both CONTENT_CHANGE_MONITOR_ENABLED and PUBLIC_DATA_FETCH_ENABLED '
                                  'are required for automated decentralized change monitoring.',
                                  style: TextStyle(
                                    fontSize: 12,
                                    color: Colors.red.shade100,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),

                // Dashboard summary metrics (Task 4)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Change Monitoring Overview',
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const SizedBox(height: 12),
                        Row(
                          children: [
                            _miniMetric('Monitors', '$totalMonitors',
                                '$activeMonitors active'),
                            _miniMetric('Changes', '$totalChanges',
                                'SHA-256 diffs'),
                            _miniMetric('Checks', '$completedChecks',
                                '$creditUsage credits'),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 16),

                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'Monitors (${monitors.length})',
                      style: const TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),

                if (monitors.isEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 40),
                    child: Center(
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(Icons.difference_outlined,
                              size: 48, color: Colors.grey.shade600),
                          const SizedBox(height: 12),
                          const Text(
                            'No content change monitors yet',
                            style: TextStyle(fontSize: 16),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            'Schedule automated cryptographic diff checks.',
                            style: TextStyle(
                              fontSize: 12,
                              color: Colors.grey.shade400,
                            ),
                          ),
                        ],
                      ),
                    ),
                  )
                else
                  ...monitors.map((m) {
                    final progress = m.maxRuns > 0
                        ? (m.completedRuns / m.maxRuns).clamp(0.0, 1.0)
                        : 0.0;

                    return Card(
                      margin: const EdgeInsets.only(bottom: 12),
                      child: InkWell(
                        onTap: () => open(ContentChangeMonitorDetailsScreen(
                          api: widget.api,
                          monitorId: m.id,
                        )),
                        borderRadius: BorderRadius.circular(12),
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      m.targetUrl,
                                      style: const TextStyle(
                                        fontWeight: FontWeight.bold,
                                        fontSize: 15,
                                      ),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 8,
                                      vertical: 3,
                                    ),
                                    decoration: BoxDecoration(
                                      color: _statusColor(m.status)
                                          .withAlpha(35),
                                      borderRadius: BorderRadius.circular(6),
                                      border: Border.all(
                                        color: _statusColor(m.status)
                                            .withAlpha(90),
                                      ),
                                    ),
                                    child: Text(
                                      _statusLabel(m.status),
                                      style: TextStyle(
                                        fontSize: 10,
                                        fontWeight: FontWeight.bold,
                                        color: _statusColor(m.status),
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 8),

                              Row(
                                children: [
                                  Chip(
                                    visualDensity: VisualDensity.compact,
                                    label: Text(m.targetRegion,
                                        style: const TextStyle(fontSize: 11)),
                                    padding: EdgeInsets.zero,
                                  ),
                                  const SizedBox(width: 6),
                                  Chip(
                                    visualDensity: VisualDensity.compact,
                                    label: Text('Every ${m.intervalMinutes}m',
                                        style: const TextStyle(fontSize: 11)),
                                    padding: EdgeInsets.zero,
                                  ),
                                  const SizedBox(width: 6),
                                  Chip(
                                    visualDensity: VisualDensity.compact,
                                    backgroundColor: m.changeStatus == 'changed'
                                        ? Colors.amber.shade900.withAlpha(50)
                                        : m.changeStatus == 'no_change'
                                            ? Colors.green.shade900.withAlpha(50)
                                            : null,
                                    label: Text(
                                      m.changeStatus == 'changed'
                                          ? 'Changed (${m.totalChanges})'
                                          : m.changeStatus == 'no_change'
                                              ? 'No Change'
                                              : 'Baseline Pending',
                                      style: TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.bold,
                                        color: m.changeStatus == 'changed'
                                            ? Colors.amber.shade300
                                            : m.changeStatus == 'no_change'
                                                ? Colors.green.shade300
                                                : Colors.grey.shade400,
                                      ),
                                    ),
                                    padding: EdgeInsets.zero,
                                  ),
                                ],
                              ),
                              const SizedBox(height: 10),

                              ClipRRect(
                                borderRadius: BorderRadius.circular(4),
                                child: LinearProgressIndicator(
                                  value: progress,
                                  minHeight: 6,
                                  backgroundColor: Colors.grey.shade800,
                                ),
                              ),
                              const SizedBox(height: 6),

                              Row(
                                mainAxisAlignment:
                                    MainAxisAlignment.spaceBetween,
                                children: [
                                  Text(
                                    '${m.completedRuns} / ${m.maxRuns} runs',
                                    style: TextStyle(
                                      fontSize: 11,
                                      color: Colors.grey.shade400,
                                    ),
                                  ),
                                  Text(
                                    '${m.spentCredits} / ${m.creditBudget} credits',
                                    style: TextStyle(
                                      fontSize: 11,
                                      color: Colors.grey.shade400,
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ),
                    );
                  }),
              ],
            ),
          );
        },
      ),
    );
  }

  Widget _miniMetric(String title, String val, String sub) {
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title,
              style: TextStyle(fontSize: 11, color: Colors.grey.shade400)),
          const SizedBox(height: 2),
          Text(val,
              style:
                  const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
          Text(sub,
              style: TextStyle(fontSize: 10, color: Colors.grey.shade500)),
        ],
      ),
    );
  }
}

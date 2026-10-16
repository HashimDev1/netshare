import 'package:flutter/material.dart';
import '../../services/client_api.dart';
import '../../models/uptime_monitor.dart';
import '../../widgets/client_widgets.dart';
import 'create_uptime_monitor_screen.dart';
import 'uptime_monitor_details_screen.dart';

class UptimeMonitorsScreen extends StatefulWidget {
  final ClientApi api;
  const UptimeMonitorsScreen({super.key, required this.api});

  @override
  State<UptimeMonitorsScreen> createState() => _UptimeMonitorsScreenState();
}

class _UptimeMonitorsScreenState extends State<UptimeMonitorsScreen> {
  late Future<List<Map<String, dynamic>>> _data;

  @override
  void initState() {
    super.initState();
    _data = load();
  }

  Future<List<Map<String, dynamic>>> load() async {
    return Future.wait([
      widget.api.capabilities(),
      widget.api.uptimeMonitors(),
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
        title: const Text('Regional Uptime Monitors'),
        actions: [
          IconButton(
            onPressed: refresh,
            icon: const Icon(Icons.refresh),
            tooltip: 'Refresh',
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => open(CreateUptimeMonitorScreen(api: widget.api)),
        icon: const Icon(Icons.add),
        label: const Text('New Monitor'),
      ),
      body: AsyncPanel<List<Map<String, dynamic>>>(
        future: _data,
        retry: refresh,
        builder: (results) {
          final capabilities = results[0];
          final enabled = capabilities['regionalUptimeMonitorEnabled'] == true;
          final rawMonitors = results[1]['monitors'] as List? ?? [];
          final monitors = rawMonitors
              .map((item) => UptimeMonitor.fromJson(Map<String, dynamic>.from(item as Map)))
              .toList();

          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (!enabled)
                Card(
                  color: Colors.red.shade900.withAlpha(50),
                  shape: RoundedRectangleBorder(
                    side: BorderSide(color: Colors.red.shade400),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: const Padding(
                    padding: EdgeInsets.all(12),
                    child: Row(
                      children: [
                        Icon(Icons.shield_outlined, color: Colors.amber),
                        SizedBox(width: 12),
                        Expanded(
                          child: Text(
                            'Regional Uptime Monitoring is currently disabled by backend policy. Active monitors cannot be scheduled or executed.',
                            style: TextStyle(fontSize: 13),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              const SizedBox(height: 8),
              if (monitors.isEmpty)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(32),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(Icons.sensors_outlined, size: 48, color: Colors.grey),
                        const SizedBox(height: 16),
                        const Text(
                          'No Uptime Monitors Yet',
                          style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                        ),
                        const SizedBox(height: 8),
                        const Text(
                          'Schedule continuous synthetic health checks dispatched from regional NetShare nodes.',
                          textAlign: TextAlign.center,
                          style: TextStyle(color: Colors.grey),
                        ),
                        const SizedBox(height: 16),
                        FilledButton.icon(
                          onPressed: enabled
                              ? () => open(CreateUptimeMonitorScreen(api: widget.api))
                              : null,
                          icon: const Icon(Icons.add),
                          label: const Text('Create Uptime Monitor'),
                        ),
                      ],
                    ),
                  ),
                )
              else
                ...monitors.map((m) {
                  final totalExecutions = m.completedRuns + m.failedRuns;
                  final progress = m.maxRuns > 0
                      ? (totalExecutions / m.maxRuns).clamp(0.0, 1.0)
                      : 0.0;

                  return Card(
                    margin: const EdgeInsets.only(bottom: 12),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(12),
                      onTap: () => open(
                        UptimeMonitorDetailsScreen(
                          api: widget.api,
                          monitorId: m.id,
                        ),
                      ),
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Expanded(
                                  child: Text(
                                    m.targetUrl,
                                    style: const TextStyle(
                                      fontSize: 16,
                                      fontWeight: FontWeight.bold,
                                    ),
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                    vertical: 4,
                                  ),
                                  decoration: BoxDecoration(
                                    color: _statusColor(m.status).withAlpha(40),
                                    border: Border.all(color: _statusColor(m.status)),
                                    borderRadius: BorderRadius.circular(4),
                                  ),
                                  child: Text(
                                    _statusLabel(m.status),
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.bold,
                                      color: _statusColor(m.status),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Wrap(
                              spacing: 8,
                              runSpacing: 4,
                              children: [
                                Chip(
                                  avatar: const Icon(Icons.public, size: 14),
                                  label: Text(m.targetRegion),
                                  padding: EdgeInsets.zero,
                                  visualDensity: VisualDensity.compact,
                                ),
                                Chip(
                                  avatar: const Icon(Icons.timer_outlined, size: 14),
                                  label: Text('Every ${m.intervalMinutes}m'),
                                  padding: EdgeInsets.zero,
                                  visualDensity: VisualDensity.compact,
                                ),
                                Chip(
                                  avatar: const Icon(Icons.check_circle_outline, size: 14),
                                  label: Text('HTTP ${m.expectedStatusCode}'),
                                  padding: EdgeInsets.zero,
                                  visualDensity: VisualDensity.compact,
                                ),
                              ],
                            ),
                            const SizedBox(height: 12),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Text(
                                  'Runs: $totalExecutions / ${m.maxRuns}',
                                  style: const TextStyle(fontSize: 12, color: Colors.grey),
                                ),
                                Text(
                                  '${(progress * 100).toInt()}%',
                                  style: const TextStyle(fontSize: 12, fontWeight: FontWeight.bold),
                                ),
                              ],
                            ),
                            const SizedBox(height: 4),
                            LinearProgressIndicator(value: progress),
                            const SizedBox(height: 12),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Text(
                                  'Budget: ${m.spentCredits} / ${m.creditBudget} credits',
                                  style: const TextStyle(fontSize: 12),
                                ),
                                const Text(
                                  'Details →',
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                    color: Colors.blue,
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
          );
        },
      ),
    );
  }
}

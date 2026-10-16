import '../../widgets/result_evidence_view.dart';
import 'package:flutter/material.dart';
import '../../services/client_api.dart';
import '../../models/uptime_monitor.dart';
import '../../widgets/client_widgets.dart';

class UptimeMonitorDetailsScreen extends StatefulWidget {
  final ClientApi api;
  final String monitorId;
  const UptimeMonitorDetailsScreen({
    super.key,
    required this.api,
    required this.monitorId,
  });

  @override
  State<UptimeMonitorDetailsScreen> createState() =>
      _UptimeMonitorDetailsScreenState();
}

class _UptimeMonitorDetailsScreenState
    extends State<UptimeMonitorDetailsScreen> {
  late Future<Map<String, dynamic>> _data;
  bool _cancelling = false;

  @override
  void initState() {
    super.initState();
    _data = widget.api.uptimeMonitor(widget.monitorId, limit: 500);
  }

  void refresh() {
    setState(() {
      _data = widget.api.uptimeMonitor(widget.monitorId, limit: 500);
    });
  }

  Future<void> _cancelMonitor(UptimeMonitor monitor) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cancel Monitor?'),
        content: Text(
          'Future scheduled checks will be stopped immediately. '
          'Remaining available credits (${monitor.availableCredits}) will be refunded to your wallet.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Keep Active'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Cancel Monitor'),
          ),
        ],
      ),
    );

    if (confirmed != true) return;

    setState(() {
      _cancelling = true;
    });

    try {
      await widget.api.cancelUptimeMonitor(widget.monitorId);
      if (mounted) {
        mobileMessage(
          context,
          'Monitor cancelled and unused credits refunded.',
        );
        refresh();
      }
    } catch (e) {
      if (mounted) {
        mobileMessage(context, 'Failed to cancel monitor: $e');
      }
    } finally {
      if (mounted) {
        setState(() {
          _cancelling = false;
        });
      }
    }
  }

  Widget _metricCard(String label, String value, String subtitle) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              label,
              style: const TextStyle(fontSize: 11, color: Colors.grey),
            ),
            const SizedBox(height: 4),
            Text(
              value,
              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 2),
            Text(
              subtitle,
              style: const TextStyle(fontSize: 10, color: Colors.grey),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return EvidenceTheme(
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Monitor Details'),
          actions: [
            IconButton(
              onPressed: refresh,
              icon: const Icon(Icons.refresh),
              tooltip: 'Refresh',
            ),
          ],
        ),
        body: AsyncPanel<Map<String, dynamic>>(
          future: _data,
          retry: refresh,
          builder: (res) {
            final monitor = UptimeMonitor.fromJson(
              res['monitor'] as Map<String, dynamic>,
            );
            final summary = UptimeSummary.fromJson(
              res['summary'] as Map<String, dynamic>? ?? {},
            );
            final rawRuns = res['runs'] as List? ?? [];
            final runs = rawRuns
                .map(
                  (r) =>
                      UptimeRun.fromJson(Map<String, dynamic>.from(r as Map)),
                )
                .toList();

            final uptimeText = summary.uptimePercent != null
                ? '${summary.uptimePercent!.toStringAsFixed(2)}%'
                : 'N/A';
            final p50Text = summary.p50LatencyMs != null
                ? '${summary.p50LatencyMs} ms'
                : '--';
            final p95Text = summary.p95LatencyMs != null
                ? '${summary.p95LatencyMs} ms'
                : '--';
            final avgText = summary.averageLatencyMs != null
                ? '${summary.averageLatencyMs!.toStringAsFixed(1)} ms'
                : '--';

            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                // Target URL & Info Card
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        SelectableText(
                          monitor.targetUrl,
                          style: const TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 4,
                          children: [
                            Chip(
                              avatar: const Icon(Icons.public, size: 14),
                              label: Text(monitor.targetRegion),
                            ),
                            Chip(
                              avatar: const Icon(
                                Icons.timer_outlined,
                                size: 14,
                              ),
                              label: Text('Every ${monitor.intervalMinutes}m'),
                            ),
                            Chip(
                              avatar: const Icon(
                                Icons.check_circle_outline,
                                size: 14,
                              ),
                              label: Text(
                                'Expected HTTP ${monitor.expectedStatusCode}',
                              ),
                            ),
                            Chip(
                              label: Text(monitor.status.toUpperCase()),
                              backgroundColor: monitor.isActive
                                  ? Colors.green.withAlpha(40)
                                  : Colors.grey.withAlpha(40),
                            ),
                          ],
                        ),
                        if (monitor.canCancel) ...[
                          const SizedBox(height: 12),
                          OutlinedButton.icon(
                            style: OutlinedButton.styleFrom(
                              foregroundColor: Colors.red,
                            ),
                            onPressed: _cancelling
                                ? null
                                : () => _cancelMonitor(monitor),
                            icon: const Icon(Icons.cancel_outlined),
                            label: Text(
                              _cancelling ? 'Cancelling...' : 'Cancel Monitor',
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12),

                // Metrics Grid
                Row(
                  children: [
                    Expanded(
                      child: _metricCard(
                        'UPTIME',
                        uptimeText,
                        '${summary.measuredChecks - summary.failedExecutions} of ${summary.measuredChecks} checks',
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: _metricCard(
                        'p50 LATENCY',
                        p50Text,
                        '50th percentile',
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: _metricCard(
                        'p95 LATENCY',
                        p95Text,
                        '95th percentile',
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: _metricCard(
                        'AVG LATENCY',
                        avgText,
                        '${summary.measuredChecks} samples',
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),

                // Credit & Budget Details
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Financial Budget Breakdown',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const Divider(),
                        infoTile(
                          'Total Reserved Budget',
                          '${monitor.creditBudget} credits',
                        ),
                        infoTile(
                          'Spent Credits',
                          '${monitor.spentCredits} credits',
                        ),
                        infoTile(
                          'Available Balance',
                          '${monitor.availableCredits} credits',
                        ),
                        infoTile(
                          'In-Flight Credits',
                          '${monitor.inFlightCredits} credits',
                        ),
                        if (monitor.refundedCredits > 0)
                          infoTile(
                            'Refunded Credits',
                            '${monitor.refundedCredits} credits',
                          ),
                        infoTile(
                          'Price Per Probe',
                          '${monitor.perRunCredits} credits',
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12),

                MonitorEvidenceView(data: res, uptime: true),
                // Run History
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Probe Executions (${runs.length})',
                          style: const TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const SizedBox(height: 8),
                        if (runs.isEmpty)
                          const Padding(
                            padding: EdgeInsets.symmetric(vertical: 24),
                            child: Center(
                              child: Text(
                                'No execution runs recorded yet.',
                                style: TextStyle(color: Colors.grey),
                              ),
                            ),
                          )
                        else
                          ...runs.map((r) {
                            final isSuccess = r.availabilitySuccess;
                            final statusColor = r.status == 'completed'
                                ? (isSuccess
                                      ? Colors.green
                                      : Colors.amber.shade700)
                                : (r.status == 'failed'
                                      ? Colors.red
                                      : Colors.blue);

                            return ListTile(
                              contentPadding: EdgeInsets.zero,
                              leading: CircleAvatar(
                                radius: 16,
                                backgroundColor: statusColor.withAlpha(40),
                                child: Text(
                                  '#${r.sequence}',
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.bold,
                                    color: statusColor,
                                  ),
                                ),
                              ),
                              title: Text(
                                r.httpStatus != null
                                    ? 'HTTP ${r.httpStatus} · ${r.responseLatencyMs != null ? "${r.responseLatencyMs} ms" : "--"}'
                                    : r.status.toUpperCase(),
                                style: const TextStyle(
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                              subtitle: Text(
                                r.errorReason ??
                                    'Matched expected HTTP ${r.expectedStatusCode} (${r.nodeRegion ?? r.region})',
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                              trailing: Text(
                                r.completedAt != null
                                    ? '${r.completedAt!.hour.toString().padLeft(2, '0')}:${r.completedAt!.minute.toString().padLeft(2, '0')}:${r.completedAt!.second.toString().padLeft(2, '0')}'
                                    : (r.status),
                                style: const TextStyle(
                                  fontSize: 12,
                                  color: Colors.grey,
                                ),
                              ),
                            );
                          }),
                      ],
                    ),
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}

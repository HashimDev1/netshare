import '../../widgets/result_evidence_view.dart';
import 'package:flutter/material.dart';
import '../../services/client_api.dart';
import '../../models/content_change_monitor.dart';
import '../../widgets/client_widgets.dart';

class ContentChangeMonitorDetailsScreen extends StatefulWidget {
  final ClientApi api;
  final String monitorId;
  const ContentChangeMonitorDetailsScreen({
    super.key,
    required this.api,
    required this.monitorId,
  });

  @override
  State<ContentChangeMonitorDetailsScreen> createState() =>
      _ContentChangeMonitorDetailsScreenState();
}

class _ContentChangeMonitorDetailsScreenState
    extends State<ContentChangeMonitorDetailsScreen> {
  late Future<Map<String, dynamic>> _data;
  bool _cancelling = false;

  @override
  void initState() {
    super.initState();
    _data = widget.api.contentChangeMonitor(widget.monitorId, limit: 500);
  }

  void refresh() {
    setState(() {
      _data = widget.api.contentChangeMonitor(widget.monitorId, limit: 500);
    });
  }

  Future<void> _cancelMonitor(ContentChangeMonitor monitor) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cancel Change Monitor?'),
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
      await widget.api.cancelContentChangeMonitor(widget.monitorId);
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

  Color _runStatusColor(String status) {
    switch (status) {
      case 'first_observation':
        return Colors.cyan;
      case 'no_change':
        return Colors.green;
      case 'changed':
        return Colors.amber.shade700;
      case 'failed':
        return Colors.red;
      case 'running':
        return Colors.blue;
      case 'queued':
        return Colors.blueGrey;
      case 'cancelled':
        return Colors.grey;
      default:
        return Colors.blueGrey;
    }
  }

  String _runStatusLabel(String status) {
    switch (status) {
      case 'first_observation':
        return 'FIRST OBSERVATION';
      case 'no_change':
        return 'NO CHANGE';
      case 'changed':
        return 'CONTENT CHANGED';
      case 'failed':
        return 'FETCH FAILED';
      case 'running':
        return 'RUNNING';
      case 'queued':
        return 'QUEUED';
      case 'cancelled':
        return 'CANCELLED';
      default:
        return status.toUpperCase();
    }
  }

  String _formatHash(String? hash) {
    if (hash == null || hash.isEmpty) return '--';
    if (hash.length <= 12) return hash;
    return '${hash.substring(0, 12)}...';
  }

  @override
  Widget build(BuildContext context) {
    return EvidenceTheme(
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Change Monitor Details'),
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
            final monitorData = res['monitor'] as Map<String, dynamic>? ?? {};
            final summaryData = res['summary'] as Map<String, dynamic>? ?? {};
            final rawRuns = res['runs'] as List? ?? [];

            final monitor = ContentChangeMonitor.fromJson(monitorData);
            final summary = ContentChangeSummary.fromJson(summaryData);
            final runs = rawRuns
                .map(
                  (r) => ContentChangeRun.fromJson(
                    Map<String, dynamic>.from(r as Map),
                  ),
                )
                .toList();

            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Icon(
                              Icons.language,
                              color: Colors.blue,
                              size: 24,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    monitor.targetUrl,
                                    style: const TextStyle(
                                      fontWeight: FontWeight.bold,
                                      fontSize: 16,
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    '${monitor.targetRegion} · Every ${monitor.intervalMinutes}m',
                                    style: TextStyle(
                                      fontSize: 12,
                                      color: Colors.grey.shade400,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 4,
                              ),
                              decoration: BoxDecoration(
                                color: monitor.isActive
                                    ? Colors.green.withAlpha(40)
                                    : Colors.grey.withAlpha(40),
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Text(
                                monitor.status.toUpperCase(),
                                style: TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.bold,
                                  color: monitor.isActive
                                      ? Colors.green
                                      : Colors.grey,
                                ),
                              ),
                            ),
                          ],
                        ),
                        if (monitor.canCancel) ...[
                          const Divider(height: 24),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                'Refundable: ${monitor.availableCredits} credits',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: Colors.grey.shade400,
                                ),
                              ),
                              FilledButton.tonal(
                                style: FilledButton.styleFrom(
                                  foregroundColor: Colors.red.shade300,
                                ),
                                onPressed: _cancelling
                                    ? null
                                    : () => _cancelMonitor(monitor),
                                child: _cancelling
                                    ? const SizedBox(
                                        height: 16,
                                        width: 16,
                                        child: CircularProgressIndicator(
                                          strokeWidth: 2,
                                        ),
                                      )
                                    : const Text('Cancel & Refund'),
                              ),
                            ],
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 16),

                // Metric cards
                Row(
                  children: [
                    Expanded(
                      child: _metricCard(
                        'BASELINE STATUS',
                        monitor.changeStatus == 'changed'
                            ? 'CHANGED'
                            : monitor.changeStatus == 'no_change'
                            ? 'NO CHANGE'
                            : 'PENDING',
                        monitor.baselineContentHash != null
                            ? _formatHash(monitor.baselineContentHash)
                            : 'Awaiting 1st run',
                      ),
                    ),
                    Expanded(
                      child: _metricCard(
                        'TOTAL CHANGES',
                        '${summary.totalChanges}',
                        'SHA-256 diff events',
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),

                Row(
                  children: [
                    Expanded(
                      child: _metricCard(
                        'CHECKS COMPLETED',
                        '${summary.measuredChecks} / ${monitor.maxRuns}',
                        '${summary.failedExecutions} failed runs',
                      ),
                    ),
                    Expanded(
                      child: _metricCard(
                        'AVERAGE LATENCY',
                        summary.averageLatencyMs != null
                            ? '${summary.averageLatencyMs!.round()} ms'
                            : '--',
                        summary.p50LatencyMs != null
                            ? 'p50: ${summary.p50LatencyMs} ms'
                            : '--',
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 16),

                // Cryptographic Baseline Card
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Row(
                          children: [
                            Icon(Icons.tag, size: 20, color: Colors.blue),
                            SizedBox(width: 8),
                            Text(
                              'Cryptographic Baseline (SHA-256)',
                              style: TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        Text(
                          'Bounded to 16 KiB. Only 64-character SHA-256 hashes are persisted; '
                          'raw HTML/JSON is never stored or synthetically diffed.',
                          style: TextStyle(
                            fontSize: 11,
                            color: Colors.grey.shade400,
                          ),
                        ),
                        const SizedBox(height: 12),
                        Container(
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(
                            color: Colors.black26,
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text(
                                'Baseline Digest:',
                                style: TextStyle(
                                  fontSize: 11,
                                  color: Colors.grey,
                                ),
                              ),
                              const SizedBox(height: 2),
                              SelectableText(
                                monitor.baselineContentHash ??
                                    'Awaiting first valid run',
                                style: const TextStyle(
                                  fontFamily: 'monospace',
                                  fontSize: 11,
                                  color: Colors.lightBlueAccent,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 16),

                // Credit Budget Breakdown
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Credit Accounting',
                          style: TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const SizedBox(height: 10),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceAround,
                          children: [
                            _budgetCol(
                              'Reserved',
                              '${monitor.creditBudget} cr',
                            ),
                            _budgetCol('Spent', '${monitor.spentCredits} cr'),
                            _budgetCol(
                              'Available',
                              '${monitor.availableCredits} cr',
                            ),
                            _budgetCol(
                              'Refunded',
                              '${monitor.refundedCredits} cr',
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 20),

                MonitorEvidenceView(data: res, uptime: false),
                Text(
                  'Execution History (${runs.length} runs)',
                  style: const TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                const SizedBox(height: 8),

                if (runs.isEmpty)
                  const Padding(
                    padding: EdgeInsets.all(24),
                    child: Center(
                      child: Text(
                        'No runs executed yet. Polling begins shortly.',
                        style: TextStyle(color: Colors.grey),
                      ),
                    ),
                  )
                else
                  ...runs.map((r) {
                    return Card(
                      margin: const EdgeInsets.only(bottom: 8),
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Text(
                                  '#${r.sequence}',
                                  style: const TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontFamily: 'monospace',
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 6,
                                    vertical: 2,
                                  ),
                                  decoration: BoxDecoration(
                                    color: _runStatusColor(
                                      r.status,
                                    ).withAlpha(40),
                                    borderRadius: BorderRadius.circular(4),
                                  ),
                                  child: Text(
                                    _runStatusLabel(r.status),
                                    style: TextStyle(
                                      fontSize: 10,
                                      fontWeight: FontWeight.bold,
                                      color: _runStatusColor(r.status),
                                    ),
                                  ),
                                ),
                                const Spacer(),
                                Text(
                                  r.httpStatus != null
                                      ? 'HTTP ${r.httpStatus}'
                                      : '--',
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                    color: r.httpStatus == 200
                                        ? Colors.green
                                        : Colors.amber,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 6),
                            Row(
                              children: [
                                if (r.contentHash != null)
                                  Text(
                                    'SHA: ${_formatHash(r.contentHash)}',
                                    style: const TextStyle(
                                      fontFamily: 'monospace',
                                      fontSize: 11,
                                      color: Colors.lightBlueAccent,
                                    ),
                                  ),
                                const Spacer(),
                                Text(
                                  r.responseLatencyMs != null
                                      ? '${r.responseLatencyMs!.round()} ms'
                                      : '--',
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: Colors.grey.shade400,
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Text(
                                  r.nodeRegion != null &&
                                          r.nodeRegion!.isNotEmpty
                                      ? r.nodeRegion!
                                      : r.region,
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: Colors.grey.shade400,
                                  ),
                                ),
                              ],
                            ),
                            if (r.errorReason != null &&
                                r.errorReason!.isNotEmpty) ...[
                              const SizedBox(height: 4),
                              Text(
                                r.errorReason!,
                                style: TextStyle(
                                  fontSize: 11,
                                  color: Colors.red.shade300,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    );
                  }),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _budgetCol(String label, String val) {
    return Column(
      children: [
        Text(label, style: const TextStyle(fontSize: 11, color: Colors.grey)),
        const SizedBox(height: 2),
        Text(
          val,
          style: const TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
        ),
      ],
    );
  }
}

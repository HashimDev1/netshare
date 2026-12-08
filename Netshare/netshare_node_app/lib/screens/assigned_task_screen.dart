import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/wallet_model.dart';
import '../services/node_service.dart';
import '../widgets/netshare_ui.dart';
import '../widgets/status_badge.dart';
import 'node_evidence_screen.dart';

enum ActivityTimeframe { today, sevenDays, thirtyDays }

class AssignedTaskScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? taskLoader;
  final Future<Map<String, dynamic>> Function()? evidenceLoader;
  final bool embedded;

  const AssignedTaskScreen({
    super.key,
    this.taskLoader,
    this.evidenceLoader,
    this.embedded = false,
  });

  @override
  State<AssignedTaskScreen> createState() => _AssignedTaskScreenState();
}

class _AssignedTaskScreenState extends State<AssignedTaskScreen> {
  ActivityTimeframe _timeframe = ActivityTimeframe.today;
  bool _loading = true;
  String? _error;
  Map<String, dynamic>? _taskPayload;
  Map<String, dynamic>? _evidencePayload;

  @override
  void initState() {
    super.initState();
    loadData();
  }

  Future<void> loadData() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final results = await Future.wait([
        (widget.taskLoader ?? NodeService.getAssignedTask)(),
        (widget.evidenceLoader ?? NodeService.getNodeEvidence)(),
      ]);
      if (!mounted) return;
      setState(() {
        _taskPayload = results[0];
        _evidencePayload = results[1];
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = userFriendlyError(e, fallback: 'Unable to load activity right now.');
        _loading = false;
      });
    }
  }

  DateTime _cutoff() {
    final now = DateTime.now();
    switch (_timeframe) {
      case ActivityTimeframe.today:
        return DateTime(now.year, now.month, now.day);
      case ActivityTimeframe.sevenDays:
        return now.subtract(const Duration(days: 7));
      case ActivityTimeframe.thirtyDays:
        return now.subtract(const Duration(days: 30));
    }
  }

  List<Map<String, dynamic>> _mapList(dynamic value) {
    return (value as List? ?? [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
  }

  DateTime? _parseTimestamp(Map<String, dynamic> row) {
    final evidence = row['evidence'] is Map ? row['evidence'] as Map : null;
    final raw = evidence?['recordedAt'] ??
        row['completedAt'] ??
        row['endTime'] ??
        row['startTime'] ??
        row['createdAt'];
    return DateTime.tryParse(raw?.toString() ?? '')?.toLocal();
  }

  String _formatServiceType(dynamic raw) {
    final text = raw?.toString().trim() ?? '';
    if (text.isEmpty) return 'Verification task';
    switch (text.toLowerCase()) {
      case 'public_data_fetch':
        return 'Public data fetch';
      case 'ssl_check':
        return 'TLS verification';
      case 'browser_page_inspect':
        return 'Page inspect verification';
      case 'intelligence_document_fetch':
        return 'Document verification';
      case 'performance_testing':
        return 'Latency check';
      case 'localization_testing':
        return 'Localization check';
      default:
        return text.replaceAll('_', ' ');
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final body = SafeArea(
      child: RefreshIndicator(
        color: p.cyan,
        backgroundColor: p.surface,
        onRefresh: loadData,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 14, 20, 28),
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  'Activity',
                  style: TextStyle(
                    color: p.textPrimary,
                    fontSize: 24,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.4,
                  ),
                ),
                IconButton(
                  onPressed: _loading ? null : loadData,
                  icon: Icon(Icons.refresh_rounded, color: p.textSecondary, size: 20),
                  tooltip: 'Refresh',
                ),
              ],
            ),
            const SizedBox(height: 12),
            _buildTimeframeChips(p),
            const SizedBox(height: 18),
            Text(
              'Contribution overview',
              style: TextStyle(
                color: p.textSecondary,
                fontSize: 13.5,
                fontWeight: FontWeight.w500,
              ),
            ),
            const SizedBox(height: 10),
            _buildOverviewCard(p),
            if (_taskPayload?['assignedTask'] != null) ...[
              const SizedBox(height: 16),
              _buildActiveTaskBanner(
                p,
                Map<String, dynamic>.from(_taskPayload!['assignedTask'] as Map),
              ),
            ],
            const SizedBox(height: 24),
            Text(
              'Task history',
              style: TextStyle(
                color: p.textPrimary,
                fontSize: 17,
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 6),
            _buildHistoryLinks(p),
          ],
        ),
      ),
    );

    if (widget.embedded) return body;
    return Scaffold(
      backgroundColor: p.canvas,
      body: body,
    );
  }

  Widget _buildTimeframeChips(NetSharePalette p) {
    const items = [
      (ActivityTimeframe.today, 'Today'),
      (ActivityTimeframe.sevenDays, '7 days'),
      (ActivityTimeframe.thirtyDays, '30 days'),
    ];
    return Row(
      children: items.asMap().entries.map((entry) {
        final idx = entry.key;
        final (value, label) = entry.value;
        final selected = _timeframe == value;
        return Expanded(
          child: Padding(
            padding: EdgeInsets.only(right: idx < items.length - 1 ? 8 : 0),
            child: InkWell(
              onTap: () => setState(() => _timeframe = value),
              borderRadius: BorderRadius.circular(10),
              child: Container(
                height: 36,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: selected
                      ? p.cyan.withValues(alpha: 0.16)
                      : p.surfaceElevated,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: selected
                        ? p.cyan.withValues(alpha: 0.45)
                        : p.borderSubtle,
                  ),
                ),
                child: Text(
                  label,
                  style: TextStyle(
                    color: selected ? p.cyan : p.textSecondary,
                    fontSize: 13,
                    fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                  ),
                ),
              ),
            ),
          ),
        );
      }).toList(),
    );
  }

  Widget _buildOverviewCard(NetSharePalette p) {
    if (_loading) {
      return NetShareSurfaceBox(
        padding: const EdgeInsets.symmetric(vertical: 34, horizontal: 16),
        child: Center(
          child: SizedBox(
            width: 24,
            height: 24,
            child: CircularProgressIndicator(strokeWidth: 2.2, color: p.cyan),
          ),
        ),
      );
    }

    if (_error != null) {
      return NetShareSurfaceBox(
        padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
        child: Column(
          children: [
            Text(
              'No activity loaded',
              style: TextStyle(
                color: p.textSecondary,
                fontSize: 16,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'Connect to retrieve activity',
              textAlign: TextAlign.center,
              style: TextStyle(color: p.textMuted, fontSize: 12.5),
            ),
            const SizedBox(height: 12),
            InkWell(
              onTap: loadData,
              child: Text(
                'Retry connection',
                style: TextStyle(
                  color: p.cyan,
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
        ),
      );
    }

    final evidence = _evidencePayload ?? const {};
    final summary = evidence['summary'] is Map
        ? Map<String, dynamic>.from(evidence['summary'] as Map)
        : const <String, dynamic>{};
    final allResults = _mapList(evidence['results']);
    final allSessions = _mapList(evidence['sessions']);
    final cutoff = _cutoff();

    final filteredResults = allResults.where((row) {
      final ts = _parseTimestamp(row);
      return ts == null || !ts.isBefore(cutoff);
    }).toList();
    final filteredSessions = allSessions.where((row) {
      final ts = _parseTimestamp(row);
      return ts == null || !ts.isBefore(cutoff);
    }).toList();

    final summaryTasks =
        (evidence['completedTasks'] ?? summary['completedTasks'] ?? 0) as num;
    final summaryCredits =
        (evidence['earnedCredits'] ?? summary['settledRewardSum'] ?? 0) as num;

    final hasRows = filteredResults.isNotEmpty || filteredSessions.isNotEmpty;
    final hasAnyRecordedSummary = summaryTasks > 0 || summaryCredits > 0;

    if (!hasRows && !hasAnyRecordedSummary) {
      return NetShareSurfaceBox(
        padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
        child: Column(
          children: [
            Text(
              'No activity recorded',
              style: TextStyle(
                color: p.textSecondary,
                fontSize: 16,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'Completed tasks and sessions will appear here.',
              textAlign: TextAlign.center,
              style: TextStyle(color: p.textMuted, fontSize: 12.5),
            ),
          ],
        ),
      );
    }

    final displayedTasks = filteredResults.isNotEmpty
        ? filteredResults.length
        : summaryTasks.toInt();
    final displayedSessions = filteredSessions.isNotEmpty
        ? filteredSessions.length
        : (evidence['participationSessions'] as num? ?? 0).toInt();
    final sessionCredits = filteredSessions.fold<num>(
      0,
      (sum, row) => sum + (row['creditsEarned'] as num? ?? 0),
    );
    final displayedCredits = sessionCredits > 0 ? sessionCredits : summaryCredits;
    final totalDataMb = filteredSessions.fold<num>(
      0,
      (sum, row) =>
          sum + ((row['bandwidthUsedMB'] ?? row['bandwidthUsed'] ?? 0) as num),
    );

    return NetShareSurfaceBox(
      child: Row(
        children: [
          Expanded(
            child: _overviewStat(p, 'Tasks', '$displayedTasks', p.textPrimary),
          ),
          Expanded(
            child: _overviewStat(p, 'Sessions', '$displayedSessions', p.textPrimary),
          ),
          Expanded(
            child: _overviewStat(p, 'Earned', '${formatCredits(displayedCredits)} cr', p.emerald),
          ),
          Expanded(
            child: _overviewStat(p, 'Data', '${totalDataMb.toStringAsFixed(totalDataMb == 0 ? 0 : 2)} MB', p.cyan),
          ),
        ],
      ),
    );
  }

  Widget _overviewStat(NetSharePalette p, String label, String value, Color color) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(color: p.textMuted, fontSize: 11.5),
        ),
        const SizedBox(height: 4),
        Text(
          value,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            color: color,
            fontSize: 16,
            fontWeight: FontWeight.w700,
          ),
        ),
      ],
    );
  }

  Widget _buildActiveTaskBanner(NetSharePalette p, Map<String, dynamic> assignment) {
    final task = assignment['taskId'] is Map
        ? Map<String, dynamic>.from(assignment['taskId'] as Map)
        : const <String, dynamic>{};
    final status = assignment['status']?.toString() ?? 'running';
    final service = _formatServiceType(task['serviceType']);
    final region = task['targetRegion']?.toString() ?? 'Verified egress';

    return NetShareSurfaceBox(
      padding: const EdgeInsets.all(14),
      borderColor: p.cyan.withValues(alpha: 0.35),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Active routing task',
                  style: TextStyle(
                    color: p.textPrimary,
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  '$service · $region',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.textMuted, fontSize: 12.5),
                ),
              ],
            ),
          ),
          const SizedBox(width: 10),
          StatusBadge(text: status.toUpperCase()),
        ],
      ),
    );
  }

  Widget _buildHistoryLinks(NetSharePalette p) {
    final evidence = _evidencePayload;
    final summary = evidence?['summary'] is Map
        ? Map<String, dynamic>.from(evidence!['summary'] as Map)
        : const <String, dynamic>{};
    final tasksCount = _error == null && evidence != null
        ? '${evidence['completedTasks'] ?? summary['completedTasks'] ?? 0}'
        : null;
    final sessionsCount = _error == null && evidence != null
        ? '${evidence['participationSessions'] ?? _mapList(evidence['sessions']).length}'
        : null;
    final rewardsText = _error == null && evidence != null
        ? '${formatCredits((evidence['earnedCredits'] ?? summary['settledRewardSum']) as num?)} cr'
        : null;

    void openSection(EvidenceSection section) {
      Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => NodeEvidenceScreen(
            evidenceLoader: widget.evidenceLoader,
            initialSection: section,
          ),
        ),
      );
    }

    return Column(
      children: [
        NetShareListRow(
          title: 'Completed tasks',
          valueText: tasksCount,
          onTap: () => openSection(EvidenceSection.tasks),
        ),
        NetShareListRow(
          title: 'Participation sessions',
          valueText: sessionsCount,
          onTap: () => openSection(EvidenceSection.sessions),
        ),
        NetShareListRow(
          title: 'Contribution history',
          onTap: () => openSection(EvidenceSection.overview),
        ),
        NetShareListRow(
          title: 'Earned rewards',
          valueText: rewardsText,
          valueColor: p.emerald,
          showDivider: false,
          onTap: () => openSection(EvidenceSection.rewards),
        ),
      ],
    );
  }
}

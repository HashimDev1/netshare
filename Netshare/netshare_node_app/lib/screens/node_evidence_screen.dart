import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';
import '../models/wallet_model.dart';
import '../services/node_service.dart';
import '../widgets/netshare_ui.dart';
import '../widgets/result_evidence_view.dart';
import '../widgets/status_badge.dart';

enum EvidenceSection { overview, tasks, sessions, rewards }

class NodeEvidenceScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? evidenceLoader;
  final EvidenceSection initialSection;

  const NodeEvidenceScreen({
    super.key,
    this.evidenceLoader,
    this.initialSection = EvidenceSection.overview,
  });

  @override
  State<NodeEvidenceScreen> createState() => _NodeEvidenceScreenState();
}

class _NodeEvidenceScreenState extends State<NodeEvidenceScreen> {
  late Future<Map<String, dynamic>> _data;

  @override
  void initState() {
    super.initState();
    _data = _loadEvidence();
  }

  Future<Map<String, dynamic>> _loadEvidence() {
    return (widget.evidenceLoader ?? NodeService.getNodeEvidence)();
  }

  void refresh() => setState(() {
    _data = _loadEvidence();
  });

  List<Map<String, dynamic>> _records(dynamic value) {
    return (value as List? ?? [])
        .whereType<Map>()
        .map((item) => Map<String, dynamic>.from(item))
        .toList();
  }

  String _formatServiceType(dynamic raw) {
    final text = raw?.toString().trim() ?? '';
    if (text.isEmpty) return 'Network verification task';
    switch (text.toLowerCase()) {
      case 'public_data_fetch':
        return 'Public web fetch';
      case 'ssl_check':
        return 'SSL / TLS certificate check';
      case 'browser_page_inspect':
        return 'Page render verification';
      case 'intelligence_document_fetch':
        return 'Document verification';
      case 'performance_testing':
        return 'Latency measurement';
      case 'localization_testing':
        return 'Regional language check';
      default:
        return text.replaceAll('_', ' ');
    }
  }

  String _formatDate(dynamic value) {
    final parsed = DateTime.tryParse(value?.toString() ?? '')?.toLocal();
    if (parsed == null) return 'Unknown';
    final mm = parsed.month.toString().padLeft(2, '0');
    final dd = parsed.day.toString().padLeft(2, '0');
    final hh = parsed.hour.toString().padLeft(2, '0');
    final min = parsed.minute.toString().padLeft(2, '0');
    return '${parsed.year}-$mm-$dd $hh:$min';
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final section = widget.initialSection;
    final title = switch (section) {
      EvidenceSection.tasks => 'Completed tasks',
      EvidenceSection.sessions => 'Participation sessions',
      EvidenceSection.rewards => 'Earned rewards',
      EvidenceSection.overview => 'Contribution history',
    };

    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: Text(
          title,
          style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            onPressed: refresh,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: SafeArea(
        child: FutureBuilder<Map<String, dynamic>>(
          future: _data,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return Center(child: CircularProgressIndicator(color: p.cyan));
            }
            if (snapshot.hasError) {
              return Center(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: NetShareSurfaceBox(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          'Unable to load contribution history',
                          style: TextStyle(
                            color: p.textPrimary,
                            fontSize: 15,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 6),
                        Text(
                          userFriendlyError(snapshot.error),
                          textAlign: TextAlign.center,
                          style: TextStyle(color: p.textMuted, fontSize: 13),
                        ),
                        const SizedBox(height: 14),
                        TextButton(
                          onPressed: refresh,
                          child: Text(
                            'Retry connection',
                            style: TextStyle(
                              color: p.cyan,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              );
            }

            final data = snapshot.data ?? {};
            final summary = data['summary'] is Map
                ? Map<String, dynamic>.from(data['summary'] as Map)
                : const <String, dynamic>{};
            final results = _records(data['results']);
            final sessions = _records(data['sessions']);
            final completedTasks = data['completedTasks'] ?? summary['completedTasks'] ?? results.length;
            final earnedCredits = data['earnedCredits'] ?? summary['settledRewardSum'] ?? 0;
            final sessionCount = data['participationSessions'] ?? sessions.length;
            final rewardCount = data['rewardTransactions'] ?? 0;

            return RefreshIndicator(
              color: p.cyan,
              backgroundColor: p.surface,
              onRefresh: () async => refresh(),
              child: ListView(
                padding: const EdgeInsets.fromLTRB(20, 10, 20, 32),
                children: [
                  const Text(
                    'Participation evidence',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Persisted results and completed task-reward ledger entries.',
                    style: TextStyle(color: p.textMuted, fontSize: 12.5),
                  ),
                  const SizedBox(height: 16),
                  Row(
                    children: [
                      Expanded(
                        child: NetShareCompactMetricTile(
                          label: 'Completed tasks',
                          value: '$completedTasks',
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: NetShareCompactMetricTile(
                          label: 'Earned credits',
                          value: '${formatCredits(earnedCredits as num?)} cr',
                          valueColor: p.emerald,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: NetShareCompactMetricTile(
                          label: 'Sessions',
                          value: '$sessionCount',
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: NetShareCompactMetricTile(
                          label: 'Reward entries',
                          value: '$rewardCount',
                          valueColor: p.cyan,
                        ),
                      ),
                    ],
                  ),
                  if (section != EvidenceSection.sessions) ...[
                    const SizedBox(height: 22),
                    NetShareSectionLabel('Task records (${results.length})'),
                    if (results.isEmpty)
                      NetShareSurfaceBox(
                        child: Center(
                          child: Text(
                            'No completed task records yet.',
                            style: TextStyle(color: p.textMuted, fontSize: 13),
                          ),
                        ),
                      )
                    else
                      ...results.map((row) {
                        final evidence = Map<String, dynamic>.from(
                          row['evidence'] as Map? ?? {},
                        );
                        final settlement = row['settlement'] is Map
                            ? Map<String, dynamic>.from(row['settlement'] as Map)
                            : null;
                        final rewardVal = (settlement?['nodeRewardCredits'] ?? row['rewardEarned']) as num?;
                        final completedLabel = _formatDate(row['completedAt'] ?? evidence['recordedAt']);
                        final regionLabel = row['observedExitCountry']?.toString() ??
                            evidence['observedExitCountry']?.toString() ??
                            'Unknown';
                        final bwMb = (row['bandwidthUsedMB'] as num?) ?? 0;
                        final execStatus = settlement?['settlementStatus']?.toString() ??
                            (row['success'] == false ? 'failed' : 'verified');
                        return Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: NetShareSurfaceBox(
                            padding: EdgeInsets.zero,
                            child: Theme(
                              data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
                              child: ExpansionTile(
                                tilePadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                                title: Row(
                                  children: [
                                    Expanded(
                                      child: Text(
                                        _formatServiceType(row['serviceType']),
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          color: p.textPrimary,
                                          fontSize: 14,
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                    ),
                                    if (rewardVal != null)
                                      Text(
                                        '+${formatCredits(rewardVal)} cr',
                                        style: TextStyle(
                                          color: p.emerald,
                                          fontSize: 13.5,
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                  ],
                                ),
                                subtitle: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      'Task ${row['taskId'] ?? 'unknown'}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(color: p.textSecondary, fontSize: 12),
                                    ),
                                    Text(
                                      '$regionLabel · $completedLabel · ${bwMb.toStringAsFixed(2)} MB',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(color: p.textMuted, fontSize: 11.5),
                                    ),
                                  ],
                                ),
                                trailing: StatusBadge(text: execStatus.toUpperCase()),
                                children: [
                                  Padding(
                                    padding: const EdgeInsets.fromLTRB(14, 0, 14, 14),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        if (settlement != null) ...[
                                          Container(
                                            margin: const EdgeInsets.only(bottom: 10),
                                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                                            decoration: BoxDecoration(
                                              color: p.surfaceElevated,
                                              borderRadius: BorderRadius.circular(8),
                                              border: Border.all(color: p.borderSubtle),
                                            ),
                                            child: Column(
                                              children: [
                                                NetShareListRow(
                                                  title: 'Eligible execution charge',
                                                  valueText: '${formatCredits(settlement['eligibleExecutionChargeCredits'] as num?)} cr',
                                                  showChevron: false,
                                                ),
                                                NetShareListRow(
                                                  title: 'Node revenue share',
                                                  valueText: '${settlement['nodeRevenueSharePercent'] ?? 70}%',
                                                  showChevron: false,
                                                ),
                                                NetShareListRow(
                                                  title: 'Node reward',
                                                  valueText: '${formatCredits(settlement['nodeRewardCredits'] as num?)} cr',
                                                  valueColor: p.emerald,
                                                  showChevron: false,
                                                ),
                                                NetShareListRow(
                                                  title: 'Platform allocation',
                                                  valueText: '${formatCredits(settlement['platformAllocationCredits'] as num?)} cr',
                                                  showChevron: false,
                                                ),
                                                NetShareListRow(
                                                  title: 'Settlement status',
                                                  valueText: execStatus.toUpperCase(),
                                                  valueColor: p.cyan,
                                                  showChevron: false,
                                                  showDivider: false,
                                                ),
                                              ],
                                            ),
                                          ),
                                        ],
                                        ResultEvidenceView(
                                          task: {
                                            'serviceType': row['serviceType'],
                                            'status': 'recorded',
                                          },
                                          evidence: evidence,
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        );
                      }),
                  ],
                  if (section == EvidenceSection.sessions || section == EvidenceSection.overview) ...[
                    const SizedBox(height: 22),
                    NetShareSectionLabel('Participation sessions (${sessions.length})'),
                    if (sessions.isEmpty)
                      NetShareSurfaceBox(
                        child: Center(
                          child: Text(
                            'No participation sessions recorded yet.',
                            style: TextStyle(color: p.textMuted, fontSize: 13),
                          ),
                        ),
                      )
                    else
                      NetShareSurfaceBox(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                        child: Column(
                          children: sessions.asMap().entries.map((entry) {
                            final idx = entry.key;
                            final row = entry.value;
                            final status = row['status']?.toString() ?? 'completed';
                            final bandwidthMb = row['bandwidthUsedMB'] ?? row['bandwidthUsed'] ?? 0;
                            final credits = row['creditsEarned'] ?? 0;
                            return NetShareListRow(
                              title: status[0].toUpperCase() + status.substring(1),
                              subtitle: 'Started ${_formatDate(row['startTime'])} · $bandwidthMb MB',
                              valueText: '+${formatCredits(credits as num?)} cr',
                              valueColor: p.emerald,
                              showChevron: false,
                              showDivider: idx < sessions.length - 1,
                            );
                          }).toList(),
                        ),
                      ),
                  ],
                ],
              ),
            );
          },
        ),
      ),
    );
  }
}

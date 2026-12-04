import 'package:flutter/material.dart';

import '../core/theme/app_theme.dart';
import '../services/node_service.dart';
import '../widgets/client_widgets.dart';
import '../widgets/status_badge.dart';
import '../widgets/custom_button.dart';
import 'node_evidence_screen.dart';

class AssignedTaskScreen extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? taskLoader;
  final Future<Map<String, dynamic>> Function()? evidenceLoader;

  const AssignedTaskScreen({
    super.key,
    this.taskLoader,
    this.evidenceLoader,
  });

  @override
  State<AssignedTaskScreen> createState() => _AssignedTaskScreenState();
}

class _AssignedTaskScreenState extends State<AssignedTaskScreen> {
  late Future<List<dynamic>> _data;

  @override
  void initState() {
    super.initState();
    _data = _loadData();
  }

  Future<List<dynamic>> _loadData() {
    final taskFuture = (widget.taskLoader ?? NodeService.getAssignedTask)();
    final evidenceFuture = (widget.evidenceLoader ?? NodeService.getNodeEvidence)();
    return Future.wait([taskFuture, evidenceFuture]);
  }

  void refresh() => setState(() => _data = _loadData());

  String _formatDate(dynamic dateValue) {
    if (dateValue == null) return 'Pending start';
    try {
      final date = DateTime.parse(dateValue.toString()).toLocal();
      return '${date.year}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')} ${date.hour.toString().padLeft(2, '0')}:${date.minute.toString().padLeft(2, '0')}';
    } catch (_) {
      return dateValue.toString();
    }
  }

  Widget _buildPropertyRow(String label, Object? value) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 120,
            child: Text(
              label,
              style: const TextStyle(
                color: AppColors.textMuted,
                fontSize: 12,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          Expanded(
            child: SelectableText(
              '${value ?? 'Not available'}',
              style: const TextStyle(
                color: AppColors.textPrimary,
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'NETSHARE  /  ACTIVITY',
              style: TextStyle(
                color: AppColors.cyan.withValues(alpha: 0.8),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            const Text(
              'Task Activity',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w800,
                color: AppColors.textPrimary,
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            onPressed: refresh,
            icon: const Icon(Icons.refresh_rounded, size: 20),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: AsyncPanel(
        future: _data,
        retry: refresh,
        builder: (results) {
          final taskData = results[0] as Map<String, dynamic>? ?? {};
          final evidenceData = results[1] as Map<String, dynamic>? ?? {};

          final assignment = taskData['assignedTask'] as Map?;
          final task = assignment?['taskId'] as Map?;

          final completedCount = evidenceData['completedTasks'] ??
              evidenceData['summary']?['completedTasks'] ??
              (evidenceData['results'] as List?)?.length ??
              0;
          final earnedCredits = evidenceData['earnedCredits'] ??
              evidenceData['summary']?['settledRewardSum'] ??
              0;

          return RefreshIndicator(
            color: AppColors.cyan,
            backgroundColor: AppColors.surface,
            onRefresh: () async => refresh(),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
              children: [
                // Section 1: Active Assignment
                if (task != null) ...[
                  Container(
                    padding: const EdgeInsets.all(18),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Align(
                                alignment: Alignment.centerLeft,
                                child: StatusBadge(
                                  text: 'TASK ACTIVE: ${assignment?['status']?.toString().toUpperCase() ?? 'RUNNING'}',
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                              decoration: BoxDecoration(
                                color: AppColors.surfaceElevated,
                                borderRadius: BorderRadius.circular(6),
                                border: Border.all(color: AppColors.border),
                              ),
                              child: Text(
                                task['serviceType']?.toString().replaceAll('_', ' ').toUpperCase() ?? 'FETCH',
                                style: const TextStyle(
                                  color: AppColors.textSecondary,
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w700,
                                  letterSpacing: 0.5,
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 14),
                        SelectableText(
                          task['targetUrl']?.toString() ?? 'Target URL not specified',
                          style: const TextStyle(
                            color: AppColors.textPrimary,
                            fontWeight: FontWeight.w700,
                            fontSize: 15,
                            letterSpacing: -0.2,
                          ),
                        ),
                        const SizedBox(height: 14),
                        const Divider(color: AppColors.border, height: 1),
                        const SizedBox(height: 12),
                        _buildPropertyRow('Session Status', assignment?['status']),
                        _buildPropertyRow('Target URL', task['targetUrl']),
                        _buildPropertyRow('Service Type', task['serviceType']),
                        _buildPropertyRow('Target Region', task['targetRegion']),
                        _buildPropertyRow('Execution Count', task['executionLimit']),
                        _buildPropertyRow('Task Status', task['status']),
                        _buildPropertyRow('Assigned At', _formatDate(assignment?['startTime'] ?? assignment?['createdAt'])),
                        const SizedBox(height: 14),
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: AppColors.surfaceElevated,
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: AppColors.border),
                          ),
                          child: const Row(
                            children: [
                              Icon(Icons.shield_outlined, color: AppColors.cyan, size: 16),
                              SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  'Tasks run automatically through an authorized WebRTC DataChannel and Android VPN. Results cannot be entered manually.',
                                  style: TextStyle(
                                    color: AppColors.textMuted,
                                    fontSize: 11,
                                    height: 1.35,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ] else ...[
                  // Empty State for Current Task
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 28),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: Column(
                      children: [
                        Container(
                          width: 44,
                          height: 44,
                          decoration: BoxDecoration(
                            color: AppColors.surfaceElevated,
                            shape: BoxShape.circle,
                            border: Border.all(color: AppColors.border),
                          ),
                          child: const Icon(
                            Icons.hourglass_empty_rounded,
                            color: AppColors.cyan,
                            size: 20,
                          ),
                        ),
                        const SizedBox(height: 14),
                        const Text(
                          'No assigned task found.',
                          style: TextStyle(
                            color: AppColors.textPrimary,
                            fontWeight: FontWeight.w800,
                            fontSize: 15,
                          ),
                        ),
                        const SizedBox(height: 6),
                        const Text(
                          'Your node is connected and in standby mode. When clients submit routing or verification jobs for your region, they will automatically appear and execute here.',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            color: AppColors.textMuted,
                            fontSize: 12,
                            height: 1.45,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                const SizedBox(height: 24),

                // Section 2: Evidence Explorer
                Text(
                  'PARTICIPATION & EVIDENCE SUMMARY',
                  style: TextStyle(
                    color: AppColors.textMuted.withValues(alpha: 0.8),
                    fontSize: 10.5,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 1.0,
                  ),
                ),
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.all(18),
                  decoration: BoxDecoration(
                    color: AppColors.surface,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '$completedCount',
                                  style: const TextStyle(
                                    color: AppColors.textPrimary,
                                    fontSize: 24,
                                    fontWeight: FontWeight.w900,
                                    letterSpacing: -0.5,
                                  ),
                                ),
                                const SizedBox(height: 3),
                                const Text(
                                  'Completed Tasks',
                                  style: TextStyle(
                                    color: AppColors.textMuted,
                                    fontSize: 11,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          Container(width: 1, height: 40, color: AppColors.border),
                          const SizedBox(width: 16),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '$earnedCredits credits',
                                  style: const TextStyle(
                                    color: AppColors.emerald,
                                    fontSize: 24,
                                    fontWeight: FontWeight.w900,
                                    letterSpacing: -0.5,
                                  ),
                                ),
                                const SizedBox(height: 3),
                                const Text(
                                  'Settled Task Rewards',
                                  style: TextStyle(
                                    color: AppColors.textMuted,
                                    fontSize: 11,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      CustomButton(
                        text: 'View Cryptographic Execution Proofs',
                        icon: Icons.verified_outlined,
                        outlined: true,
                        onPressed: () {
                          Navigator.push(
                            context,
                            MaterialPageRoute(
                              builder: (_) => const NodeEvidenceScreen(),
                            ),
                          );
                        },
                      ),
                    ],
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class ContentChangeMonitor {
  final String id;
  final String targetUrl;
  final String targetRegion;
  final int intervalMinutes;
  final int maxRuns;
  final int creditBudget;
  final int perRunCredits;
  final int availableCredits;
  final int inFlightCredits;
  final int spentCredits;
  final int refundedCredits;
  final int scheduledRuns;
  final int inFlightRuns;
  final int completedRuns;
  final int failedRuns;
  final String? changeStatus;
  final String? baselineContentHash;
  final DateTime? baselineObservedAt;
  final String? lastContentHash;
  final String? lastContentType;
  final int totalChanges;
  final String status;
  final DateTime? nextRunAt;
  final DateTime? lastRunAt;
  final DateTime? terminalAt;
  final DateTime? createdAt;

  const ContentChangeMonitor({
    required this.id,
    required this.targetUrl,
    required this.targetRegion,
    required this.intervalMinutes,
    required this.maxRuns,
    required this.creditBudget,
    required this.perRunCredits,
    required this.availableCredits,
    required this.inFlightCredits,
    required this.spentCredits,
    required this.refundedCredits,
    required this.scheduledRuns,
    required this.inFlightRuns,
    required this.completedRuns,
    required this.failedRuns,
    this.changeStatus,
    this.baselineContentHash,
    this.baselineObservedAt,
    this.lastContentHash,
    this.lastContentType,
    required this.totalChanges,
    required this.status,
    this.nextRunAt,
    this.lastRunAt,
    this.terminalAt,
    this.createdAt,
  });

  factory ContentChangeMonitor.fromJson(Map<String, dynamic> json) {
    return ContentChangeMonitor(
      id: json['_id']?.toString() ?? '',
      targetUrl: json['targetUrl']?.toString() ?? '',
      targetRegion: json['targetRegion']?.toString() ?? '',
      intervalMinutes: (json['intervalMinutes'] as num?)?.toInt() ?? 15,
      maxRuns: (json['maxRuns'] as num?)?.toInt() ?? 50,
      creditBudget: (json['creditBudget'] as num?)?.toInt() ?? 0,
      perRunCredits: (json['perRunCredits'] as num?)?.toInt() ?? 0,
      availableCredits: (json['availableCredits'] as num?)?.toInt() ?? 0,
      inFlightCredits: (json['inFlightCredits'] as num?)?.toInt() ?? 0,
      spentCredits: (json['spentCredits'] as num?)?.toInt() ?? 0,
      refundedCredits: (json['refundedCredits'] as num?)?.toInt() ?? 0,
      scheduledRuns: (json['scheduledRuns'] as num?)?.toInt() ?? 0,
      inFlightRuns: (json['inFlightRuns'] as num?)?.toInt() ?? 0,
      completedRuns: (json['completedRuns'] as num?)?.toInt() ?? 0,
      failedRuns: (json['failedRuns'] as num?)?.toInt() ?? 0,
      changeStatus: json['changeStatus']?.toString(),
      baselineContentHash: json['baselineContentHash']?.toString(),
      baselineObservedAt: json['baselineObservedAt'] != null
          ? DateTime.tryParse(json['baselineObservedAt'].toString())
          : null,
      lastContentHash: json['lastContentHash']?.toString(),
      lastContentType: json['lastContentType']?.toString(),
      totalChanges: (json['totalChanges'] as num?)?.toInt() ?? 0,
      status: json['status']?.toString() ?? 'active',
      nextRunAt: json['nextRunAt'] != null
          ? DateTime.tryParse(json['nextRunAt'].toString())
          : null,
      lastRunAt: json['lastRunAt'] != null
          ? DateTime.tryParse(json['lastRunAt'].toString())
          : null,
      terminalAt: json['terminalAt'] != null
          ? DateTime.tryParse(json['terminalAt'].toString())
          : null,
      createdAt: json['createdAt'] != null
          ? DateTime.tryParse(json['createdAt'].toString())
          : null,
    );
  }

  bool get isActive => status == 'active';
  bool get canCancel => isActive;
}

class ContentChangeTrend {
  final String date;
  final int checks;
  final int changes;
  final double? averageLatencyMs;

  const ContentChangeTrend({
    required this.date,
    required this.checks,
    required this.changes,
    this.averageLatencyMs,
  });

  factory ContentChangeTrend.fromJson(Map<String, dynamic> json) {
    return ContentChangeTrend(
      date: json['date']?.toString() ?? '',
      checks: (json['checks'] as num?)?.toInt() ?? 0,
      changes: (json['changes'] as num?)?.toInt() ?? 0,
      averageLatencyMs: (json['averageLatencyMs'] as num?)?.toDouble(),
    );
  }
}

class ContentChangeSummary {
  final int measuredChecks;
  final int failedExecutions;
  final int totalChanges;
  final double? averageLatencyMs;
  final num? p50LatencyMs;
  final num? p95LatencyMs;
  final List<ContentChangeTrend> trends;

  const ContentChangeSummary({
    required this.measuredChecks,
    required this.failedExecutions,
    required this.totalChanges,
    this.averageLatencyMs,
    this.p50LatencyMs,
    this.p95LatencyMs,
    required this.trends,
  });

  factory ContentChangeSummary.fromJson(Map<String, dynamic> json) {
    final rawTrends = json['trends'] as List? ?? [];
    return ContentChangeSummary(
      measuredChecks: (json['measuredChecks'] as num?)?.toInt() ?? 0,
      failedExecutions: (json['failedExecutions'] as num?)?.toInt() ?? 0,
      totalChanges: (json['totalChanges'] as num?)?.toInt() ?? 0,
      averageLatencyMs: (json['averageLatencyMs'] as num?)?.toDouble(),
      p50LatencyMs: json['p50LatencyMs'] as num?,
      p95LatencyMs: json['p95LatencyMs'] as num?,
      trends: rawTrends
          .map((item) =>
              ContentChangeTrend.fromJson(Map<String, dynamic>.from(item as Map)))
          .toList(),
    );
  }
}

class ContentChangeRun {
  final String? id;
  final int sequence;
  final String region;
  final int costCredits;
  final DateTime? scheduledAt;
  final DateTime? startedAt;
  final DateTime? completedAt;
  final String status;
  final String? contentHash;
  final String? contentType;
  final int? responseSizeBytes;
  final int? httpStatus;
  final num? responseLatencyMs;
  final String? comparedAgainstHash;
  final String? errorReason;
  final String? nodeRegion;

  const ContentChangeRun({
    this.id,
    required this.sequence,
    required this.region,
    required this.costCredits,
    this.scheduledAt,
    this.startedAt,
    this.completedAt,
    required this.status,
    this.contentHash,
    this.contentType,
    this.responseSizeBytes,
    this.httpStatus,
    this.responseLatencyMs,
    this.comparedAgainstHash,
    this.errorReason,
    this.nodeRegion,
  });

  factory ContentChangeRun.fromJson(Map<String, dynamic> json) {
    return ContentChangeRun(
      id: json['_id']?.toString(),
      sequence: (json['sequence'] as num?)?.toInt() ?? 0,
      region: json['region']?.toString() ?? '',
      costCredits: (json['costCredits'] as num?)?.toInt() ?? 0,
      scheduledAt: json['scheduledAt'] != null
          ? DateTime.tryParse(json['scheduledAt'].toString())
          : null,
      startedAt: json['startedAt'] != null
          ? DateTime.tryParse(json['startedAt'].toString())
          : null,
      completedAt: json['completedAt'] != null
          ? DateTime.tryParse(json['completedAt'].toString())
          : null,
      status: json['status']?.toString() ?? 'queued',
      contentHash: json['contentHash']?.toString(),
      contentType: json['contentType']?.toString(),
      responseSizeBytes: (json['responseSizeBytes'] as num?)?.toInt(),
      httpStatus: (json['httpStatus'] as num?)?.toInt(),
      responseLatencyMs: json['responseLatencyMs'] as num?,
      comparedAgainstHash: json['comparedAgainstHash']?.toString(),
      errorReason: json['errorReason']?.toString(),
      nodeRegion: json['nodeRegion']?.toString(),
    );
  }
}

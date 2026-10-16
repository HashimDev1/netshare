class UptimeMonitor {
  final String id;
  final String targetUrl;
  final String targetRegion;
  final int expectedStatusCode;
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
  final String status;
  final DateTime? nextRunAt;
  final DateTime? lastRunAt;
  final DateTime? terminalAt;
  final DateTime? createdAt;

  const UptimeMonitor({
    required this.id,
    required this.targetUrl,
    required this.targetRegion,
    required this.expectedStatusCode,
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
    required this.status,
    this.nextRunAt,
    this.lastRunAt,
    this.terminalAt,
    this.createdAt,
  });

  factory UptimeMonitor.fromJson(Map<String, dynamic> json) {
    return UptimeMonitor(
      id: json['_id']?.toString() ?? '',
      targetUrl: json['targetUrl']?.toString() ?? '',
      targetRegion: json['targetRegion']?.toString() ?? '',
      expectedStatusCode: (json['expectedStatusCode'] as num?)?.toInt() ?? 200,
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

class UptimeTrend {
  final String date;
  final int checks;
  final double? uptimePercent;
  final double? averageLatencyMs;

  const UptimeTrend({
    required this.date,
    required this.checks,
    this.uptimePercent,
    this.averageLatencyMs,
  });

  factory UptimeTrend.fromJson(Map<String, dynamic> json) {
    return UptimeTrend(
      date: json['date']?.toString() ?? '',
      checks: (json['checks'] as num?)?.toInt() ?? 0,
      uptimePercent: (json['uptimePercent'] as num?)?.toDouble(),
      averageLatencyMs: (json['averageLatencyMs'] as num?)?.toDouble(),
    );
  }
}

class UptimeSummary {
  final int measuredChecks;
  final int failedExecutions;
  final double? uptimePercent;
  final double? averageLatencyMs;
  final num? p50LatencyMs;
  final num? p95LatencyMs;
  final List<UptimeTrend> trends;

  const UptimeSummary({
    required this.measuredChecks,
    required this.failedExecutions,
    this.uptimePercent,
    this.averageLatencyMs,
    this.p50LatencyMs,
    this.p95LatencyMs,
    required this.trends,
  });

  factory UptimeSummary.fromJson(Map<String, dynamic> json) {
    final rawTrends = json['trends'] as List? ?? [];
    return UptimeSummary(
      measuredChecks: (json['measuredChecks'] as num?)?.toInt() ?? 0,
      failedExecutions: (json['failedExecutions'] as num?)?.toInt() ?? 0,
      uptimePercent: (json['uptimePercent'] as num?)?.toDouble(),
      averageLatencyMs: (json['averageLatencyMs'] as num?)?.toDouble(),
      p50LatencyMs: json['p50LatencyMs'] as num?,
      p95LatencyMs: json['p95LatencyMs'] as num?,
      trends: rawTrends
          .map((item) => UptimeTrend.fromJson(Map<String, dynamic>.from(item as Map)))
          .toList(),
    );
  }
}

class UptimeRun {
  final String? id;
  final int sequence;
  final String region;
  final int expectedStatusCode;
  final int? httpStatus;
  final num? responseLatencyMs;
  final bool availabilitySuccess;
  final String? errorReason;
  final String? nodeRegion;
  final int costCredits;
  final DateTime? scheduledAt;
  final DateTime? startedAt;
  final DateTime? completedAt;
  final String status;

  const UptimeRun({
    this.id,
    required this.sequence,
    required this.region,
    required this.expectedStatusCode,
    this.httpStatus,
    this.responseLatencyMs,
    required this.availabilitySuccess,
    this.errorReason,
    this.nodeRegion,
    required this.costCredits,
    this.scheduledAt,
    this.startedAt,
    this.completedAt,
    required this.status,
  });

  factory UptimeRun.fromJson(Map<String, dynamic> json) {
    return UptimeRun(
      id: json['_id']?.toString(),
      sequence: (json['sequence'] as num?)?.toInt() ?? 0,
      region: json['region']?.toString() ?? '',
      expectedStatusCode: (json['expectedStatusCode'] as num?)?.toInt() ?? 200,
      httpStatus: (json['httpStatus'] as num?)?.toInt(),
      responseLatencyMs: json['responseLatencyMs'] as num?,
      availabilitySuccess: json['availabilitySuccess'] == true,
      errorReason: json['errorReason']?.toString(),
      nodeRegion: json['nodeRegion']?.toString(),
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
    );
  }
}

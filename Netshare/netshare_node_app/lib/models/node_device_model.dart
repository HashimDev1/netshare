class NodeDeviceModel {
  final String id;
  final String deviceName;
  final String deviceId;
  final String region;
  final String? countryCode;
  final String? countryName;
  final bool egressVerified;
  final bool externalVpnDetected;
  final bool vpnRouted;
  final bool splitTunnelDetected;
  final String verificationStatus;
  final String egressConnectionClass;
  final String lastNetworkType;
  final int networkRevision;
  final String? egressIp;
  final DateTime? egressDetectedAt;
  final int bandwidthLimitMB;
  final int usedBandwidthMB;
  final int speedCapMbps;
  final int maxConcurrentTasks;
  final int currentActiveTasks;
  final String status;
  final int reliabilityScore;
  final int latencyMs;

  NodeDeviceModel({
    required this.id,
    required this.deviceName,
    required this.deviceId,
    required this.region,
    this.countryCode,
    this.countryName,
    this.egressVerified = false,
    this.externalVpnDetected = false,
    this.vpnRouted = false,
    this.splitTunnelDetected = false,
    this.verificationStatus = 'unverified',
    this.egressConnectionClass = 'unknown',
    this.lastNetworkType = 'unknown',
    this.networkRevision = 0,
    this.egressIp,
    this.egressDetectedAt,
    required this.bandwidthLimitMB,
    required this.usedBandwidthMB,
    required this.speedCapMbps,
    required this.maxConcurrentTasks,
    required this.currentActiveTasks,
    required this.status,
    required this.reliabilityScore,
    required this.latencyMs,
  });

  factory NodeDeviceModel.fromJson(Map<String, dynamic> json) {
    final detectedRaw = json['egressDetectedAt']?.toString();
    return NodeDeviceModel(
      id: json['_id'] ?? '',
      deviceName: json['deviceName'] ?? '',
      deviceId: json['deviceId'] ?? '',
      region: json['region'] ?? '',
      countryCode: json['egressCountryCode']?.toString() ?? json['countryCode']?.toString(),
      countryName: json['egressCountryName']?.toString() ?? json['countryName']?.toString(),
      egressVerified: json['egressVerified'] == true,
      externalVpnDetected: json['externalVpnDetected'] == true,
      vpnRouted: json['vpnRouted'] == true,
      splitTunnelDetected: json['splitTunnelDetected'] == true,
      verificationStatus: json['verificationStatus']?.toString() ??
          (json['egressVerified'] == true ? 'verified' : 'unverified'),
      egressConnectionClass: json['egressConnectionClass']?.toString() ?? 'unknown',
      lastNetworkType: json['lastNetworkType']?.toString() ?? json['networkType']?.toString() ?? 'unknown',
      networkRevision: (json['networkRevision'] as num?)?.toInt() ?? 0,
      egressIp: json['egressIp']?.toString() ?? json['observedIp']?.toString(),
      egressDetectedAt: detectedRaw != null ? DateTime.tryParse(detectedRaw) : null,
      bandwidthLimitMB: (json['bandwidthLimitMB'] ?? 0).round(),
      usedBandwidthMB: (json['usedBandwidthMB'] ?? 0).round(),
      speedCapMbps: (json['speedCapMbps'] ?? 0).round(),
      maxConcurrentTasks: (json['maxConcurrentTasks'] ?? 1).round(),
      currentActiveTasks: (json['currentActiveTasks'] ?? 0).round(),
      status: json['status'] ?? 'inactive',
      reliabilityScore: (json['reliabilityScore'] ?? 100).round(),
      latencyMs: (json['latencyMs'] ?? 0).round(),
    );
  }
}
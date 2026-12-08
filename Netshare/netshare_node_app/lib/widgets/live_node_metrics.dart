import 'dart:async';
import 'package:flutter/material.dart';
import '../core/theme/theme_controller.dart';
import '../services/vpn_service.dart';
import '../services/api_service.dart';

class LiveNodeMetrics extends StatefulWidget {
  final Future<Map<String, dynamic>> Function()? tunLoader;
  final Future<Map<String, dynamic>> Function()? sessionLoader;
  const LiveNodeMetrics({super.key, this.tunLoader, this.sessionLoader});
  @override
  State<LiveNodeMetrics> createState() => _LiveNodeMetricsState();
}

class _LiveNodeMetricsState extends State<LiveNodeMetrics> {
  Timer? _timer;
  Map<String, dynamic> _tun = {}, _session = {};
  String? _error;
  bool _busy = false;
  bool _showDetails = false;
  @override
  void initState() {
    super.initState();
    refresh();
    _timer = Timer.periodic(const Duration(seconds: 5), (_) => refresh());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> refresh() async {
    if (_busy) return;
    _busy = true;
    try {
      final result = await Future.wait([
        (widget.tunLoader ?? NetShareVpnBridge.getTunMetrics)(),
        (widget.sessionLoader ??
            () => ApiService.get('/node/session/current', auth: true))(),
      ]);
      if (mounted) {
        setState(() {
          _tun = result[0];
          _session = result[1];
          _error = null;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _tun = {};
          _session = {};
          _error = 'Live metrics unavailable — retrying.';
        });
      }
    } finally {
      _busy = false;
    }
  }

  String rate(String key) => _tun['state'] == 'connected' && _tun[key] is num
      ? '${(_tun[key] as num).toStringAsFixed(3)} Mbps'
      : 'Not measured';

  Widget _metric(
    NetSharePalette p,
    String label,
    String value,
    IconData icon,
    Color color,
  ) =>
      Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: p.surfaceElevated,
          borderRadius: BorderRadius.circular(13),
          border: Border.all(color: p.borderSubtle),
        ),
        child: Row(
          children: [
            Icon(icon, size: 16, color: color),
            const SizedBox(width: 9),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    label,
                    style: TextStyle(
                      color: p.textMuted,
                      fontSize: 10,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 3),
                  Text(
                    value,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: p.textPrimary,
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      );

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final tunnelConnected = _tun['state'] == 'connected';
    final tunnelState = _tun['state'];
    final tunnelColor = tunnelConnected
        ? p.emerald
        : tunnelState == null
        ? p.amber
        : p.textMuted;
    final tunnelLabel = tunnelState == null
        ? 'CHECKING ROUTE'
        : tunnelConnected
        ? 'ROUTING ON'
        : 'ROUTING OFF';
    final sessionId = '${_session['sessionId'] ?? 'None'}';
    final routingSession = '${_tun['routingSessionId'] ?? 'None'}';
    final region = '${(_session['node'] as Map?)?['region'] ?? 'Unavailable'}';

    return Container(
      decoration: BoxDecoration(
        color: p.surface,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: p.border),
      ),
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Live network stats',
                        style: TextStyle(
                          color: p.textPrimary,
                          fontSize: 15,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 9,
                        vertical: 5,
                      ),
                      decoration: BoxDecoration(
                        color: tunnelColor.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            tunnelConnected
                                ? Icons.lock_rounded
                                : Icons.lock_open_rounded,
                            size: 12,
                            color: tunnelColor,
                          ),
                          const SizedBox(width: 5),
                          Text(
                            tunnelLabel,
                            style: TextStyle(
                              color: tunnelColor,
                              fontSize: 9,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.4,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 5),
                Text(
                  'Secure routing tunnel status',
                  style: TextStyle(color: p.textMuted, fontSize: 11),
                ),
                if (_error != null) ...[
                  const SizedBox(height: 10),
                  Text(
                    _error!,
                    style: TextStyle(
                      color: p.amber,
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
                const SizedBox(height: 14),
                Row(
                  children: [
                    Expanded(
                      child: _metric(
                        p,
                        'Upload',
                        rate('uploadSpeedMbps'),
                        Icons.north_rounded,
                        p.cyan,
                      ),
                    ),
                    const SizedBox(width: 9),
                    Expanded(
                      child: _metric(
                        p,
                        'Download',
                        rate('downloadSpeedMbps'),
                        Icons.south_rounded,
                        p.emerald,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 9),
                Row(
                  children: [
                    Expanded(
                      child: _metric(
                        p,
                        'Latency',
                        _session['latency'] == null
                            ? 'Not measured'
                            : '${_session['latency']} ms',
                        Icons.speed_rounded,
                        p.emerald,
                      ),
                    ),
                    const SizedBox(width: 9),
                    Expanded(
                      child: _metric(
                        p,
                        'Packet loss',
                        _session['packetLoss'] == null
                            ? 'Not measured'
                            : '${_session['packetLoss']}%',
                        Icons.signal_cellular_alt_rounded,
                        p.amber,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          Divider(height: 1, color: p.borderSubtle),
          InkWell(
            onTap: () => setState(() => _showDetails = !_showDetails),
            borderRadius: const BorderRadius.vertical(
              bottom: Radius.circular(18),
            ),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      'Connection details',
                      style: TextStyle(
                        color: p.textSecondary,
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  Icon(
                    _showDetails
                        ? Icons.keyboard_arrow_up_rounded
                        : Icons.keyboard_arrow_down_rounded,
                    color: p.textMuted,
                  ),
                ],
              ),
            ),
          ),
          if (_showDetails)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _detailRow(p, 'Participation session', sessionId),
                  _detailRow(p, 'Routing session', routingSession),
                  _detailRow(p, 'Node region', region),
                  _detailRow(
                    p,
                    'Accounted bandwidth',
                    '${_session['bandwidthConsumedMB'] ?? 0} MB',
                  ),
                  _detailRow(
                    p,
                    'Connection stability',
                    _session['stabilityJitterMs'] == null
                        ? 'Not measured'
                        : '${_session['stabilityJitterMs']} ms probe jitter',
                  ),
                  if (_session['packetLossSource'] != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(
                        'Packet loss is estimated from four STUN probes. It is not the HTTP task failure rate.',
                        style: TextStyle(
                          color: p.textMuted,
                          fontSize: 10,
                          height: 1.4,
                        ),
                      ),
                    ),
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(
                      'Updated every 5 seconds. Throughput comes from routing counters, not the configured speed cap.',
                      style: TextStyle(
                        color: p.textMuted,
                        fontSize: 10,
                        height: 1.4,
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _detailRow(NetSharePalette p, String label, String value) => Padding(
    padding: const EdgeInsets.only(top: 9),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: 130,
          child: Text(
            label,
            style: TextStyle(color: p.textMuted, fontSize: 11),
          ),
        ),
        Expanded(
          child: SelectableText(
            value,
            style: TextStyle(
              color: p.textSecondary,
              fontSize: 11,
            ),
          ),
        ),
      ],
    ),
  );
}

import 'dart:convert';
import 'package:flutter/material.dart';

num? recordedNumber(dynamic value) =>
    value is num && value.isFinite && value >= 0 ? value : null;
String evidenceValue(dynamic value, [String unit = '']) {
  final number = recordedNumber(value);
  if (number == null) return 'Not recorded';
  final text = number == number.roundToDouble()
      ? number.toInt().toString()
      : number.toStringAsFixed(2);
  return unit.isEmpty ? text : '$text $unit';
}

List<Map<String, dynamic>> evidenceRows(dynamic value) => value is List
    ? value
          .whereType<Map>()
          .map((row) => Map<String, dynamic>.from(row))
          .toList()
    : [];

class EvidenceTheme extends StatelessWidget {
  final Widget child;
  const EvidenceTheme({super.key, required this.child});
  @override
  Widget build(BuildContext context) => Theme(
    data: ThemeData(
      brightness: Brightness.dark,
      scaffoldBackgroundColor: Colors.black,
      colorScheme: const ColorScheme.dark(
        primary: Color(0xFF36BCC8),
        surface: Color(0xFF0B0B0B),
      ),
      appBarTheme: const AppBarTheme(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
      ),
      cardTheme: CardThemeData(
        color: const Color(0xFF0B0B0B),
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: const BorderSide(color: Color(0xFF282828)),
        ),
      ),
      inputDecorationTheme: const InputDecorationTheme(
        border: OutlineInputBorder(),
      ),
    ),
    child: child,
  );
}

class EvidenceMetrics extends StatelessWidget {
  final Map<String, String> values;
  const EvidenceMetrics({super.key, required this.values});
  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final width = constraints.maxWidth < 320
          ? constraints.maxWidth
          : (constraints.maxWidth - 10) / 2;
      return Wrap(
        spacing: 10,
        runSpacing: 10,
        children: values.entries
            .map(
              (entry) => SizedBox(
                width: width,
                child: Card(
                  margin: EdgeInsets.zero,
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          entry.key,
                          style: const TextStyle(
                            fontSize: 12,
                            color: Colors.grey,
                          ),
                        ),
                        const SizedBox(height: 9),
                        Text(
                          entry.value,
                          style: const TextStyle(
                            fontSize: 21,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            )
            .toList(),
      );
    },
  );
}

class StoredLineChart extends StatelessWidget {
  final List<Map<String, dynamic>> rows;
  final String valueKey;
  final String label;
  const StoredLineChart({
    super.key,
    required this.rows,
    this.valueKey = 'latencyMs',
    this.label = 'Recorded latency',
  });
  @override
  Widget build(BuildContext context) {
    final values = rows
        .map((row) => recordedNumber(row[valueKey])?.toDouble())
        .toList();
    final samples = values.whereType<double>().toList();
    if (samples.isEmpty) {
      return const Padding(
        padding: EdgeInsets.all(18),
        child: Text('No recorded latency samples.'),
      );
    }
    return Semantics(
      label: '$label, ${samples.length} stored samples in milliseconds',
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '$label · ${samples.length} samples',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 15),
              SizedBox(
                height: 135,
                width: double.infinity,
                child: CustomPaint(painter: _EvidenceLinePainter(values)),
              ),
              const SizedBox(height: 8),
              Text(
                'Run order · ${samples.reduce((a, b) => a > b ? a : b).toStringAsFixed(0)} ms maximum · missing samples are gaps',
                style: const TextStyle(fontSize: 11, color: Colors.grey),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _EvidenceLinePainter extends CustomPainter {
  final List<double?> values;
  _EvidenceLinePainter(this.values);
  @override
  void paint(Canvas canvas, Size size) {
    final samples = values.whereType<double>();
    final max = samples.fold<double>(1, (a, b) => a > b ? a : b);
    final grid = Paint()
      ..color = const Color(0xFF292929)
      ..strokeWidth = 1;
    for (final ratio in [0.0, 0.5, 1.0]) {
      canvas.drawLine(
        Offset(0, size.height * ratio),
        Offset(size.width, size.height * ratio),
        grid,
      );
    }
    final line = Paint()
      ..color = const Color(0xFF36BCC8)
      ..strokeWidth = 2
      ..style = PaintingStyle.stroke;
    final point = Paint()..color = const Color(0xFF36BCC8);
    Offset? previous;
    for (var i = 0; i < values.length; i++) {
      if (values[i] == null) {
        previous = null;
        continue;
      }
      final position = Offset(
        values.length > 1
            ? i * size.width / (values.length - 1)
            : size.width / 2,
        size.height - 5 - values[i]! / max * (size.height - 10),
      );
      if (previous != null) canvas.drawLine(previous, position, line);
      canvas.drawCircle(position, 3, point);
      previous = position;
    }
  }

  @override
  bool shouldRepaint(covariant _EvidenceLinePainter oldDelegate) =>
      oldDelegate.values != values;
}

class ResultEvidenceView extends StatelessWidget {
  final Map<String, dynamic> task;
  final Map<String, dynamic>? evidence;
  const ResultEvidenceView({super.key, required this.task, this.evidence});
  @override
  Widget build(BuildContext context) {
    final data = evidence;
    if (data == null) {
      return const Text(
        'Evidence mapping is unavailable. Refresh after updating the backend.',
      );
    }
    final metrics = data['metrics'] is Map ? data['metrics'] as Map : const {};
    final origin = data['origin'] is Map ? data['origin'] as Map : const {};
    final tun = data['tun'] is Map ? data['tun'] as Map : const {};
    final executions = evidenceRows(data['executions']);
    final language = data['languages'] is List
        ? (data['languages'] as List).join(', ')
        : '';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 14),
          child: Text(
            '${origin['label'] ?? 'Persisted record'}\nRecorded: ${data['recordedAt'] ?? 'No result recorded'}',
            style: const TextStyle(fontSize: 12, color: Colors.grey),
          ),
        ),
        if (data['hasResult'] != true)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(18),
              child: Text(
                data['error']?.toString() ??
                    (['failed', 'cancelled'].contains(task['status'])
                        ? 'Task ended without recorded measurements.'
                        : 'Waiting for recorded node results.'),
              ),
            ),
          )
        else ...[
          if (data['quality'] == 'legacy_limited')
            const Text(
              'Legacy record: default summary values are not treated as measurements.',
            ),
          EvidenceMetrics(
            values: {
              'Average latency': evidenceValue(
                metrics['averageLatencyMs'],
                'ms',
              ),
              'Minimum latency': evidenceValue(metrics['minLatencyMs'], 'ms'),
              'Maximum latency': evidenceValue(metrics['maxLatencyMs'], 'ms'),
              'Transferred content': evidenceValue(
                metrics['transferredBytes'],
                'bytes',
              ),
              'TTFB': evidenceValue(metrics['averageTtfbMs'], 'ms'),
              'HTTP status': data['httpStatus'] == 0
                  ? 'No response'
                  : evidenceValue(data['httpStatus']),
            },
          ),
          if (data['error'] != null)
            Padding(
              padding: const EdgeInsets.all(14),
              child: Text('${data['error']}'),
            ),
          if (task['serviceType'] == 'performance_testing') ...[
            if (metrics['p95LatencyMs'] != null ||
                metrics['throughputBytesPerSec'] != null)
              EvidenceMetrics(
                values: {
                  'p50 latency': evidenceValue(metrics['p50LatencyMs'], 'ms'),
                  'p95 latency': evidenceValue(metrics['p95LatencyMs'], 'ms'),
                  'p99 latency': evidenceValue(metrics['p99LatencyMs'], 'ms'),
                  'Throughput': evidenceValue(
                    metrics['throughputBytesPerSec'],
                    'B/s',
                  ),
                },
              ),
            StoredLineChart(rows: executions),
          ],
          if (task['serviceType'] == 'accessibility_testing') ...[
            Padding(
              padding: const EdgeInsets.all(16),
              child: Text(
                (recordedNumber(data['httpStatus']) ?? 0) > 0
                    ? 'Reachable: the target returned an HTTP response. The HTTP status may still indicate an error.'
                    : 'No HTTP reachability evidence was recorded.',
              ),
            ),
            if (data['accessibilitySummary'] is Map) ...[
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Static HTML accessibility checks',
                        style: TextStyle(fontWeight: FontWeight.w600),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'lang=${data['accessibilitySummary']['hasHtmlLang']} · '
                        'title=${data['accessibilitySummary']['hasDocumentTitle']} · '
                        'main=${data['accessibilitySummary']['hasMainLandmark']} · '
                        'viewport=${data['accessibilitySummary']['hasViewportMeta']} · '
                        'missingAlt=${data['accessibilitySummary']['imagesMissingAlt'] ?? 'n/a'}',
                        style: const TextStyle(fontSize: 12),
                      ),
                      const SizedBox(height: 4),
                      const Text(
                        'Static HTML scan only — does not run JavaScript or check color contrast.',
                        style: TextStyle(fontSize: 11, color: Colors.grey),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ],
          if (task['serviceType'] == 'SSL_CERTIFICATE_CHECK' &&
              data['sslCheck'] is Map) ...[
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      data['sslCheck']['trusted'] == true
                          ? 'TLS Certificate: Trusted (${data['sslCheck']['tlsProtocol'] ?? 'TLS'})'
                          : 'TLS Certificate: Untrusted / Alert',
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 8),
                    SelectableText(
                      const JsonEncoder.withIndent('  ').convert(data['sslCheck']),
                    ),
                  ],
                ),
              ),
            ),
          ],
          if (task['serviceType'] == 'localization_testing') ...[
            Card(
              child: ExpansionTile(
                title: Text(
                  'Observed language: ${language.isEmpty ? 'Not recorded' : language}',
                ),
                subtitle: Text(
                  data['localizationSummary'] is Map
                      ? 'Dir: ${data['localizationSummary']['textDirection'] ?? 'unspecified'} · '
                        'Hreflang links: ${data['localizationSummary']['hreflangCount'] ?? 0} · '
                        'Meta: ${(data['localizationSummary']['metaLanguages'] is List && (data['localizationSummary']['metaLanguages'] as List).isNotEmpty) ? (data['localizationSummary']['metaLanguages'] as List).join(', ') : 'none'}'
                      : 'HTTP headers and HTML lang observations',
                ),
                children: [
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: SelectableText(
                      const JsonEncoder.withIndent('  ').convert(
                        executions
                            .map((row) => row['serviceEvidence'])
                            .toList(),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
          const Padding(
            padding: EdgeInsets.only(top: 18, bottom: 8),
            child: Text(
              'Execution history',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
            ),
          ),
          if (executions.isEmpty)
            const Text('No individual execution rows were stored.'),
          for (final row in executions)
            Card(
              child: ExpansionTile(
                title: Text(
                  'Run ${row['execution']} · ${row['success'] == true
                      ? 'Succeeded'
                      : row['success'] == false
                      ? 'Failed'
                      : 'Unknown'}',
                ),
                subtitle: Text(
                  '${evidenceValue(row['latencyMs'], 'ms')} · ${row['completedAt'] ?? 'Time not recorded'}',
                ),
                children: [
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: SelectableText(
                      const JsonEncoder.withIndent('  ').convert(row),
                    ),
                  ),
                ],
              ),
            ),
          const SizedBox(height: 12),
          if ((recordedNumber(tun['samples']) ?? 0) > 0)
            EvidenceMetrics(
              values: {
                'TUN bytes in': evidenceValue(tun['bytesInDelta']),
                'TUN bytes out': evidenceValue(tun['bytesOutDelta']),
                'TUN packets in': evidenceValue(tun['packetsInDelta']),
                'TUN packets out': evidenceValue(tun['packetsOutDelta']),
              },
            )
          else
            const Padding(
              padding: EdgeInsets.all(16),
              child: Text(
                'TUN counters were not persisted for this record. No counts are reconstructed from historical logs.',
              ),
            ),
        ],
      ],
    );
  }
}

class MonitorEvidenceView extends StatelessWidget {
  final Map<String, dynamic> data;
  final bool uptime;
  const MonitorEvidenceView({
    super.key,
    required this.data,
    required this.uptime,
  });
  @override
  Widget build(BuildContext context) {
    final monitor = data['monitor'] is Map ? data['monitor'] as Map : const {};
    final rows = evidenceRows(data['runs'])
      ..sort((a, b) => (a['sequence'] as num).compareTo(b['sequence'] as num));
    final recorded = rows.where(
      (row) => [
        'completed',
        'failed',
        'first_observation',
        'changed',
        'no_change',
      ].contains(row['status']),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (!uptime)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Baseline SHA-256'),
                  SelectableText(
                    monitor['baselineContentHash']?.toString() ??
                        'Not recorded',
                  ),
                  const SizedBox(height: 10),
                  const Text('Latest observation SHA-256'),
                  SelectableText(
                    monitor['lastContentHash']?.toString() ?? 'Not recorded',
                  ),
                ],
              ),
            ),
          ),
        if (uptime)
          StoredLineChart(
            rows: rows,
            valueKey: 'responseLatencyMs',
            label: 'Probe latency',
          ),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  uptime
                      ? 'Stored availability history'
                      : 'Stored content timeline',
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 8),
                if (!uptime)
                  const Text(
                    'Hash comparisons only. Textual diffs are not available.',
                  ),
                if (recorded.isEmpty)
                  const Text('No completed or failed checks recorded.'),
                for (final row in recorded.toList().reversed.take(20))
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 10),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '#${row['sequence']} · ${uptime && row['status'] == 'completed'
                              ? row['availabilitySuccess'] == true
                                    ? 'Available'
                                    : 'Unavailable'
                              : row['status']}',
                          style: const TextStyle(fontWeight: FontWeight.w500),
                        ),
                        Text(
                          '${row['completedAt'] ?? 'Time not recorded'}',
                          style: const TextStyle(
                            fontSize: 11,
                            color: Colors.grey,
                          ),
                        ),
                        if (row['contentHash'] != null)
                          SelectableText(
                            '${row['contentHash']}',
                            style: const TextStyle(fontSize: 10),
                          ),
                        if (row['errorReason'] != null)
                          Text('${row['errorReason']}'),
                      ],
                    ),
                  ),
                if (recorded.length > 20)
                  const Text(
                    'Latest 20 timeline entries. Complete returned history is listed below.',
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../models/node_device_model.dart';
import '../services/node_service.dart';
import '../services/page_load_settings.dart';
import '../widgets/custom_button.dart';
import '../widgets/custom_text_field.dart';

class NodeSettingsScreen extends StatefulWidget {
  final NodeDeviceModel node;

  const NodeSettingsScreen({
    super.key,
    required this.node,
  });

  @override
  State<NodeSettingsScreen> createState() => _NodeSettingsScreenState();
}

class _NodeSettingsScreenState extends State<NodeSettingsScreen> {
  late TextEditingController regionController;
  late TextEditingController bandwidthController;
  late TextEditingController speedController;
  late TextEditingController maxTasksController;

  bool isLoading = false;
  // Real-device page-load tests: off by default, Wi-Fi only by default.
  bool pageLoadAllowed = false;
  bool pageLoadWifiOnly = true;

  @override
  void initState() {
    super.initState();
    regionController = TextEditingController(text: widget.node.region);
    bandwidthController =
        TextEditingController(text: widget.node.bandwidthLimitMB.toString());
    speedController =
        TextEditingController(text: widget.node.speedCapMbps.toString());
    maxTasksController =
        TextEditingController(text: widget.node.maxConcurrentTasks.toString());
    _loadPageLoadSettings();
  }

  Future<void> _loadPageLoadSettings() async {
    final allowed = await PageLoadSettings.isAllowed();
    final wifiOnly = await PageLoadSettings.isWifiOnly();
    if (!mounted) return;
    setState(() {
      pageLoadAllowed = allowed;
      pageLoadWifiOnly = wifiOnly;
    });
  }

  @override
  void dispose() {
    regionController.dispose();
    bandwidthController.dispose();
    speedController.dispose();
    maxTasksController.dispose();
    super.dispose();
  }

  Future<void> updateSettings() async {
    setState(() => isLoading = true);

    try {
      final bandwidth = int.tryParse(bandwidthController.text.trim()) ?? 0;
      final speed = int.tryParse(speedController.text.trim()) ?? 0;
      final maxTasks = int.tryParse(maxTasksController.text.trim()) ?? 0;

      if (bandwidth <= 0 || speed <= 0 || maxTasks <= 0) {
        setState(() => isLoading = false);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Numeric values must be greater than 0')),
        );
        return;
      }

      await NodeService.updateSettings(
        region: regionController.text.trim(),
        bandwidthLimitMB: bandwidth,
        speedCapMbps: speed,
        maxConcurrentTasks: maxTasks,
      );

      if (!mounted) return;

      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Node settings updated')),
      );

      Navigator.pop(context);
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString().replaceAll('Exception:', '').trim())),
      );
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return Scaffold(
      backgroundColor: p.canvas,
      appBar: AppBar(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'NETSHARE  /  CONFIG',
              style: TextStyle(
                color: p.cyan.withValues(alpha: 0.85),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              'Node Settings',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w800,
                color: p.textPrimary,
              ),
            ),
          ],
        ),
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'CONTRIBUTION THRESHOLDS',
              style: TextStyle(
                color: p.textMuted,
                fontSize: 10.5,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.0,
              ),
            ),
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: p.surface,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: p.border),
              ),
              child: Column(
                children: [
                  CustomTextField(
                    controller: regionController,
                    label: 'Routing Region',
                    hint: 'e.g. Pakistan, India, United States',
                    icon: Icons.location_on_outlined,
                  ),
                  const SizedBox(height: 16),
                  CustomTextField(
                    controller: bandwidthController,
                    label: 'Monthly Bandwidth Allocation (MB)',
                    hint: '2000',
                    icon: Icons.data_usage_rounded,
                    keyboardType: TextInputType.number,
                  ),
                  const SizedBox(height: 16),
                  CustomTextField(
                    controller: speedController,
                    label: 'Throughput Speed Cap (Mbps)',
                    hint: '20',
                    icon: Icons.speed_rounded,
                    keyboardType: TextInputType.number,
                  ),
                  const SizedBox(height: 16),
                  CustomTextField(
                    controller: maxTasksController,
                    label: 'Concurrent Execution Limit',
                    hint: '1',
                    icon: Icons.task_alt_rounded,
                    keyboardType: TextInputType.number,
                  ),
                  const SizedBox(height: 22),
                  CustomButton(
                    text: 'Save Device Settings',
                    icon: Icons.save_rounded,
                    isLoading: isLoading,
                    onPressed: updateSettings,
                  ),
                ],
              ),
            ),
            const SizedBox(height: 22),
            Text(
              'PAGE-LOAD TESTS',
              style: TextStyle(
                color: p.textMuted,
                fontSize: 10.5,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.0,
              ),
            ),
            const SizedBox(height: 10),
            Container(
              decoration: BoxDecoration(
                color: p.surface,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: p.border),
              ),
              child: Column(
                children: [
                  SwitchListTile(
                    value: pageLoadAllowed,
                    activeThumbColor: p.cyan,
                    title: Text('Allow full page-load tests (uses more data)',
                        style: TextStyle(color: p.textPrimary, fontSize: 14, fontWeight: FontWeight.w600)),
                    subtitle: Text(
                        'Loads the whole page, including scripts and images, in a sandboxed browser to measure real load speed.',
                        style: TextStyle(color: p.textMuted, fontSize: 12)),
                    onChanged: (value) async {
                      await PageLoadSettings.setAllowed(value);
                      if (mounted) setState(() => pageLoadAllowed = value);
                    },
                  ),
                  Divider(height: 1, color: p.border),
                  SwitchListTile(
                    value: pageLoadWifiOnly,
                    activeThumbColor: p.cyan,
                    title: Text('Wi-Fi only',
                        style: TextStyle(color: p.textPrimary, fontSize: 14, fontWeight: FontWeight.w600)),
                    subtitle: Text('Never run page-load tests on mobile data.',
                        style: TextStyle(color: p.textMuted, fontSize: 12)),
                    onChanged: pageLoadAllowed
                        ? (value) async {
                            await PageLoadSettings.setWifiOnly(value);
                            if (mounted) setState(() => pageLoadWifiOnly = value);
                          }
                        : null,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

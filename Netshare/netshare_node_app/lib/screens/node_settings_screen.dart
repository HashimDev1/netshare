import 'package:flutter/material.dart';

import '../core/theme/app_theme.dart';
import '../models/node_device_model.dart';
import '../services/node_service.dart';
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
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'NETSHARE  /  CONFIG',
              style: TextStyle(
                color: AppColors.cyan.withValues(alpha: 0.8),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            const Text(
              'Node Settings',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w800,
                color: AppColors.textPrimary,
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
            const Text(
              'CONTRIBUTION THRESHOLDS',
              style: TextStyle(
                color: AppColors.textMuted,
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
          ],
        ),
      ),
    );
  }
}

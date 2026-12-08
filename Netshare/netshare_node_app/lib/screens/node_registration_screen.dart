import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../services/node_service.dart';
import '../widgets/custom_button.dart';
import '../widgets/custom_text_field.dart';

class NodeRegistrationScreen extends StatefulWidget {
  const NodeRegistrationScreen({super.key});

  @override
  State<NodeRegistrationScreen> createState() => _NodeRegistrationScreenState();
}

class _NodeRegistrationScreenState extends State<NodeRegistrationScreen> {
  final deviceNameController = TextEditingController();
  final deviceIdController = TextEditingController();
  final regionController = TextEditingController(text: 'Pakistan');
  final bandwidthController = TextEditingController(text: '2000');
  final speedController = TextEditingController(text: '20');
  final maxTasksController = TextEditingController(text: '1');

  bool isLoading = false;

  @override
  void dispose() {
    deviceNameController.dispose();
    deviceIdController.dispose();
    regionController.dispose();
    bandwidthController.dispose();
    speedController.dispose();
    maxTasksController.dispose();
    super.dispose();
  }

  Future<void> registerNode() async {
    if (deviceNameController.text.isEmpty ||
        regionController.text.isEmpty ||
        bandwidthController.text.isEmpty ||
        speedController.text.isEmpty) {
      showMessage('Please fill all required fields');
      return;
    }

    setState(() => isLoading = true);

    try {
      final bandwidth = int.tryParse(bandwidthController.text.trim()) ?? 0;
      final speed = int.tryParse(speedController.text.trim()) ?? 0;
      final maxTasks = int.tryParse(maxTasksController.text.trim()) ?? 0;

      if (bandwidth <= 0 || speed <= 0 || maxTasks <= 0) {
        setState(() => isLoading = false);
        showMessage('Numeric values must be greater than 0');
        return;
      }

      await NodeService.registerNode(
        deviceName: deviceNameController.text.trim(),
        deviceId: deviceIdController.text.trim(),
        region: 'auto-detected',
        bandwidthLimitMB: bandwidth,
        speedCapMbps: speed,
        maxConcurrentTasks: maxTasks,
      );

      if (!mounted) return;

      showMessage('Node registered successfully');
      Navigator.pop(context);
    } catch (e) {
      showMessage(e.toString().replaceAll('Exception:', '').trim());
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  void showMessage(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(message)),
    );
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
              'NETSHARE  /  ONBOARDING',
              style: TextStyle(
                color: p.cyan.withValues(alpha: 0.85),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              'Register Node Device',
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
              'HARDWARE & NETWORK PROFILES',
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
                    controller: deviceNameController,
                    label: 'Device Model Name',
                    hint: 'e.g. Pixel 8, Galaxy S23, OnePlus',
                    icon: Icons.phone_android_rounded,
                  ),
                  const SizedBox(height: 16),
                  CustomTextField(
                    controller: deviceIdController,
                    label: 'Hardware Device ID',
                    hint: 'e.g. NODE-ANDROID-001',
                    icon: Icons.qr_code_rounded,
                  ),
                  const SizedBox(height: 16),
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
                    label: 'Speed Cap (Mbps)',
                    hint: '20',
                    icon: Icons.speed_rounded,
                    keyboardType: TextInputType.number,
                  ),
                  const SizedBox(height: 16),
                  CustomTextField(
                    controller: maxTasksController,
                    label: 'Max Concurrent Tasks',
                    hint: '1',
                    icon: Icons.task_alt_rounded,
                    keyboardType: TextInputType.number,
                  ),
                  const SizedBox(height: 22),
                  CustomButton(
                    text: 'Register Node Device',
                    icon: Icons.add_circle_outline_rounded,
                    isLoading: isLoading,
                    onPressed: registerNode,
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

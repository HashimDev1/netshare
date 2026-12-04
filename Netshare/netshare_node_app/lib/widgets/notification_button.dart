import 'dart:async';
import 'package:flutter/material.dart';
import '../services/api_service.dart';
import '../screens/notifications_screen.dart';

class NotificationButton extends StatefulWidget {
  const NotificationButton({super.key});
  @override
  State<NotificationButton> createState() => _NotificationButtonState();
}

class _NotificationButtonState extends State<NotificationButton> {
  Timer? _timer;
  int _count = 0;
  String? _error;
  bool _loading = false;
  @override
  void initState() {
    super.initState();
    refresh();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) => refresh());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> refresh() async {
    if (_loading) return;
    _loading = true;
    try {
      final data = await ApiService.get('/notifications?offset=0', auth: true);
      if (mounted) {
        setState(() {
          _count = (data['unreadCount'] as num? ?? 0).toInt();
          _error = null;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _error = 'Notification count unavailable');
    } finally {
      _loading = false;
    }
  }

  @override
  Widget build(BuildContext context) => IconButton(
    tooltip: _error ?? 'Notifications ($_count unread)',
    icon: Badge(
      label: Text(_error == null ? '$_count' : '!'),
      isLabelVisible: _count > 0 || _error != null,
      child: const Icon(Icons.notifications_outlined),
    ),
    onPressed: () async {
      await Navigator.push(
        context,
        MaterialPageRoute(builder: (_) => const NotificationsScreen()),
      );
      if (mounted) refresh();
    },
  );
}

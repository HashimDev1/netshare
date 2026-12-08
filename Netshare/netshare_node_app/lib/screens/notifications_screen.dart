import 'package:flutter/material.dart';

import '../core/theme/theme_controller.dart';
import '../services/api_service.dart';
import '../widgets/client_widgets.dart';

class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  late Future<Map<String, dynamic>> _data;
  int _offset = 0;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _data = _fetchNotifications();
  }

  Future<Map<String, dynamic>> _fetchNotifications() {
    return ApiService.get('/notifications?offset=$_offset', auth: true);
  }

  void refresh() => setState(() {
    _data = _fetchNotifications();
  });

  Future<void> read([String? id]) async {
    setState(() => _busy = true);
    try {
      if (id == null) {
        await ApiService.put('/notifications/read-all', {}, auth: true);
      } else {
        await ApiService.put('/notifications/$id/read', {}, auth: true);
      }
      if (mounted) refresh();
    } catch (error) {
      if (mounted) mobileMessage(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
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
              'NETSHARE  /  UPDATES',
              style: TextStyle(
                color: p.cyan.withValues(alpha: 0.85),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              'Notifications',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w800,
                color: p.textPrimary,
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
        builder: (data) {
          final items = records(data['notifications']);
          final unreadCount = data['unreadCount'] ?? 0;
          final total = (data['total'] as num? ?? 0).toInt();

          return RefreshIndicator(
            color: p.cyan,
            backgroundColor: p.surface,
            onRefresh: () async => refresh(),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(
                        color: unreadCount > 0
                            ? p.cyan.withValues(alpha: 0.12)
                            : p.surfaceElevated,
                        borderRadius: BorderRadius.circular(6),
                        border: Border.all(
                          color: unreadCount > 0
                              ? p.cyan.withValues(alpha: 0.3)
                              : p.border,
                        ),
                      ),
                      child: Text(
                        '$unreadCount Unread',
                        style: TextStyle(
                          color: unreadCount > 0 ? p.cyan : p.textMuted,
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    if (unreadCount > 0)
                      TextButton(
                        onPressed: _busy ? null : () => read(),
                        child: Text(
                          'Mark All Read',
                          style: TextStyle(
                            color: p.cyan,
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 12),

                if (items.isEmpty)
                  Container(
                    padding: const EdgeInsets.all(28),
                    decoration: BoxDecoration(
                      color: p.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: p.border),
                    ),
                    child: Center(
                      child: Text(
                        'No notifications at this time.',
                        style: TextStyle(
                          color: p.textMuted,
                          fontSize: 13,
                        ),
                      ),
                    ),
                  )
                else
                  ...items.map((item) {
                    final isUnread = item['status'] == 'unread';
                    return Container(
                      margin: const EdgeInsets.only(bottom: 8),
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: p.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: isUnread
                              ? p.cyan.withValues(alpha: 0.35)
                              : p.border,
                        ),
                      ),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            width: 8,
                            height: 8,
                            margin: const EdgeInsets.only(top: 5),
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: isUnread ? p.cyan : Colors.transparent,
                              border: isUnread ? null : Border.all(color: p.textMuted),
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '${item['message']}',
                                  style: TextStyle(
                                    color: p.textPrimary,
                                    fontSize: 13,
                                    fontWeight: isUnread ? FontWeight.w700 : FontWeight.w500,
                                    height: 1.35,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  '${item['createdAt']}',
                                  style: TextStyle(
                                    color: p.textMuted,
                                    fontSize: 10.5,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          if (isUnread) ...[
                            const SizedBox(width: 8),
                            GestureDetector(
                              onTap: _busy ? null : () => read(item['_id']),
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                decoration: BoxDecoration(
                                  color: p.surfaceElevated,
                                  borderRadius: BorderRadius.circular(6),
                                  border: Border.all(color: p.border),
                                ),
                                child: Text(
                                  'Mark read',
                                  style: TextStyle(
                                    color: p.cyan,
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ],
                      ),
                    );
                  }),

                if (total > 50) ...[
                  const SizedBox(height: 16),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      OutlinedButton(
                        onPressed: _offset == 0 || _busy
                            ? null
                            : () {
                                _offset -= 50;
                                refresh();
                              },
                        style: OutlinedButton.styleFrom(
                          side: BorderSide(color: p.border),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                        ),
                        child: Text('Previous', style: TextStyle(color: p.textPrimary)),
                      ),
                      const SizedBox(width: 16),
                      OutlinedButton(
                        onPressed: _offset + 50 >= total || _busy
                            ? null
                            : () {
                                _offset += 50;
                                refresh();
                              },
                        style: OutlinedButton.styleFrom(
                          side: BorderSide(color: p.border),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                        ),
                        child: Text('Next', style: TextStyle(color: p.textPrimary)),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          );
        },
      ),
    );
  }
}

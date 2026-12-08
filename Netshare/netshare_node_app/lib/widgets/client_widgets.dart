import 'package:flutter/material.dart';
import '../core/theme/theme_controller.dart';
import '../core/utils/connection_helpers.dart';

class AsyncPanel<T> extends StatelessWidget {
  final Future<T> future;
  final VoidCallback retry;
  final Widget Function(T) builder;
  const AsyncPanel({
    super.key,
    required this.future,
    required this.retry,
    required this.builder,
  });
  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return FutureBuilder<T>(
      future: future,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(32),
              child: CircularProgressIndicator(color: p.cyan),
            ),
          );
        }
        if (snapshot.hasError) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Container(
                padding: const EdgeInsets.all(20),
                decoration: BoxDecoration(
                  color: p.surface,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: p.rose.withValues(alpha: 0.3)),
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.error_outline_rounded, color: p.rose, size: 36),
                    const SizedBox(height: 12),
                    Text(
                      userFriendlyError(snapshot.error),
                      textAlign: TextAlign.center,
                      style: TextStyle(color: p.textPrimary, fontSize: 13),
                    ),
                    const SizedBox(height: 16),
                    ElevatedButton(
                      onPressed: retry,
                      child: const Text(
                        'Retry',
                        style: TextStyle(fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        }
        return builder(snapshot.data as T);
      },
    );
  }
}

List<Map<String, dynamic>> records(dynamic value) => (value as List? ?? [])
    .map((item) => Map<String, dynamic>.from(item as Map))
    .toList();

void mobileMessage(BuildContext context, Object message) =>
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(message is Exception ? userFriendlyError(message) : message.toString())),
    );

Widget infoTile(String title, Object? value) => Builder(
  builder: (context) {
    final p = NetSharePalette.of(context);
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      decoration: BoxDecoration(
        color: p.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: TextStyle(
              color: p.textSecondary,
              fontSize: 12,
              fontWeight: FontWeight.w600,
              letterSpacing: 0.1,
            ),
          ),
          const SizedBox(height: 5),
          SelectableText(
            '${value ?? 'Not available'}',
            style: TextStyle(
              color: p.textPrimary,
              fontSize: 14.5,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  },
);

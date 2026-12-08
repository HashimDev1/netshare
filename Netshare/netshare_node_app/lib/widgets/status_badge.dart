import 'package:flutter/material.dart';
import '../core/theme/theme_controller.dart';

class StatusBadge extends StatelessWidget {
  final String text;
  final Color? color;
  final bool showDot;

  const StatusBadge({
    super.key,
    required this.text,
    this.color,
    this.showDot = true,
  });

  _StatusColors _resolveColors(NetSharePalette p) {
    final value = text.toLowerCase().trim();

    if (value == 'active' ||
        value == 'running' ||
        value == 'completed' ||
        value == 'settled' ||
        value == 'verified' ||
        value == 'live') {
      return _StatusColors(
        bg: p.emerald.withValues(alpha: 0.14),
        text: p.emerald,
        border: p.emerald.withValues(alpha: 0.3),
        dot: p.emerald,
      );
    }

    if (value == 'busy' ||
        value == 'pending' ||
        value == 'assigned' ||
        value == 'approved' ||
        value == 'draining') {
      return _StatusColors(
        bg: p.amber.withValues(alpha: 0.14),
        text: p.amber,
        border: p.amber.withValues(alpha: 0.3),
        dot: p.amber,
      );
    }

    if (value == 'paused') {
      return _StatusColors(
        bg: p.textSecondary.withValues(alpha: 0.12),
        text: p.textSecondary,
        border: p.textSecondary.withValues(alpha: 0.25),
        dot: p.textSecondary,
      );
    }

    if (value == 'failed' ||
        value == 'cancelled' ||
        value == 'rejected' ||
        value == 'error') {
      return _StatusColors(
        bg: p.rose.withValues(alpha: 0.14),
        text: p.rose,
        border: p.rose.withValues(alpha: 0.3),
        dot: p.rose,
      );
    }

    // Inactive / Standby / Stopped default
    return _StatusColors(
      bg: p.textMuted.withValues(alpha: 0.14),
      text: p.textSecondary,
      border: p.textMuted.withValues(alpha: 0.28),
      dot: p.textMuted,
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final styles = _resolveColors(p);
    final badgeColor = color ?? styles.text;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        color: styles.bg,
        borderRadius: BorderRadius.circular(9999),
        border: Border.all(color: styles.border, width: 1),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (showDot) ...[
            Container(
              width: 6,
              height: 6,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: styles.dot,
              ),
            ),
            const SizedBox(width: 6),
          ],
          Flexible(
            child: Text(
              text,
              overflow: TextOverflow.ellipsis,
              maxLines: 1,
              style: TextStyle(
                color: badgeColor,
                fontSize: 10.5,
                fontWeight: FontWeight.w600,
                letterSpacing: 0.5,
                height: 1.1,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _StatusColors {
  final Color bg;
  final Color text;
  final Color border;
  final Color dot;

  const _StatusColors({
    required this.bg,
    required this.text,
    required this.border,
    required this.dot,
  });
}

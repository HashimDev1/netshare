import 'package:flutter/material.dart';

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

  _StatusColors _resolveColors() {
    final value = text.toLowerCase().trim();

    if (value == 'active' ||
        value == 'running' ||
        value == 'completed' ||
        value == 'settled' ||
        value == 'verified' ||
        value == 'live') {
      return const _StatusColors(
        bg: Color(0x2610B981), // rgba(16, 185, 129, 0.15)
        text: Color(0xFF34D399),
        border: Color(0x4D10B981), // rgba(16, 185, 129, 0.3)
        dot: Color(0xFF10B981),
      );
    }

    if (value == 'busy' ||
        value == 'pending' ||
        value == 'assigned' ||
        value == 'approved' ||
        value == 'draining') {
      return const _StatusColors(
        bg: Color(0x26F59E0B), // rgba(245, 158, 11, 0.15)
        text: Color(0xFFFBBF24),
        border: Color(0x4DF59E0B),
        dot: Color(0xFFF59E0B),
      );
    }

    if (value == 'paused') {
      return const _StatusColors(
        bg: Color(0x268B5CF6),
        text: Color(0xFFA78BFA),
        border: Color(0x4D8B5CF6),
        dot: Color(0xFF8B5CF6),
      );
    }

    if (value == 'failed' ||
        value == 'cancelled' ||
        value == 'rejected' ||
        value == 'error') {
      return const _StatusColors(
        bg: Color(0x26EF4444), // rgba(239, 68, 68, 0.15)
        text: Color(0xFFF87171),
        border: Color(0x4DEF4444),
        dot: Color(0xFFEF4444),
      );
    }

    // Inactive / Standby / Stopped default
    return const _StatusColors(
      bg: Color(0x2694A3B8), // rgba(148, 163, 184, 0.15)
      text: Color(0xFFA2A6AB),
      border: Color(0x4D94A3B8),
      dot: Color(0xFFA2A6AB),
    );
  }

  @override
  Widget build(BuildContext context) {
    final styles = _resolveColors();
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

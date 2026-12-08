import 'package:flutter/material.dart';
import '../core/theme/theme_controller.dart';

/// Minimal flat surface container matching NetShare Obsidian UI.
class NetShareSurfaceBox extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  final double radius;
  final Color? borderColor;
  final Color? backgroundColor;

  const NetShareSurfaceBox({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
    this.radius = 12,
    this.borderColor,
    this.backgroundColor,
  });

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return Container(
      width: double.infinity,
      padding: padding,
      decoration: BoxDecoration(
        color: backgroundColor ?? p.surface,
        borderRadius: BorderRadius.circular(radius),
        border: Border.all(color: borderColor ?? p.border, width: 1),
      ),
      child: child,
    );
  }
}

/// Clean section divider label matching Profile/Settings and Activity mockups.
class NetShareSectionLabel extends StatelessWidget {
  final String text;

  const NetShareSectionLabel(this.text, {super.key});

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Text(
        text.toUpperCase(),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(
          color: p.textMuted,
          fontSize: 11,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.7,
        ),
      ),
    );
  }
}

/// Clean grouped row with title, optional trailing value/chevron, and bottom hairline divider.
class NetShareListRow extends StatelessWidget {
  final String title;
  final String? subtitle;
  final String? valueText;
  final VoidCallback? onTap;
  final bool showChevron;
  final bool showDivider;
  final Color? titleColor;
  final Color? valueColor;

  const NetShareListRow({
    super.key,
    required this.title,
    this.subtitle,
    this.valueText,
    this.onTap,
    this.showChevron = true,
    this.showDivider = true,
    this.titleColor,
    this.valueColor,
  });

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final row = InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 14),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: titleColor ?? p.textPrimary,
                      fontSize: 15,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  if (subtitle != null && subtitle!.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      subtitle!,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: p.textMuted,
                        fontSize: 12.5,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            if (valueText != null) ...[
              const SizedBox(width: 12),
              Text(
                valueText!,
                style: TextStyle(
                  color: valueColor ?? p.textPrimary,
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
            if (showChevron) ...[
              const SizedBox(width: 8),
              Icon(
                Icons.chevron_right_rounded,
                size: 18,
                color: p.textMuted,
              ),
            ],
          ],
        ),
      ),
    );

    if (!showDivider) return row;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        row,
        Divider(height: 1, thickness: 1, color: p.borderSubtle),
      ],
    );
  }
}

/// Compact 2-line metric tile matching mockup #1's 2x2 telemetry grid.
class NetShareCompactMetricTile extends StatelessWidget {
  final String label;
  final String value;
  final Color? valueColor;

  const NetShareCompactMetricTile({
    super.key,
    required this.label,
    required this.value,
    this.valueColor,
  });

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return NetShareSurfaceBox(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      radius: 10,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: p.textMuted,
              fontSize: 12,
              fontWeight: FontWeight.w500,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: valueColor ?? p.textPrimary,
              fontSize: 18,
              fontWeight: FontWeight.w700,
              letterSpacing: -0.3,
            ),
          ),
        ],
      ),
    );
  }
}

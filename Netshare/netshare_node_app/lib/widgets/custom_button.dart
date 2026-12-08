import 'package:flutter/material.dart';
import '../core/theme/theme_controller.dart';

class CustomButton extends StatelessWidget {
  final String text;
  final VoidCallback? onPressed;
  final bool isLoading;
  final Color? backgroundColor;
  final Color? textColor;
  final IconData? icon;
  final bool outlined;
  final double height;

  const CustomButton({
    super.key,
    required this.text,
    required this.onPressed,
    this.isLoading = false,
    this.backgroundColor,
    this.textColor,
    this.icon,
    this.outlined = false,
    this.height = 46,
  });

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    final disabled = onPressed == null;
    final bgColor = backgroundColor ?? p.buttonPrimaryBg;
    final defaultFg = backgroundColor != null
        ? (backgroundColor == p.cyan ? const Color(0xFF070809) : Colors.white)
        : p.buttonPrimaryFg;
    final fgColor = textColor ?? (outlined ? p.textPrimary : defaultFg);

    return SizedBox(
      width: double.infinity,
      height: height,
      child: outlined
          ? OutlinedButton(
              onPressed: isLoading ? null : onPressed,
              style: OutlinedButton.styleFrom(
                foregroundColor: fgColor,
                backgroundColor: p.surfaceElevated,
                side: BorderSide(color: p.border, width: 1),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              child: _buttonChild(disabled ? p.textMuted : fgColor),
            )
          : ElevatedButton(
              onPressed: isLoading ? null : onPressed,
              style: ElevatedButton.styleFrom(
                backgroundColor: bgColor,
                disabledBackgroundColor: p.surfaceElevated,
                foregroundColor: fgColor,
                disabledForegroundColor: p.textMuted,
                elevation: 0,
                shadowColor: Colors.transparent,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              child: _buttonChild(disabled ? p.textMuted : fgColor),
            ),
    );
  }

  Widget _buttonChild(Color color) {
    if (isLoading) {
      return SizedBox(
        width: 20,
        height: 20,
        child: CircularProgressIndicator(
          strokeWidth: 2.0,
          color: color,
        ),
      );
    }

    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      mainAxisSize: MainAxisSize.min,
      children: [
        if (icon != null) ...[
          Icon(icon, size: 17, color: color),
          const SizedBox(width: 8),
        ],
        Flexible(
          child: Text(
            text,
            overflow: TextOverflow.ellipsis,
            maxLines: 1,
            style: TextStyle(
              color: color,
              fontSize: 14,
              fontWeight: FontWeight.w600,
              letterSpacing: 0.1,
            ),
          ),
        ),
      ],
    );
  }
}

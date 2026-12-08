import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../core/theme/theme_controller.dart';

class NetShareHexagonMarkPainter extends CustomPainter {
  final Color cyanColor;
  final Color secondaryColor;

  const NetShareHexagonMarkPainter({
    this.cyanColor = const Color(0xFF06B6D4),
    this.secondaryColor = const Color(0xFF0891A2),
  });

  @override
  void paint(Canvas canvas, Size size) {
    final cx = size.width / 2;
    final cy = size.height / 2;
    final radius = size.width / 2 * 0.92;

    // Hexagon vertices: 6 points (point at top and bottom)
    final path = Path();
    for (int i = 0; i < 6; i++) {
      final angle = (i * 60 - 90) * math.pi / 180;
      final x = cx + radius * math.cos(angle);
      final y = cy + radius * math.sin(angle);
      if (i == 0) {
        path.moveTo(x, y);
      } else {
        path.lineTo(x, y);
      }
    }
    path.close();

    // Gradient stroke for hexagon matching SVG: <linearGradient id="brandGrad">
    final strokePaint = Paint()
      ..shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [cyanColor, secondaryColor],
      ).createShader(Rect.fromLTWH(0, 0, size.width, size.height))
      ..style = PaintingStyle.stroke
      ..strokeWidth = size.width * 0.09
      ..strokeJoin = StrokeJoin.round;

    canvas.drawPath(path, strokePaint);

    // Center circular node: <circle cx="12" cy="12" r="3.2" fill="#28c3d4" />
    final centerPaint = Paint()
      ..color = cyanColor
      ..style = PaintingStyle.fill;
    canvas.drawCircle(Offset(cx, cy), radius * 0.28, centerPaint);

    // Connector ray strokes: <path d="M12 8.8V4M12 15.2V20M8.8 13.8L5 16M15.2 10.2L19 8" stroke="#28c3d4" />
    final rayPaint = Paint()
      ..color = cyanColor
      ..style = PaintingStyle.stroke
      ..strokeWidth = size.width * 0.075
      ..strokeCap = StrokeCap.round;

    // Top ray: from center circle edge to top inner
    canvas.drawLine(
      Offset(cx, cy - radius * 0.35),
      Offset(cx, cy - radius * 0.72),
      rayPaint,
    );
    // Bottom ray: from center circle edge to bottom inner
    canvas.drawLine(
      Offset(cx, cy + radius * 0.35),
      Offset(cx, cy + radius * 0.72),
      rayPaint,
    );
    // Diagonal left ray
    canvas.drawLine(
      Offset(cx - radius * 0.3, cy + radius * 0.18),
      Offset(cx - radius * 0.65, cy + radius * 0.38),
      rayPaint,
    );
    // Diagonal right ray
    canvas.drawLine(
      Offset(cx + radius * 0.3, cy - radius * 0.18),
      Offset(cx + radius * 0.65, cy - radius * 0.38),
      rayPaint,
    );
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

class BrandLogo extends StatelessWidget {
  final double size;
  final bool showText;
  final String? subtitle;

  const BrandLogo({
    super.key,
    this.size = 28,
    this.showText = true,
    this.subtitle,
  });

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return FittedBox(
      fit: BoxFit.scaleDown,
      alignment: Alignment.centerLeft,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          CustomPaint(
            size: Size(size, size),
            painter: NetShareHexagonMarkPainter(
              cyanColor: p.cyan,
              secondaryColor: p.textSecondary,
            ),
          ),
          if (showText) ...[
            const SizedBox(width: 9),
            Row(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                Text(
                  'NetShare',
                  style: TextStyle(
                    color: p.textPrimary,
                    fontSize: size * 0.68,
                    fontWeight: FontWeight.w700,
                    letterSpacing: -0.4,
                    height: 1.1,
                  ),
                ),
                const SizedBox(width: 7),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                  decoration: BoxDecoration(
                    color: p.surfaceElevated,
                    borderRadius: BorderRadius.circular(4),
                    border: Border.all(
                      color: p.border,
                      width: 1,
                    ),
                  ),
                  child: Text(
                    'NODE',
                    style: TextStyle(
                      color: p.textSecondary,
                      fontSize: 9.5,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.5,
                      height: 1.0,
                    ),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

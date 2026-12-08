import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'app_theme.dart';

class ThemeController {
  ThemeController._();

  static const String _prefKey = 'netshare_theme_mode';
  static final ValueNotifier<ThemeMode> mode = ValueNotifier<ThemeMode>(ThemeMode.dark);

  static Future<void> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString(_prefKey);
      mode.value = saved == 'light' ? ThemeMode.light : ThemeMode.dark;
    } catch (_) {
      mode.value = ThemeMode.dark;
    }
  }

  static Future<void> setMode(ThemeMode next) async {
    mode.value = next;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_prefKey, next == ThemeMode.light ? 'light' : 'dark');
    } catch (_) {}
  }
}

/// Unified pure-neutral palette matching NetShare web (`clientShared.css`).
class NetSharePalette {
  final Color canvas;
  final Color sidebarBg;
  final Color surface;
  final Color surfaceElevated;
  final Color surfaceHighlight;
  final Color border;
  final Color borderSubtle;
  final Color textPrimary;
  final Color textSecondary;
  final Color textMuted;
  final Color buttonPrimaryBg;
  final Color buttonPrimaryFg;
  final Color cyan;
  final Color emerald;
  final Color amber;
  final Color rose;
  final bool isDark;

  const NetSharePalette({
    required this.canvas,
    required this.sidebarBg,
    required this.surface,
    required this.surfaceElevated,
    required this.surfaceHighlight,
    required this.border,
    required this.borderSubtle,
    required this.textPrimary,
    required this.textSecondary,
    required this.textMuted,
    required this.buttonPrimaryBg,
    required this.buttonPrimaryFg,
    required this.cyan,
    required this.emerald,
    required this.amber,
    required this.rose,
    required this.isDark,
  });

  static const NetSharePalette dark = NetSharePalette(
    canvas: AppColors.canvas,
    sidebarBg: AppColors.sidebarBg,
    surface: AppColors.surface,
    surfaceElevated: AppColors.surfaceElevated,
    surfaceHighlight: AppColors.surfaceHighlight,
    border: Color(0xFF1F1F23),
    borderSubtle: Color(0xFF17171A),
    textPrimary: AppColors.textPrimary,
    textSecondary: AppColors.textSecondary,
    textMuted: AppColors.textMuted,
    buttonPrimaryBg: AppColors.buttonPrimaryBg,
    buttonPrimaryFg: AppColors.buttonPrimaryFg,
    cyan: AppColors.cyan,
    emerald: AppColors.emerald,
    amber: AppColors.amber,
    rose: AppColors.rose,
    isDark: true,
  );

  static const NetSharePalette light = NetSharePalette(
    canvas: Color(0xFFFAFAFA),
    sidebarBg: Color(0xFFFFFFFF),
    surface: Color(0xFFFFFFFF),
    surfaceElevated: Color(0xFFF4F4F5),
    surfaceHighlight: Color(0xFFE4E4E7),
    border: Color(0xFFE4E4E7),
    borderSubtle: Color(0xFFF0F0F2),
    textPrimary: Color(0xFF09090B),
    textSecondary: Color(0xFF52525B),
    textMuted: Color(0xFF71717A),
    buttonPrimaryBg: Color(0xFF09090B),
    buttonPrimaryFg: Color(0xFFFFFFFF),
    cyan: Color(0xFF0891B2),
    emerald: Color(0xFF059669),
    amber: Color(0xFFD97706),
    rose: Color(0xFFE11D48),
    isDark: false,
  );

  static NetSharePalette of(BuildContext context) {
    return Theme.of(context).brightness == Brightness.light ? light : dark;
  }

  static ThemeData buildLightTheme() {
    const p = light;
    return ThemeData(
      useMaterial3: true,
      brightness: Brightness.light,
      scaffoldBackgroundColor: p.canvas,
      canvasColor: p.canvas,
      primaryColor: p.cyan,
      colorScheme: ColorScheme.light(
        primary: p.cyan,
        onPrimary: Colors.white,
        primaryContainer: p.surfaceElevated,
        onPrimaryContainer: p.textPrimary,
        secondary: p.cyan,
        onSecondary: Colors.white,
        surface: p.surface,
        onSurface: p.textPrimary,
        surfaceContainerHighest: p.surfaceElevated,
        outline: p.border,
        error: p.rose,
        onError: Colors.white,
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: p.canvas,
        foregroundColor: p.textPrimary,
        elevation: 0,
        scrolledUnderElevation: 0,
        surfaceTintColor: Colors.transparent,
        toolbarHeight: 60,
        shape: Border(bottom: BorderSide(color: p.borderSubtle)),
        titleTextStyle: TextStyle(
          color: p.textPrimary,
          fontSize: 18,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.3,
        ),
      ),
      cardTheme: CardThemeData(
        color: p.surface,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(color: p.border),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: p.surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: p.border),
        ),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: p.surface,
        surfaceTintColor: Colors.transparent,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: p.buttonPrimaryBg,
          foregroundColor: p.buttonPrimaryFg,
          elevation: 0,
          shadowColor: Colors.transparent,
          minimumSize: const Size(0, 46),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: ButtonStyle(
          backgroundColor: WidgetStatePropertyAll(p.buttonPrimaryBg),
          foregroundColor: WidgetStatePropertyAll(p.buttonPrimaryFg),
          minimumSize: const WidgetStatePropertyAll(Size(0, 46)),
          shape: WidgetStatePropertyAll(
            RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: ButtonStyle(
          foregroundColor: WidgetStatePropertyAll(p.textPrimary),
          backgroundColor: WidgetStatePropertyAll(p.surfaceElevated),
          side: WidgetStatePropertyAll(BorderSide(color: p.border)),
          minimumSize: const WidgetStatePropertyAll(Size(0, 46)),
          shape: WidgetStatePropertyAll(
            RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          ),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: ButtonStyle(
          foregroundColor: WidgetStatePropertyAll(p.cyan),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: p.surfaceElevated,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: BorderSide(color: p.border),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: BorderSide(color: p.border),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: BorderSide(color: p.cyan, width: 1.5),
        ),
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: p.cyan,
        linearTrackColor: p.surfaceElevated,
        circularTrackColor: p.surfaceElevated,
      ),
      dividerTheme: DividerThemeData(
        color: p.borderSubtle,
        thickness: 1,
        space: 1,
      ),
      bottomNavigationBarTheme: BottomNavigationBarThemeData(
        backgroundColor: p.canvas,
        selectedItemColor: p.textPrimary,
        unselectedItemColor: p.textMuted,
        selectedLabelStyle: const TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600),
        unselectedLabelStyle: const TextStyle(fontSize: 10.5, fontWeight: FontWeight.w500),
        type: BottomNavigationBarType.fixed,
        elevation: 0,
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: p.textPrimary,
        contentTextStyle: const TextStyle(color: Colors.white),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }
}

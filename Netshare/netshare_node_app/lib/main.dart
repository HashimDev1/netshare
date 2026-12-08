import 'dart:async';

import 'package:flutter/material.dart';
import 'core/theme/app_theme.dart';
import 'core/theme/theme_controller.dart';
import 'screens/splash_screen.dart';
import 'services/backend_connectivity_service.dart';
import 'services/foreground_node_service.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await ThemeController.load();
  runApp(const NetShareNodeApp());
}

class NetShareNodeApp extends StatefulWidget {
  const NetShareNodeApp({super.key});

  @override
  State<NetShareNodeApp> createState() => _NetShareNodeAppState();
}

class _NetShareNodeAppState extends State<NetShareNodeApp>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(ThemeController.load());
    unawaited(ForegroundNodeService.initBridge());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(BackendConnectivityService.instance.check(retry: false));
      unawaited(ForegroundNodeService.handleAppResume());
    }
  }

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<ThemeMode>(
      valueListenable: ThemeController.mode,
      builder: (context, themeMode, _) {
        return MaterialApp(
          title: 'NetShare',
          debugShowCheckedModeBanner: false,
          theme: NetSharePalette.buildLightTheme(),
          darkTheme: AppTheme.darkTheme,
          themeMode: themeMode,
          home: const SplashScreen(),
        );
      },
    );
  }
}

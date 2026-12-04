import 'dart:async';

import 'package:flutter/material.dart';
import 'core/theme/app_theme.dart';
import 'screens/splash_screen.dart';
import 'services/foreground_node_service.dart';

void main() {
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
      unawaited(ForegroundNodeService.handleAppResume());
    }
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'NetShare',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.lightTheme,
      home: const SplashScreen(),
    );
  }
}

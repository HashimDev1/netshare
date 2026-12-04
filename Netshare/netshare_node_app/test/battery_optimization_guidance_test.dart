import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/screens/battery_optimization_screen.dart';
import 'package:netshare_node_app/services/vpn_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('BatteryOptimizationStatus & BatteryOptimizationScreen', () {
    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(const MethodChannel('io.netshare.node/vpn'), null);
    });

    test('isBatteryOptimizationIgnored fails closed (false) on platform error or null', () async {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
        const MethodChannel('io.netshare.node/vpn'),
        (call) async {
          if (call.method == 'isBatteryOptimizationIgnored') {
            throw PlatformException(code: 'UNAVAILABLE', message: 'Missing channel');
          }
          return null;
        },
      );

      expect(await NetShareVpnBridge.isBatteryOptimizationIgnored(), isFalse);
      final status = await NetShareVpnBridge.getBatteryOptimizationStatus();
      expect(status.verified, isFalse);
      expect(status.isRestrictedOrUnverified, isTrue);
      expect(status.statusLabel, 'Status Unverified');
    });

    testWidgets('shows OPPO ColorOS OEM caveat when Doze exempt but manufacturer is OPPO', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: BatteryOptimizationScreen(
            statusLoader: () async => const BatteryOptimizationStatus(
              verified: true,
              dozeExempt: true,
              backgroundRestricted: false,
              manufacturer: 'OPPO',
              model: 'CPH2725',
              androidRelease: '15',
              sdkInt: 35,
              batteryListIntentSupported: true,
              appDetailsIntentSupported: true,
              requiresOemManualCheck: true,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Doze Exempt (Check OEM Toggle)'), findsOneWidget);
      expect(find.text('OPPO · CPH2725 · Android 15'), findsOneWidget);
      expect(find.textContaining('Allow background activity'), findsWidgets);
    });

    testWidgets('shows manual fallback notice cleanly when settings intent is unsupported', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: BatteryOptimizationScreen(
            statusLoader: () async => const BatteryOptimizationStatus(
              verified: true,
              dozeExempt: false,
              backgroundRestricted: true,
              manufacturer: 'OPPO',
              model: 'CPH2725',
              androidRelease: '15',
              batteryListIntentSupported: false,
              appDetailsIntentSupported: false,
              requiresOemManualCheck: true,
            ),
            batterySettingsLauncher: () async => {
              'supported': false,
              'launched': false,
              'target': 'none',
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Background Restricted'), findsOneWidget);
      expect(find.text('Restricted by OS'), findsOneWidget);

      await tester.ensureVisible(find.text('Open System Battery Optimization List'));
      await tester.tap(find.text('Open System Battery Optimization List'));
      await tester.pumpAndSettle();

      expect(
        find.text('This device did not expose a direct battery optimization screen. Follow the manual instructions below.'),
        findsOneWidget,
      );
    });
  });
}

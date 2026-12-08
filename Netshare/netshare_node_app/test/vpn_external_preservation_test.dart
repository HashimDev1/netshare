import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:netshare_node_app/core/theme/app_theme.dart';
import 'package:netshare_node_app/screens/onboarding_screen.dart';
import 'package:netshare_node_app/screens/profile_subscreens.dart';
import 'package:netshare_node_app/services/egress_probe_service.dart';
import 'package:netshare_node_app/services/public_data_fetch_executor.dart';
import 'package:netshare_node_app/services/vpn_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('External VPN preservation and centralized NetworkExecutionPolicy', () {
    final List<MethodCall> vpnCalls = [];
    Map<String, dynamic> mockNetwork = const {
      'networkType': 'wifi',
      'externalVpnActive': false,
      'vpnRouted': false,
      'ownTunActive': false,
      'isConnected': true,
      'isValidated': true,
    };

    setUp(() {
      vpnCalls.clear();
      SharedPreferences.setMockInitialValues({
        'token': 'mock-jwt',
        'user_role': 'node_participant',
        'user_id': 'user-1',
      });
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
        const MethodChannel('io.netshare.node/vpn'),
        (call) async {
          vpnCalls.add(call);
          if (call.method == 'checkPermission') return false;
          if (call.method == 'isBatteryOptimizationIgnored') return true;
          if (call.method == 'getBatteryOptimizationStatus') {
            return {
              'verified': true,
              'dozeExempt': true,
              'backgroundRestricted': false,
            };
          }
          return null;
        },
      );
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
        const MethodChannel('io.netshare.node/background_control'),
        (call) async {
          if (call.method == 'getNetworkState') return mockNetwork;
          if (call.method == 'isForegroundAgentRunning') return false;
          return null;
        },
      );
      EgressProbeService.networkStateReader = () async => mockNetwork;
      EgressProbeService.markUnverified(reason: 'test reset');
    });

    tearDown(() {
      EgressProbeService.networkStateReader = null;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(const MethodChannel('io.netshare.node/vpn'), null);
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
        const MethodChannel('io.netshare.node/background_control'),
        null,
      );
    });

    test('resolves externalVpnPassthrough and forbids internal VPN startup or browser inspect', () {
      final decision = NetworkExecutionPolicy.resolve(
        nativeNetwork: {
          'networkType': 'wifi',
          'externalVpnActive': true,
          'vpnRouted': true,
          'ownTunActive': false,
          'isConnected': true,
          'isValidated': true,
        },
      );

      expect(decision.mode, NetworkExecutionMode.externalVpnPassthrough);
      expect(decision.canAcquireInternalVpn, isFalse);

      expect(
        NetworkExecutionPolicy.supportsService(
          decision: decision,
          serviceType: 'PUBLIC_DATA_FETCH',
        ),
        isTrue,
      );
      expect(
        NetworkExecutionPolicy.supportsService(
          decision: decision,
          serviceType: 'INTELLIGENCE_DOCUMENT_FETCH',
        ),
        isTrue,
      );
      expect(
        NetworkExecutionPolicy.supportsService(
          decision: decision,
          serviceType: 'SSL_CERTIFICATE_CHECK',
        ),
        isTrue,
      );
      expect(
        NetworkExecutionPolicy.supportsService(
          decision: decision,
          serviceType: 'BROWSER_PAGE_INSPECT',
        ),
        isFalse,
      );
      expect(
        NetworkExecutionPolicy.supportsService(
          decision: decision,
          serviceType: 'PUBLIC_DATA_FETCH',
          trafficPolicy: const {'connectionRequirement': 'direct_only'},
        ),
        isFalse,
      );
    });

    test('resolves direct, verifying, and unavailable modes accurately', () {
      final direct = NetworkExecutionPolicy.resolve(
        nativeNetwork: const {
          'networkType': 'wifi',
          'externalVpnActive': false,
          'ownTunActive': false,
          'isConnected': true,
          'isValidated': true,
        },
      );
      expect(direct.mode, NetworkExecutionMode.direct);
      expect(direct.canAcquireInternalVpn, isTrue);
      // Ordinary HTTP tasks stay supported even without internal TUN consent
      expect(
        NetworkExecutionPolicy.supportsService(
          decision: direct,
          serviceType: 'PUBLIC_DATA_FETCH',
          hasInternalVpnPermission: false,
        ),
        isTrue,
      );
      // Browser inspect still requires internal TUN permission
      expect(
        NetworkExecutionPolicy.supportsService(
          decision: direct,
          serviceType: 'BROWSER_PAGE_INSPECT',
          hasInternalVpnPermission: false,
        ),
        isFalse,
      );

      final verifying = NetworkExecutionPolicy.resolve(
        nativeNetwork: const {
          'networkType': 'cellular',
          'externalVpnActive': false,
          'ownTunActive': false,
          'isConnected': true,
          'isValidated': true,
        },
        verificationStatus: 'verifying',
      );
      expect(verifying.mode, NetworkExecutionMode.verifying);
      expect(verifying.canAcquireInternalVpn, isFalse);

      final offline = NetworkExecutionPolicy.resolve(
        nativeNetwork: const {
          'networkType': 'none',
          'externalVpnActive': false,
          'isConnected': false,
          'isValidated': false,
        },
      );
      expect(offline.mode, NetworkExecutionMode.unavailable);
      expect(offline.canAcquireInternalVpn, isFalse);
    });

    test('DirectPassthroughFetchVpn reports direct mode and cancels cleanly if external VPN starts mid-task', () async {
      EgressProbeService.statusNotifier.value = const EgressVerificationStatus(
        verified: true,
        countryCode: 'PK',
        countryName: 'Pakistan',
        verificationStatus: 'verified',
        egressConnectionClass: 'direct',
        networkRevision: 2,
        maskedIp: '111.119.***.***',
        detectionMethod: 'backend_http_egress',
        networkType: 'wifi',
        externalVpnActive: false,
      );

      final directVpn = DirectPassthroughFetchVpn(
        expectedRevision: 2,
        expectedCountryCode: 'PK',
      );
      expect(await directVpn.ready('sess-direct'), isTrue);
      expect((await directVpn.metrics())['executionMode'], 'direct');

      final events = <VpnState>[];
      final sub = directVpn.states.listen(events.add);

      EgressProbeService.markVerifying(
        networkType: 'wifi',
        externalVpnActive: true,
        reason: 'External VPN connected mid-task',
      );
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(events, contains(VpnState.disconnected));

      await sub.cancel();
      directVpn.dispose();
    });

    testWidgets('OnboardingScreen never prompts Android VPN permission when external VPN is active', (tester) async {
      mockNetwork = const {
        'networkType': 'wifi',
        'externalVpnActive': true,
        'vpnRouted': true,
        'ownTunActive': false,
        'isConnected': true,
        'isValidated': true,
      };
      EgressProbeService.statusNotifier.value = const EgressVerificationStatus(
        verified: true,
        countryCode: 'US',
        countryName: 'United States',
        flag: '🇺🇸',
        verificationStatus: 'verified',
        egressConnectionClass: 'vpn',
        vpnRouted: true,
        networkRevision: 3,
        maskedIp: '23.227.***.***',
        detectionMethod: 'backend_http_egress',
        networkType: 'wifi',
        externalVpnActive: true,
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: const OnboardingScreen(),
        ),
      );
      await tester.pumpAndSettle();

      // Advance to Step 3 (Permissions & Consent)
      await tester.tap(find.text('Continue'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Continue'));
      await tester.pumpAndSettle();

      expect(find.text('External VPN Active — Passthrough Mode Ready'), findsOneWidget);
      expect(find.text('Grant Optional TUN Consent'), findsNothing);
      expect(vpnCalls.where((c) => c.method == 'requestPermission'), isEmpty);
      expect(vpnCalls.where((c) => c.method == 'startService'), isEmpty);

      // Navigate ConnectionStatusScreen directly too
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: const ConnectionStatusScreen(),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      await tester.pump(const Duration(milliseconds: 250));

      expect(find.text('External VPN passthrough'), findsOneWidget);
      expect(find.text('External VPN (preserved)'), findsOneWidget);
      expect(find.text('Paused (External VPN active)'), findsOneWidget);
      expect(vpnCalls.where((c) => c.method == 'requestPermission'), isEmpty);
      expect(vpnCalls.where((c) => c.method == 'startService'), isEmpty);
    });
  });
}

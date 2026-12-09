import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:netshare_node_app/core/theme/theme_controller.dart';
import 'package:netshare_node_app/screens/node_dashboard_screen.dart';
import 'package:netshare_node_app/services/egress_probe_service.dart';
import 'package:netshare_node_app/services/public_data_fetch_executor.dart';
import 'package:netshare_node_app/services/vpn_service.dart';

void main() {
  tearDown(() {
    EgressProbeService.networkStateReader = null;
    EgressProbeService.outboundPublicIpFetcher = null;
    EgressProbeService.egressEchoReader = null;
    EgressProbeService.egressVerifier = null;
    EgressProbeService.networkStateReporter = null;
    EgressProbeService.markUnverified(reason: 'test reset');
  });

  test('ExternalVpnPassthroughFetchVpn cancels stream on network revision change', () async {
    EgressProbeService.statusNotifier.value = const EgressVerificationStatus(
      verified: true,
      countryCode: 'US',
      countryName: 'United States',
      flag: '🇺🇸',
      verificationStatus: 'verified',
      egressConnectionClass: 'vpn',
      vpnRouted: true,
      networkRevision: 4,
      maskedIp: '23.227.***.***',
      detectionMethod: 'backend_http_egress',
      networkType: 'wifi',
      externalVpnActive: true,
    );
    EgressProbeService.networkStateReader = () async => {
      'networkType': 'wifi',
      'externalVpnActive': true,
      'vpnRouted': true,
      'isConnected': true,
    };

    final passthrough = ExternalVpnPassthroughFetchVpn(
      expectedRevision: 4,
      expectedCountryCode: 'US',
    );
    expect(await passthrough.ready('sess-1'), isTrue);
    expect((await passthrough.metrics())['executionMode'], 'external_vpn_passthrough');

    final events = <VpnState>[];
    final sub = passthrough.states.listen(events.add);

    EgressProbeService.markVerifying(
      networkType: 'wifi',
      externalVpnActive: false,
      reason: 'VPN disconnected',
    );
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(events, contains(VpnState.disconnected));

    await sub.cancel();
    passthrough.dispose();
  });

  test('EgressProbeService detects silent outbound IP shift and updates flag + connection class', () async {
    var currentIp = '111.119.187.1';
    var invalidatedCount = 0;

    EgressProbeService.networkStateReader = () async => {
      'networkType': 'wifi',
      'externalVpnActive': currentIp != '111.119.187.1',
      'vpnRouted': currentIp != '111.119.187.1',
      'isConnected': true,
    };
    EgressProbeService.outboundPublicIpFetcher = () async => currentIp;
    EgressProbeService.egressEchoReader = () async => {
      'verified': true,
      'isPrivate': false,
      'egressChallengeToken': 'tok_1',
    };
    EgressProbeService.networkStateReporter = ({
      required String networkType,
      required bool externalVpnActive,
      bool invalidateCountry = true,
    }) async {
      invalidatedCount += 1;
      return {'invalidated': true};
    };
    EgressProbeService.egressVerifier = ({
      String? observedPublicIp,
      required String networkType,
      required bool externalVpnActive,
    }) async {
      if (observedPublicIp == '23.227.142.10') {
        return {
          'verified': true,
          'countryResolved': true,
          'countryCode': 'US',
          'countryName': 'United States',
          'egressConnectionClass': 'vpn',
          'externalVpnDetected': true,
          'vpnRouted': true,
          'networkType': networkType,
          'networkRevision': 2,
          'maskedIp': '23.227.***.***',
          'detectionMethod': 'backend_http_egress',
        };
      }
      return {
        'verified': true,
        'countryResolved': true,
        'countryCode': 'PK',
        'countryName': 'Pakistan',
        'egressConnectionClass': 'direct',
        'externalVpnDetected': false,
        'vpnRouted': false,
        'networkType': networkType,
        'networkRevision': 1,
        'maskedIp': '111.119.***.***',
        'detectionMethod': 'backend_http_egress',
      };
    };

    final pk = await EgressProbeService.verifyNow(reason: 'manual_1');
    expect(pk.verified, isTrue);
    expect(pk.countryCode, 'PK');
    expect(pk.egressConnectionClass, 'direct');

    // Silent IP change without ConnectivityManager callback
    currentIp = '23.227.142.10';
    final us = await EgressProbeService.verifyNow(reason: 'manual_2');
    expect(invalidatedCount, 1);
    expect(us.verified, isTrue);
    expect(us.countryCode, 'US');
    expect(us.flag, '🇺🇸');
    expect(us.egressConnectionClass, 'vpn');
  });

  testWidgets('NodeDashboardScreen displays verified VPN exit and passthrough notice cleanly', (
    WidgetTester tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'token': 'mock-jwt-token',
      'user_role': 'node_participant',
    });
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('io.netshare.node/vpn'),
      (call) async {
        if (call.method == 'getBatteryOptimizationStatus') {
          return {'verified': true, 'dozeExempt': true, 'backgroundRestricted': false};
        }
        return true;
      },
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: NetSharePalette.buildLightTheme(),
        home: NodeDashboardScreen(
          nodeLoader: () async => {
            'node': {
              '_id': 'node-us-1',
              'deviceName': 'Pixel Test',
              'deviceId': 'dev-1',
              'region': 'United States',
              'egressCountryCode': 'US',
              'egressCountryName': 'United States',
              'egressVerified': true,
              'externalVpnDetected': true,
              'lastNetworkType': 'wifi',
              'bandwidthLimitMB': 2048,
              'usedBandwidthMB': 10,
              'speedCapMbps': 20,
              'maxConcurrentTasks': 2,
              'currentActiveTasks': 0,
              'status': 'active',
            },
          },
          walletLoader: () async => {
            'wallet': {'balance': 100, 'eligibleWithdrawalBalance': 100},
          },
          dashboardLoader: () async => {'creditsEarned': 0, 'completedTasksCount': 3},
          evidenceLoader: () async => {'completedTasks': 3, 'results': [], 'sessions': []},
          taskLoader: () async => {'assignedTask': null},
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Region: United States · Verified'), findsOneWidget);
    expect(find.textContaining('Connection: VPN'), findsOneWidget);

    await tester.drag(find.byType(ListView).first, const Offset(0, -300));
    await tester.pumpAndSettle();
    expect(find.textContaining('External VPN compatible mode active'), findsOneWidget);
  });

  test('DirectPassthroughFetchVpn tolerates same-country network re-probes without disconnecting', () async {
    EgressProbeService.statusNotifier.value = const EgressVerificationStatus(
      verified: true,
      countryCode: 'PK',
      countryName: 'Pakistan',
      flag: '🇵🇰',
      verificationStatus: 'verified',
      egressConnectionClass: 'direct',
      vpnRouted: false,
      networkRevision: 10,
      maskedIp: '111.119.***.***',
      detectionMethod: 'backend_http_egress',
      networkType: 'wifi',
      externalVpnActive: false,
    );

    final direct = DirectPassthroughFetchVpn(
      expectedRevision: 10,
      expectedCountryCode: 'PK',
    );
    final events = <VpnState>[];
    final sub = direct.states.listen(events.add);

    // Switch transport wifi -> cellular inside PK (no VPN, same country)
    EgressProbeService.statusNotifier.value = const EgressVerificationStatus(
      verified: true,
      countryCode: 'PK',
      countryName: 'Pakistan',
      flag: '🇵🇰',
      verificationStatus: 'verified',
      egressConnectionClass: 'direct',
      vpnRouted: false,
      networkRevision: 11,
      maskedIp: '111.119.***.***',
      detectionMethod: 'backend_http_egress',
      networkType: 'cellular',
      externalVpnActive: false,
    );
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(events, isEmpty);

    // Turning on external VPN mid-task MUST disconnect immediately
    EgressProbeService.markVerifying(
      networkType: 'wifi',
      externalVpnActive: true,
      vpnRouted: true,
      reason: 'VPN connected',
    );
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(events, contains(VpnState.disconnected));

    await sub.cancel();
    direct.dispose();
  });
}

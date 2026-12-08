import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:netshare_node_app/screens/node_dashboard_screen.dart';
import 'package:netshare_node_app/services/egress_probe_service.dart';
import 'package:netshare_node_app/services/foreground_node_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Foreground persistence and honest state verification', () {
    setUp(() {
      SharedPreferences.setMockInitialValues({
        'token': 'mock-jwt-token',
        'user_role': 'node_participant',
        'user_id': 'user-123',
      });
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
        const MethodChannel('io.netshare.node/vpn'),
        (call) async {
          if (call.method == 'checkPermission') return true;
          if (call.method == 'isBatteryOptimizationIgnored') return true;
          return null;
        },
      );
      EgressProbeService.outboundPublicIpFetcher = null;
      EgressProbeService.networkStateReader = null;
      EgressProbeService.egressEchoReader = () async => {'isPrivate': true, 'verified': false};
      EgressProbeService.egressVerifier = null;
      EgressProbeService.networkStateReporter = ({
        required String networkType,
        required bool externalVpnActive,
        bool invalidateCountry = true,
      }) async => {
        'invalidated': invalidateCountry,
        'egressVerified': false,
        'countryCode': 'UNKNOWN',
      };
      EgressProbeService.markUnverified(reason: 'test reset');
    });

    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(const MethodChannel('io.netshare.node/vpn'), null);
    });

    testWidgets(
      'NodeDashboardScreen never reports Active from stale DB status when ForegroundNodeService is stopped',
      (WidgetTester tester) async {
        expect(ForegroundNodeService.isRunning, isFalse);

        await tester.pumpWidget(
          MaterialApp(
            home: NodeDashboardScreen(
              nodeLoader: () async => {
                'node': {
                  '_id': 'node_stale_1',
                  'deviceName': 'OPPO CPH2725',
                  'deviceId': 'cph2725',
                  'region': 'UNKNOWN',
                  'countryCode': 'UNKNOWN',
                  'status': 'active', // Stale DB active row
                  'bandwidthLimitMB': 2048,
                  'usedBandwidthMB': 0,
                  'speedCapMbps': 10,
                  'maxConcurrentTasks': 2,
                },
              },
              walletLoader: () async => {
                'wallet': {'balance': 100, 'earnedCredits': 100},
              },
              taskLoader: () async => {'assignedTask': null},
            ),
          ),
        );

        await tester.pumpAndSettle();

        expect(find.text('Not participating'), findsOneWidget);
        expect(find.text('Start Participation'), findsOneWidget);
        expect(find.text('Participating'), findsNothing);
        expect(find.text('Region: Waiting for verification'), findsOneWidget);
      },
    );

    test(
      'EgressProbeService resets cleanly to UNKNOWN when outbound IP probe fails',
      () async {
        EgressProbeService.statusNotifier.value = const EgressVerificationStatus(
          verified: true,
          countryCode: 'PK',
          countryName: 'Pakistan',
          maskedIp: '111.119.***.***',
          detectionMethod: 'node_outbound_probe',
          networkType: 'wifi',
          externalVpnActive: false,
        );

        EgressProbeService.networkStateReader = () async => {
          'networkType': 'cellular',
          'externalVpnActive': true,
        };
        EgressProbeService.outboundPublicIpFetcher = () async => null;

        final result = await EgressProbeService.verifyNow(
          reason: 'network_changed',
        );

        expect(result.verified, isFalse);
        expect(result.countryCode, 'UNKNOWN');
        expect(result.countryName, 'Unknown');
        expect(result.externalVpnActive, isTrue);
        expect(result.networkType, 'cellular');
      },
    );

    test(
      'EgressProbeService keeps verified=false and UNKNOWN when backend rejects local ADB-reverse peer',
      () async {
        EgressProbeService.networkStateReader = () async => {
          'networkType': 'wifi',
          'externalVpnActive': false,
        };
        EgressProbeService.egressEchoReader = () async => {
          'isPrivate': true,
          'verified': false,
        };
        EgressProbeService.outboundPublicIpFetcher = () async => '154.192.1.1';
        EgressProbeService.egressVerifier = ({
          String? observedPublicIp,
          required String networkType,
          required bool externalVpnActive,
        }) async => {
          'verified': false,
          'countryCode': 'UNKNOWN',
          'countryName': 'Unknown',
          'maskedIp': '',
          'deviceObservedIp': '154.192.***.***',
          'deviceObservedCountryCode': 'ZA',
          'detectionMethod': 'local_loopback',
          'networkType': networkType,
          'externalVpnDetected': externalVpnActive,
        };

        final result = await EgressProbeService.verifyNow(reason: 'adb_reverse_check');

        expect(result.verified, isFalse);
        expect(result.countryCode, 'UNKNOWN');
        expect(result.countryName, 'Unknown');
        expect(result.deviceObservedIp, '154.192.***.***');
        expect(result.deviceObservedCountryCode, 'ZA');
      },
    );

    test(
      'EgressProbeService keeps verified=false and UNKNOWN when IP is verified but GeoIP countryResolved is false',
      () async {
        EgressProbeService.networkStateReader = () async => {
          'networkType': 'wifi',
          'externalVpnActive': false,
        };
        EgressProbeService.egressEchoReader = () async => {
          'isPrivate': false,
          'verified': true,
          'countryResolved': false,
          'countryCode': 'UNKNOWN',
        };
        EgressProbeService.egressVerifier = ({
          String? observedPublicIp,
          required String networkType,
          required bool externalVpnActive,
        }) async => {
          'verified': true,
          'ipVerified': true,
          'countryResolved': false,
          'countryCode': 'UNKNOWN',
          'countryName': 'Unknown',
          'maskedIp': '198.51.***.***',
          'detectionMethod': 'backend_http_egress',
          'networkType': networkType,
          'externalVpnDetected': externalVpnActive,
        };

        final result = await EgressProbeService.verifyNow(reason: 'geoip_unmapped_check');

        expect(result.verified, isFalse);
        expect(result.countryCode, 'UNKNOWN');
        expect(result.countryName, 'Unknown');
        expect(result.error, contains('country could not be resolved'));
      },
    );
  });
}

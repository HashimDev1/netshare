import 'dart:io';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/services/task_executor_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  group('Phase 2E mobile target enforcement', () {
    test('blocks unrelated public host', () async {
      final error = await TaskExecutorService.validateTarget(
        'https://www.iana.org/',
        authorizedHost: 'example.com',
        authorizedPort: 443,
      );
      expect(error, contains('does not match authorized host'));
    });

    test('blocks localhost and loopback', () async {
      for (final target in ['http://localhost/', 'http://127.0.0.2/']) {
        expect(await TaskExecutorService.validateTarget(target), isNotNull);
      }
    });

    test('blocks RFC1918 targets', () async {
      for (final target in [
        'http://10.0.0.1/',
        'http://172.16.0.1/',
        'http://192.168.1.1/',
      ]) {
        expect(await TaskExecutorService.validateTarget(target), isNotNull);
      }
    });

    test('blocks metadata IP and hostname', () async {
      for (final target in [
        'http://169.254.169.254/latest/meta-data/',
        'http://metadata.google.internal/',
      ]) {
        expect(await TaskExecutorService.validateTarget(target), isNotNull);
      }
    });

    test('blocks unauthorized port', () async {
      final error = await TaskExecutorService.validateTarget(
        'https://example.com:22/',
      );
      expect(error, contains('Unauthorized port'));
    });

    test('blocks unsafe and cross-host redirects', () async {
      final privateRedirect = await TaskExecutorService.validateRedirect(
        'https://example.com/start',
        'http://127.0.0.1/admin',
        authorizedHost: 'example.com',
        authorizedPort: 443,
      );
      final publicRedirect = await TaskExecutorService.validateRedirect(
        'https://example.com/start',
        'https://www.iana.org/domains/reserved',
        authorizedHost: 'example.com',
        authorizedPort: 443,
      );
      expect(privateRedirect, contains('Unsafe redirect blocked'));
      expect(publicRedirect, contains('Unsafe redirect blocked'));
    });

    test('blocks unauthorized HTTP methods', () async {
      final error = await TaskExecutorService.validateTarget(
        'https://example.com/',
        authorizedHost: 'example.com',
        authorizedPort: 443,
        authorizedMethod: 'POST',
      );
      expect(error, contains('Unauthorized HTTP method'));
    });

    test('TUN-enforced executor rejects missing installedIps, IPv6-only DNS, and DNS outside installed routes', () async {
      const channel = MethodChannel('io.netshare.node/vpn');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            if (call.method == 'getStatus') {
              return <String, dynamic>{
                'status': 'connected',
                'isRunning': true,
                'hasPermission': true,
              };
            }
            if (call.method == 'getTunMetrics') {
              return <String, dynamic>{
                'state': 'connected',
                'packetsIn': 0,
                'bytesIn': 0,
                'packetsOut': 0,
                'bytesOut': 0,
              };
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, null),
      );

      final missingIps = await TaskExecutorService.executeHttpPerformanceTest(
        'https://example.com/',
        authorizedHost: 'example.com',
        authorizedPort: 443,
        authorizedMethod: 'GET',
        requireTunForwarding: true,
        installedIps: const [],
        dnsLookup: (_) async => [InternetAddress('93.184.216.34')],
      );
      expect(missingIps.success, isFalse);
      expect(missingIps.resultData['error'], contains('TUN route is unavailable'));

      final ipv6Only = await TaskExecutorService.executeHttpPerformanceTest(
        'https://example.com/',
        authorizedHost: 'example.com',
        authorizedPort: 443,
        authorizedMethod: 'GET',
        requireTunForwarding: true,
        installedIps: const ['93.184.216.34'],
        dnsLookup: (_) async => [InternetAddress('2606:2800:220:1:248:1893:25c8:1946')],
      );
      expect(ipv6Only.success, isFalse);
      expect(ipv6Only.resultData['error'], contains('no routed public IPv4'));

      final dnsDrift = await TaskExecutorService.executeHttpPerformanceTest(
        'https://example.com/',
        authorizedHost: 'example.com',
        authorizedPort: 443,
        authorizedMethod: 'GET',
        requireTunForwarding: true,
        installedIps: const ['93.184.216.34'],
        dnsLookup: (_) async => [InternetAddress('1.1.1.1')],
      );
      expect(dnsDrift.success, isFalse);
      expect(dnsDrift.resultData['error'], contains('outside installed TUN routes'));
    });
  });
}

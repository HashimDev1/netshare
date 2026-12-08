import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:netshare_node_app/core/config/backend_config.dart';
import 'package:netshare_node_app/services/api_service.dart';
import 'package:netshare_node_app/services/backend_connectivity_service.dart';

void main() {
  group('BackendConfig', () {
    test('selects physical USB, emulator loopback, and web addresses', () {
      expect(
        BackendConfig.resolveApiBaseUrl(environmentName: 'usb'),
        'http://127.0.0.1:8000/api',
      );
      expect(
        BackendConfig.resolveApiBaseUrl(environmentName: 'emulator'),
        'http://10.0.2.2:8000/api',
      );
      expect(
        BackendConfig.resolveApiBaseUrl(environmentName: 'web'),
        'http://127.0.0.1:8000/api',
      );
    });

    test('normalizes explicit API path and requires HTTPS in production', () {
      expect(
        BackendConfig.resolveApiBaseUrl(
          environmentName: 'usb',
          configuredUrl: 'http://192.168.1.20:8000/',
        ),
        'http://192.168.1.20:8000/api',
      );
      expect(
        () => BackendConfig.resolveApiBaseUrl(
          environmentName: 'production',
          configuredUrl: 'http://api.example.test/api',
        ),
        throwsStateError,
      );
      for (final loopbackUrl in const [
        'http://127.0.0.1:8000/api',
        'http://localhost:8000/api',
        'http://10.0.2.2:8000/api',
      ]) {
        expect(
          () => BackendConfig.resolveApiBaseUrl(
            environmentName: 'usb',
            configuredUrl: loopbackUrl,
            releaseMode: true,
          ),
          throwsStateError,
        );
      }
      expect(
        () => BackendConfig.resolveApiBaseUrl(
          environmentName: 'usb',
          releaseMode: true,
        ),
        throwsStateError,
      );
      expect(
        BackendConfig.resolveApiBaseUrl(
          environmentName: 'production',
          configuredUrl: 'https://api.example.test/api',
        ),
        'https://api.example.test/api',
      );
      expect(
        BackendConfig.resolveApiBaseUrl(
          environmentName: 'usb',
          configuredUrl: 'https://api.example.test/api',
          releaseMode: true,
        ),
        'https://api.example.test/api',
      );
    });

    test('derives one origin for REST health and Socket.IO', () {
      expect(BackendConfig.apiBaseUri.path, '/api');
      expect(BackendConfig.liveHealthUri.path, '/health/live');
      expect(BackendConfig.readyHealthUri.path, '/health/ready');
      expect(BackendConfig.socketOrigin, 'http://127.0.0.1:8000');
      expect(BackendConfig.socketPath, '/socket.io');
    });
  });

  group('BackendConnectivityService', () {
    test('reports connected only after liveness and readiness pass', () async {
      final paths = <String>[];
      final service = BackendConnectivityService(
        client: MockClient((request) async {
          paths.add(request.url.path);
          return http.Response('{"status":"ok"}', 200);
        }),
        maxAttempts: 1,
      );

      final result = await service.check(retry: false);

      expect(result.state, BackendConnectionState.connected);
      expect(paths, ['/health/live', '/health/ready']);
      service.dispose();
    });

    test('recovers when a starting backend becomes ready', () async {
      var liveCalls = 0;
      final service = BackendConnectivityService(
        client: MockClient((request) async {
          if (request.url.path == '/health/live') {
            liveCalls++;
            if (liveCalls == 1) return http.Response('{}', 503);
          }
          return http.Response('{}', 200);
        }),
        maxAttempts: 2,
        delay: (_) async {},
      );

      final result = await service.check();

      expect(result.state, BackendConnectionState.connected);
      expect(result.attempts, 2);
      service.dispose();
    });

    test('classifies bounded timeouts accurately', () async {
      var requests = 0;
      final service = BackendConnectivityService(
        client: MockClient((_) {
          requests++;
          return Completer<http.Response>().future;
        }),
        requestTimeout: const Duration(milliseconds: 5),
        maxAttempts: 2,
        delay: (_) async {},
      );

      final result = await service.check();

      expect(result.state, BackendConnectionState.timedOut);
      expect(requests, 2);
      service.dispose();
    });

    test('does not classify HTTP authentication as network failure', () async {
      final service = BackendConnectivityService(
        client: MockClient((_) async => http.Response('{}', 401)),
        maxAttempts: 3,
        delay: (_) async {},
      );

      final result = await service.check();

      expect(result.state, BackendConnectionState.authenticationRequired);
      expect(result.attempts, 1);
      service.dispose();
    });

    test('a newer check cancels the obsolete result', () async {
      final firstLive = Completer<http.Response>();
      var liveRequests = 0;
      final service = BackendConnectivityService(
        client: MockClient((request) async {
          if (request.url.path == '/health/live') {
            liveRequests++;
            if (liveRequests == 1) return firstLive.future;
          }
          return http.Response('{}', 200);
        }),
        maxAttempts: 1,
      );

      final obsolete = service.check(retry: false);
      await Future<void>.delayed(Duration.zero);
      final latest = await service.check(retry: false);
      firstLive.complete(http.Response('{}', 500));
      final old = await obsolete;

      expect(latest.state, BackendConnectionState.connected);
      expect(old.state, BackendConnectionState.connected);
      expect(service.status.value.state, BackendConnectionState.connected);
      service.dispose();
    });
  });

  group('ApiService request safety', () {
    test('preserves HTTP 401 as authentication required', () async {
      final client = MockClient(
        (_) async =>
            http.Response(jsonEncode({'message': 'Invalid credentials'}), 401),
      );

      await expectLater(
        ApiService.post('/auth/login', const {}, client: client),
        throwsA(
          isA<ApiException>()
              .having(
                (error) => error.kind,
                'kind',
                ApiFailureKind.authenticationRequired,
              )
              .having((error) => error.statusCode, 'statusCode', 401),
        ),
      );
    });

    test('never retries a failed non-idempotent POST', () async {
      var calls = 0;
      final client = MockClient((_) async {
        calls++;
        return http.Response('{"message":"Unavailable"}', 503);
      });

      await expectLater(
        ApiService.post('/tasks', const {'target': 'example'}, client: client),
        throwsA(
          isA<ApiException>().having(
            (error) => error.kind,
            'kind',
            ApiFailureKind.unavailable,
          ),
        ),
      );
      expect(calls, 1);
    });

    test('never leaks raw localhost URLs in unreachable API errors', () async {
      final client = MockClient((_) => throw http.ClientException('Connection refused to http://127.0.0.1:8000'));

      await expectLater(
        ApiService.get('/wallet', client: client),
        throwsA(
          isA<ApiException>()
              .having((error) => error.kind, 'kind', ApiFailureKind.unreachable)
              .having(
                (error) => error.message.contains('127.0.0.1'),
                'contains loopback host',
                false,
              ),
        ),
      );
    });
  });
}

import 'package:flutter_test/flutter_test.dart';
import 'package:netshare_node_app/core/config/ice_server_config.dart';

void main() {
  group('IceServerConfig', () {
    test('parses valid STUN and TURN environment configuration', () {
      final servers = IceServerConfig.buildEnvIceServers(
        stunUrls: 'stun:stun1.example.test:3478, stun:stun2.example.test:3478',
        turnUrls: 'turns:turn.example.test:5349',
        turnUsername: 'ephemeral-user',
        turnCredential: 'ephemeral-secret',
      );

      expect(servers, hasLength(2));
      expect(servers[0]['urls'], [
        'stun:stun1.example.test:3478',
        'stun:stun2.example.test:3478',
      ]);
      expect(servers[1]['urls'], 'turns:turn.example.test:5349');
      expect(servers[1]['username'], 'ephemeral-user');
      expect(servers[1]['credential'], 'ephemeral-secret');
    });

    test('rejects partial TURN credentials and malformed schemes', () {
      expect(
        () => IceServerConfig.buildEnvIceServers(
          turnUrls: 'turn:turn.example.test:3478',
        ),
        throwsStateError,
      );
      expect(
        () => IceServerConfig.buildEnvIceServers(
          turnUsername: 'only-user',
          turnCredential: 'only-secret',
        ),
        throwsStateError,
      );
      expect(
        () => IceServerConfig.buildEnvIceServers(
          stunUrls: 'https://not-stun.example.test',
        ),
        throwsStateError,
      );
    });

    test('reports missing TURN clearly without exposing secrets', () {
      final none = IceServerConfig.assess(const []);
      expect(none.hasStun, isFalse);
      expect(none.hasTurn, isFalse);
      expect(
        none.warnings.single,
        contains('No STUN or TURN ICE servers are configured'),
      );

      final stunOnly = IceServerConfig.assess(const [
        {'urls': 'stun:stun.example.test:3478'},
      ]);
      expect(stunOnly.hasStun, isTrue);
      expect(stunOnly.hasTurn, isFalse);
      expect(stunOnly.isRelayCapable, isFalse);
      expect(stunOnly.warnings.single, contains('No TURN relay server'));

      final withTurn = IceServerConfig.assess(const [
        {'urls': 'stun:stun.example.test:3478'},
        {
          'urls': 'turns:turn.example.test:5349',
          'username': 'secret-user',
          'credential': 'super-secret-password',
        },
      ]);
      expect(withTurn.hasTurn, isTrue);
      expect(withTurn.warnings, isEmpty);
      expect(withTurn.summary, isNot(contains('secret-user')));
      expect(withTurn.summary, isNot(contains('super-secret-password')));
    });

    test('merges backend ICE servers cleanly and drops unauthenticated TURN', () {
      final merged = IceServerConfig.resolveEffectiveIceServers(
        backendRawIceServers: const [
          {'urls': 'stun:stun.backend.test:3478'},
          {'urls': 'turn:unauth.backend.test:3478'},
          {
            'urls': 'turns:relay.backend.test:5349',
            'username': 'u1',
            'credential': 'c1',
          },
        ],
        stunUrls: 'stun:stun.backend.test:3478,stun:stun.local.test:3478',
      );

      final assessment = IceServerConfig.assess(merged);
      expect(assessment.stunCount, 2);
      expect(assessment.turnCount, 1);
      expect(assessment.hasTurn, isTrue);
    });
  });
}

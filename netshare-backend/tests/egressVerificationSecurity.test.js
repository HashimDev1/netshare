import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/User.js';
import NodeDevice from '../models/NodeDevice.js';
import ParticipationSession from '../models/ParticipationSession.js';
import generateToken from '../utils/generateToken.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { getRegionAvailability } from '../services/regionAvailabilityService.js';
import { isAllocationEligible } from '../services/taskAllocationService.js';
import { extractClientIp, resolveEgressFromRequest, isCountryVerificationFresh, getGeoIpMetadata } from '../services/geoIpService.js';

describe('Egress Verification Security Audit Regression Suite', () => {
  const runId = `egress_sec_${Date.now()}`;
  let userA, userB, clientUser;
  let tokenA, tokenB, clientToken;
  let nodeA, nodeB;

  const makeMockSocket = (id, user, node, ip = '127.0.0.1', xff = null) => ({
    id,
    user,
    node,
    handshake: {
      address: ip,
      headers: xff ? { 'x-forwarded-for': xff } : {},
    },
    conn: { remoteAddress: ip },
    join: () => {},
    emit: () => {},
    disconnect: () => {},
  });

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 1) {
      await new Promise((resolve) => mongoose.connection.once('open', resolve));
    }
    [userA, userB, clientUser] = await User.create([
      { name: 'Node User A', email: `${runId}_a@test.io`, password: 'Password123!', role: 'node_participant', isVerified: true, status: 'active' },
      { name: 'Node User B', email: `${runId}_b@test.io`, password: 'Password123!', role: 'node_participant', isVerified: true, status: 'active' },
      { name: 'Client User', email: `${runId}_c@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    ]);
    tokenA = generateToken(userA._id);
    tokenB = generateToken(userB._id);
    clientToken = generateToken(clientUser._id);

    [nodeA, nodeB] = await NodeDevice.create([
      {
        userId: userA._id,
        deviceName: `${runId}_deviceA`,
        deviceId: `${runId}_devA`,
        region: 'UNKNOWN',
        countryCode: 'UNKNOWN',
        countryName: 'Unknown',
        status: 'active',
        bandwidthLimitMB: 2048,
        usedBandwidthMB: 0,
        maxConcurrentTasks: 2,
        currentActiveTasks: 0,
        healthScore: 1,
        lastSeenAt: new Date(),
      },
      {
        userId: userB._id,
        deviceName: `${runId}_deviceB`,
        deviceId: `${runId}_devB`,
        region: 'Germany',
        countryCode: 'DE',
        countryName: 'Germany',
        egressIp: '141.1.***.***',
        egressCountryCode: 'DE',
        egressCountryName: 'Germany',
        egressDetectionMethod: 'backend_http_egress',
        egressDetectedAt: new Date(),
        egressExpiresAt: new Date(Date.now() + 600_000),
        egressVerified: true,
        geoConfidence: 'high',
        geoDetectionMethod: 'geoip_mmdb',
        status: 'active',
        bandwidthLimitMB: 2048,
        usedBandwidthMB: 0,
        maxConcurrentTasks: 2,
        currentActiveTasks: 0,
        healthScore: 1,
        lastSeenAt: new Date(),
      },
    ]);
  });

  afterAll(async () => {
    await NodeDevice.deleteMany({ _id: { $in: [nodeA._id, nodeB._id] } });
    await User.deleteMany({ _id: { $in: [userA._id, userB._id, clientUser._id] } });
  });

  it('rejects untrusted proxy and spoofed X-Forwarded-For chains', () => {
    const spoofedDirect = {
      headers: { 'x-forwarded-for': '8.8.8.8' },
      socket: { remoteAddress: '111.119.187.1' },
    };
    // Direct peer is not in trusted proxy allowlist -> must return real socket IP
    expect(extractClientIp(spoofedDirect, true, ['10.0.0.5'])).toBe('111.119.187.1');
    // Missing allowlist -> fails closed even if trustProxy boolean is true
    expect(extractClientIp(spoofedDirect, true, [])).toBe('111.119.187.1');
    // Trusted proxy forwards real client IP while discarding attacker-injected leftmost header
    const proxied = {
      headers: { 'x-forwarded-for': '8.8.8.8, 141.1.1.1' },
      socket: { remoteAddress: '10.0.0.5' },
    };
    expect(extractClientIp(proxied, true, ['10.0.0.5'])).toBe('141.1.1.1');

    // Trusted proxy CIDR subnet (Render internal proxy hop 100.64.x.x / 10.x.x.x)
    const cidrProxied = {
      headers: { 'x-forwarded-for': '8.8.8.8, 111.119.187.1, 100.64.22.10' },
      socket: { remoteAddress: '10.12.4.8' },
    };
    expect(extractClientIp(cidrProxied, true, ['10.0.0.0/8', '100.64.0.0/10'])).toBe('111.119.187.1');
  });

  it('never allows client-submitted fake IP, fake country, or egressVerified=true over ADB loopback', async () => {
    const res = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Forwarded-For', '8.8.8.8')
      .send({
        observedPublicIp: '8.8.8.8',
        egressIp: '8.8.8.8',
        egressCountry: 'United States',
        countryCode: 'US',
        egressVerified: true,
        networkType: 'wifi',
      });

    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(false);
    expect(res.body.countryCode).toBe('UNKNOWN');

    const freshA = await NodeDevice.findById(nodeA._id).lean();
    expect(freshA.egressVerified).toBe(false);
    expect(freshA.egressCountryCode).toBe('UNKNOWN');
    expect(freshA.countryCode).toBe('UNKNOWN');
    expect(freshA.region).toBe('UNKNOWN');
  });

  it('forbids node A from modifying or inspecting node B egress state', async () => {
    const res = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ nodeId: nodeB._id.toString(), networkType: 'wifi' });
    expect(res.status).toBe(403);

    const resNet = await request(app)
      .post('/api/nodes/network-state')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ nodeId: nodeB._id.toString(), networkType: 'vpn', externalVpnActive: true });
    expect(resNet.status).toBe(403);

    // Ensure node B remained completely unchanged
    const untouchedB = await NodeDevice.findById(nodeB._id).lean();
    expect(untouchedB.egressVerified).toBe(true);
    expect(untouchedB.egressCountryCode).toBe('DE');
  });

  it('separates signaling IP from verified task egress and excludes disconnected/expired/network-changed nodes', async () => {
    // 1. Node A connects Socket.IO with a spoofable public IP, but NO verified HTTP egress
    const sockA = makeMockSocket('sock_sec_a', userA, nodeA, '111.119.187.1');
    await connectNode(sockA, nodeA);

    const dbA = await NodeDevice.findById(nodeA._id).lean();
    expect(dbA.connectionCountryCode).toBe('PK'); // Signaling IP tracked purely for connection info
    expect(dbA.egressVerified).toBe(false); // Never auto-verified by Socket.IO handshake
    expect(dbA.egressCountryCode).toBe('UNKNOWN');
    expect(isAllocationEligible(dbA, 'PK', Date.now())).toBe(false);

    // 2. Node B (verified Germany) connects cleanly -> appears in client availability
    const sockB = makeMockSocket('sock_sec_b', userB, nodeB, '141.1.1.1');
    await connectNode(sockB, nodeB);

    const avail1 = await getRegionAvailability([]);
    expect(avail1.some((c) => c.countryCode === 'DE' && c.available)).toBe(true);
    expect(avail1.some((c) => c.countryCode === 'PK')).toBe(false);

    // 3. Node B switches to VPN / network -> old country DE disappears immediately
    const netRes = await request(app)
      .post('/api/nodes/network-state')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ networkType: 'vpn', externalVpnActive: true, invalidateCountry: false });
    expect(netRes.status).toBe(200);
    expect(netRes.body.egressVerified).toBe(false);
    expect(netRes.body.countryCode).toBe('UNKNOWN');

    const avail2 = await getRegionAvailability([]);
    expect(avail2.some((c) => c.countryCode === 'DE')).toBe(false);

    // 4. Re-seed expired egress on Node B -> must be rejected by freshness, allocation, and availability
    await NodeDevice.findByIdAndUpdate(nodeB._id, {
      egressVerified: true,
      egressCountryCode: 'DE',
      egressCountryName: 'Germany',
      egressDetectionMethod: 'backend_http_egress',
      egressDetectedAt: new Date(Date.now() - 120_000),
      egressExpiresAt: new Date(Date.now() - 1000),
      countryCode: 'DE',
      countryName: 'Germany',
      region: 'Germany',
      externalVpnDetected: false,
    });
    const expiredB = await NodeDevice.findById(nodeB._id).lean();
    expect(isCountryVerificationFresh(expiredB, new Date())).toBe(false);
    expect(isAllocationEligible(expiredB, 'DE', Date.now())).toBe(false);
    const avail3 = await getRegionAvailability([]);
    expect(avail3.some((c) => c.countryCode === 'DE')).toBe(false);

    // 5. Disconnect nodes -> completely excluded from client availability endpoint
    await disconnectNode(sockA, 'test_cleanup');
    await disconnectNode(sockB, 'test_cleanup');
    const availRes = await request(app)
      .get('/api/nodes/availability')
      .set('Authorization', `Bearer ${clientToken}`);
    expect(availRes.status).toBe(200);
    expect(availRes.body.countries.some((c) => ['DE', 'PK'].includes(c.countryCode))).toBe(false);
  });

  it('resolves public direct IP as verified strictly server-side', () => {
    const result = resolveEgressFromRequest({ directIp: '141.1.1.1' });
    expect(result.verified).toBe(true);
    expect(result.countryResolved).toBe(true);
    expect(result.countryCode).toBe('DE');
    expect(result.countryName).toBe('Germany');
    expect(result.method).toBe('backend_http_egress');
    expect(result.geoDetectionMethod).toBe('geoip_mmdb');
  });

  it('invalidates legacy geoip_database ZA nodes across Admin API, Client Availability, and GeoIP reload', async () => {
    const adminUser = await User.create({
      name: 'GeoIP Test Admin',
      email: `${runId}_admin@test.io`,
      password: 'Password123!',
      role: 'admin',
      isVerified: true,
      status: 'active',
    });
    const adminToken = generateToken(adminUser._id);

    try {
      await NodeDevice.findByIdAndUpdate(nodeB._id, {
        $set: {
          region: 'South Africa',
          countryCode: 'ZA',
          countryName: 'South Africa',
          egressVerified: true,
          egressCountryCode: 'ZA',
          egressCountryName: 'South Africa',
          egressDetectionMethod: 'backend_http_egress',
          egressDetectedAt: new Date(),
          egressExpiresAt: new Date(Date.now() + 600_000),
          geoDetectionMethod: 'geoip_database',
          geoProvider: 'geoip-lite',
          geoDatabaseVersion: '',
          geoConfidence: 'high',
          status: 'active',
          lastSeenAt: new Date(),
        },
      });
      const legacyDoc = await NodeDevice.findById(nodeB._id);
      const sock = makeMockSocket(`${runId}_sock_legacy`, userB, legacyDoc, '154.192.0.1');
      await connectNode(sock, legacyDoc);

      // Admin node list must report consistent unverified/unknown effective country rather than stale ZA
      const adminNodesRes = await request(app)
        .get('/api/admin/nodes')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminNodesRes.status).toBe(200);
      expect(adminNodesRes.body.geoipMetadata?.available).toBe(true);
      const listedLegacy = adminNodesRes.body.nodes.find((n) => String(n._id) === String(nodeB._id));
      expect(listedLegacy.egressFresh).toBe(false);
      expect(listedLegacy.effectiveCountryCode).toBe('UNKNOWN');
      expect(listedLegacy.effectiveCountryName).toBe('Unknown');

      // Client availability must exclude legacy geoip_database ZA node
      const availBefore = await request(app)
        .get('/api/nodes/availability')
        .set('Authorization', `Bearer ${clientToken}`);
      expect(availBefore.status).toBe(200);
      expect(availBefore.body.countries.some((c) => c.countryCode === 'ZA')).toBe(false);

      // Seed an un-reconnected persisted legacy geoip_database record and confirm admin reload bulk-invalidates it
      await NodeDevice.findByIdAndUpdate(nodeB._id, {
        $set: {
          region: 'South Africa',
          countryCode: 'ZA',
          countryName: 'South Africa',
          egressVerified: true,
          egressCountryCode: 'ZA',
          egressCountryName: 'South Africa',
          egressDetectionMethod: 'backend_http_egress',
          egressDetectedAt: new Date(),
          egressExpiresAt: new Date(Date.now() + 600_000),
          geoDetectionMethod: 'geoip_database',
          geoProvider: 'geoip-lite',
          geoDatabaseVersion: '',
          geoConfidence: 'high',
        },
      });

      const reloadRes = await request(app)
        .post('/api/admin/nodes/geoip-reload')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(reloadRes.status).toBe(200);
      expect(reloadRes.body.reloaded).toBe(true);
      expect(reloadRes.body.metadata?.versionId).toBe(getGeoIpMetadata().versionId);
      expect(reloadRes.body.invalidatedCount).toBeGreaterThanOrEqual(1);

      const reloadedDoc = await NodeDevice.findById(nodeB._id).lean();
      expect(reloadedDoc.egressVerified).toBe(false);
      expect(reloadedDoc.egressCountryCode).toBe('UNKNOWN');
      expect(reloadedDoc.region).toBe('UNKNOWN');
      expect(reloadedDoc.geoDetectionMethod).toBe('stale_geoip_invalidated');

      await disconnectNode(sock, 'legacy_cleanup');
    } finally {
      await User.deleteOne({ _id: adminUser._id });
    }
  });

  it('closes active ParticipationSession records cleanly even when socket disconnect marks the node inactive before PUT /api/nodes/stop', async () => {
    try {
      const startRes = await request(app)
        .put('/api/nodes/start')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});
      expect(startRes.status).toBe(200);
      expect(startRes.body.session?.status).toBe('active');

      const sock = makeMockSocket(`${runId}_sock_stop_race`, userA, nodeA, '154.192.0.1');
      await connectNode(sock, nodeA);
      // Mobile app disconnects Socket.IO immediately prior to calling PUT /api/nodes/stop
      await disconnectNode(sock, 'client namespace disconnect');

      const stopRes = await request(app)
        .put('/api/nodes/stop')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});
      expect(stopRes.status).toBe(200);
      expect(stopRes.body.session?.status).toBe('stopped');

      const remainingActive = await ParticipationSession.countDocuments({
        deviceId: nodeA._id,
        status: 'active',
      });
      expect(remainingActive).toBe(0);
    } finally {
      await ParticipationSession.deleteMany({ deviceId: nodeA._id });
    }
  });
});

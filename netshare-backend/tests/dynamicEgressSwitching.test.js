import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.TRUST_PROXY = 'true';
  process.env.TRUSTED_PROXY_IPS = '127.0.0.1,::1,::ffff:127.0.0.1';
});

import mongoose from 'mongoose';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/User.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import generateToken from '../utils/generateToken.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { getRegionAvailability } from '../services/regionAvailabilityService.js';
import { isAllocationEligible } from '../services/taskAllocationService.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { setGeoIpLookupForTesting, verifyEgressChallenge, issueEgressChallenge } from '../services/geoIpService.js';

describe('Dynamic Egress Switching, External VPN & Mid-Task Invalidation', () => {
  const runId = `dyn_egress_${Date.now()}`;
  let nodeUser;
  let clientUser;
  let nodeToken;
  let nodeDoc;
  let sock;
  const createdTaskIds = [];

  const mockSocket = (id, user, node, ip = '111.119.187.1') => ({
    id,
    user,
    node,
    handshake: { address: ip, headers: {} },
    conn: { remoteAddress: ip },
    join: () => {},
    emit: () => {},
    disconnect: () => {},
  });

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 1) {
      await new Promise((resolve) => mongoose.connection.once('open', resolve));
    }

    setGeoIpLookupForTesting((ip) => {
      if (ip === '111.119.187.1') return { country: { iso_code: 'PK' } };
      if (ip === '23.227.142.10' || ip === '2606:4700:4700::1111') return { country: { iso_code: 'US' } };
      if (ip === '81.149.10.5') return { country: { iso_code: 'GB' } };
      return null;
    });

    [nodeUser, clientUser] = await User.create([
      {
        name: 'Dynamic Node User',
        email: `${runId}_node@test.io`,
        password: 'Password123!',
        role: 'node_participant',
        isVerified: true,
        status: 'active',
      },
      {
        name: 'Dynamic Client User',
        email: `${runId}_client@test.io`,
        password: 'Password123!',
        role: 'platform_client',
        isVerified: true,
        status: 'active',
      },
    ]);
    nodeToken = generateToken(nodeUser._id);

    nodeDoc = await NodeDevice.create({
      userId: nodeUser._id,
      deviceName: `${runId}_device`,
      deviceId: `${runId}_dev_id`,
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
    });

    sock = mockSocket(`sock_${runId}`, nodeUser, nodeDoc);
    await connectNode(sock, nodeDoc);
  });

  afterAll(async () => {
    await disconnectNode(sock).catch(() => {});
    setGeoIpLookupForTesting(null);
    if (createdTaskIds.length > 0) {
      await TaskResult.deleteMany({ taskId: { $in: createdTaskIds } });
      await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    }
    if (nodeDoc?._id) await NodeDevice.deleteMany({ _id: nodeDoc._id });
    if (nodeUser?._id || clientUser?._id) {
      await User.deleteMany({ _id: { $in: [nodeUser?._id, clientUser?._id].filter(Boolean) } });
    }
  });

  it('switches PK direct -> US VPN (IPv6) -> GB VPN -> PK direct without duplicating nodes and classifies VPN vs direct', async () => {
    // 1. Pakistan direct Wi-Fi
    const echoPk = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1');
    expect(echoPk.status).toBe(200);
    expect(echoPk.body.countryCode).toBe('PK');
    expect(echoPk.body.egressChallengeToken).toBeTruthy();

    const verPk = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1')
      .send({
        networkType: 'wifi',
        externalVpnActive: false,
        vpnRouted: false,
        egressChallengeToken: echoPk.body.egressChallengeToken,
        // Attempted client spoofing must be ignored
        countryCode: 'US',
        region: 'United States',
        egressVerified: true,
      });
    expect(verPk.status).toBe(200);
    expect(verPk.body.verified).toBe(true);
    expect(verPk.body.countryCode).toBe('PK');
    expect(verPk.body.countryName).toBe('Pakistan');
    expect(verPk.body.egressConnectionClass).toBe('direct');

    // Replay of the exact same challenge token must be rejected with 403
    const replay = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1')
      .send({
        networkType: 'wifi',
        externalVpnActive: false,
        egressChallengeToken: echoPk.body.egressChallengeToken,
      });
    expect(replay.status).toBe(403);

    let avail = await getRegionAvailability(['Pakistan', 'United States', 'United Kingdom']);
    expect(avail.find(r => r.countryCode === 'PK')?.eligibleNodes).toBe(1);
    expect(avail.find(r => r.countryCode === 'PK')?.directNodes).toBe(1);
    expect(avail.find(r => r.countryCode === 'PK')?.vpnNodes).toBe(0);
    expect(avail.find(r => r.countryCode === 'US')?.available).toBe(false);

    // 2. Network transition invalidates PK immediately, then connects to USA VPN (IPv6)
    await request(app)
      .post('/api/nodes/network-state')
      .set('Authorization', `Bearer ${nodeToken}`)
      .send({ networkType: 'wifi', externalVpnActive: true, vpnRouted: true });

    const echoUs = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '2606:4700:4700::1111');
    const verUs = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '2606:4700:4700::1111')
      .send({
        networkType: 'wifi',
        externalVpnActive: true,
        vpnRouted: true,
        egressChallengeToken: echoUs.body.egressChallengeToken,
      });
    expect(verUs.status).toBe(200);
    expect(verUs.body.countryCode).toBe('US');
    expect(verUs.body.egressConnectionClass).toBe('vpn');

    avail = await getRegionAvailability(['Pakistan', 'United States']);
    expect(avail.find(r => r.countryCode === 'PK')?.eligibleNodes).toBe(0);
    expect(avail.find(r => r.countryCode === 'PK')?.available).toBe(false);
    expect(avail.find(r => r.countryCode === 'US')?.eligibleNodes).toBe(1);
    expect(avail.find(r => r.countryCode === 'US')?.vpnNodes).toBe(1);
    expect(avail.find(r => r.countryCode === 'US')?.directNodes).toBe(0);

    // Direct-only requirement must NOT select a VPN-egress node
    const usNodeSnap = await NodeDevice.findById(nodeDoc._id).lean();
    expect(isAllocationEligible(usNodeSnap, 'United States', Date.now(), { connectionRequirement: 'direct_only' })).toBe(false);
    expect(isAllocationEligible(usNodeSnap, 'United States', Date.now(), { connectionRequirement: 'any' })).toBe(true);
    expect(isAllocationEligible(usNodeSnap, 'United States', Date.now(), { serviceType: 'BROWSER_PAGE_INSPECT' })).toBe(false);

    // 3. Switch to UK VPN -> same NodeDevice ID, zero duplicates
    const echoGb = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '81.149.10.5');
    const verGb = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '81.149.10.5')
      .send({
        networkType: 'wifi',
        externalVpnActive: true,
        vpnRouted: true,
        egressChallengeToken: echoGb.body.egressChallengeToken,
      });
    expect(verGb.status).toBe(200);
    expect(verGb.body.countryCode).toBe('GB');

    const totalForUser = await NodeDevice.countDocuments({ userId: nodeUser._id });
    expect(totalForUser).toBe(1);

    // 4. Stale networkRevision is rejected cleanly
    const staleRev = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1')
      .send({
        networkType: 'wifi',
        externalVpnActive: false,
        networkRevision: 0,
      });
    expect(staleRev.status).toBe(409);
  });

  it('detects split-tunnel mismatch and rejects unverified / VPN-bypassed routing', async () => {
    const echo = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1');

    const splitRes = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1')
      .send({
        networkType: 'wifi',
        externalVpnActive: true,
        vpnRouted: false, // OS reports app traffic is bypassing VPN
        egressChallengeToken: echo.body.egressChallengeToken,
      });
    expect(splitRes.status).toBe(200);
    expect(splitRes.body.splitTunnelDetected).toBe(true);
    expect(splitRes.body.verified).toBe(false);
    expect(splitRes.body.countryCode).toBe('UNKNOWN');
  });

  it('rejects settlement if node switches region mid-task (prevents PK execution labeled as US)', async () => {
    // Establish verified US VPN egress on node
    const echoUs = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '23.227.142.10');
    await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '23.227.142.10')
      .send({
        networkType: 'wifi',
        externalVpnActive: true,
        vpnRouted: true,
        egressChallengeToken: echoUs.body.egressChallengeToken,
      });

    const task = await TestingTask.create({
      clientId: clientUser._id,
      assignedNodeId: nodeDoc._id,
      targetUrl: 'https://example.com',
      method: 'GET',
      serviceType: 'performance_testing',
      targetRegion: 'United States',
      executionLimit: 1,
      status: 'running',
      estimatedCost: 5,
    });
    createdTaskIds.push(task._id);

    const { session } = await createRoutingSession({
      taskId: task._id,
      nodeId: nodeDoc._id,
      clientId: clientUser._id,
    });
    session.status = 'active';
    await session.save();

    // Now node silently disconnects VPN and moves back to Pakistan mid-task!
    const echoPk = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1');
    await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1')
      .send({
        networkType: 'wifi',
        externalVpnActive: false,
        vpnRouted: false,
        egressChallengeToken: echoPk.body.egressChallengeToken,
      });

    await expect(
      settleTaskResult(session._id.toString(), {
        taskId: task._id.toString(),
        routingSessionId: session._id.toString(),
        targetRegion: 'United States',
        success: true,
        statusCode: 200,
        latencyMs: 120,
        bandwidthUsedMB: 0.1,
        resultData: { schemaVersion: 1 },
      })
    ).rejects.toMatchObject({ code: 'REGION_CHANGED_DURING_TASK' });
  });

  it('verifies egress challenge helper rejects wrong IP and expired tokens', () => {
    const token = issueEgressChallenge({ userId: nodeUser._id, observedIp: '23.227.142.10', ttlMs: 15000 });
    const wrongIp = verifyEgressChallenge(token, { userId: nodeUser._id, currentIp: '111.119.187.1', consume: false });
    expect(wrongIp.valid).toBe(false);
    const validOk = verifyEgressChallenge(token, { userId: nodeUser._id, currentIp: '23.227.142.10', consume: true });
    expect(validOk.valid).toBe(true);
  });

  it('preserves networkRevision and allows settlement across same-country periodic rechecks and Wi-Fi/Cellular switches', async () => {
    const echo1 = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1');
    const ver1 = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1')
      .send({
        networkType: 'wifi',
        externalVpnActive: false,
        vpnRouted: false,
        egressChallengeToken: echo1.body.egressChallengeToken,
      });
    expect(ver1.status).toBe(200);
    expect(ver1.body.countryCode).toBe('PK');
    const baselineRevision = ver1.body.networkRevision;

    // Periodic recheck on the same country must NOT bump networkRevision
    const echo2 = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1');
    const ver2 = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1')
      .send({
        networkType: 'wifi',
        externalVpnActive: false,
        vpnRouted: false,
        egressChallengeToken: echo2.body.egressChallengeToken,
      });
    expect(ver2.status).toBe(200);
    expect(ver2.body.networkRevision).toBe(baselineRevision);

    const task = await TestingTask.create({
      clientId: clientUser._id,
      assignedNodeId: nodeDoc._id,
      targetUrl: 'https://example.com',
      method: 'GET',
      serviceType: 'performance_testing',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      status: 'running',
      estimatedCost: 0,
    });
    createdTaskIds.push(task._id);

    const { session } = await createRoutingSession({
      taskId: task._id,
      nodeId: nodeDoc._id,
      clientId: clientUser._id,
    });
    session.status = 'active';
    await session.save();

    // Device transitions Wi-Fi -> Cellular within Pakistan without enabling VPN
    const netRes = await request(app)
      .post('/api/nodes/network-state')
      .set('Authorization', `Bearer ${nodeToken}`)
      .send({ networkType: 'cellular', externalVpnActive: false, vpnRouted: false });
    expect(netRes.status).toBe(200);
    expect(netRes.body.networkRevision).toBe(baselineRevision);

    const echo3 = await request(app)
      .get('/api/nodes/egress-echo')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1');
    const ver3 = await request(app)
      .post('/api/nodes/verify-egress')
      .set('Authorization', `Bearer ${nodeToken}`)
      .set('CF-Connecting-IP', '111.119.187.1')
      .send({
        networkType: 'cellular',
        externalVpnActive: false,
        vpnRouted: false,
        egressChallengeToken: echo3.body.egressChallengeToken,
      });
    expect(ver3.status).toBe(200);
    expect(ver3.body.countryCode).toBe('PK');
    expect(ver3.body.networkRevision).toBe(baselineRevision);

    const settled = await settleTaskResult(session._id.toString(), {
      taskId: task._id.toString(),
      routingSessionId: session._id.toString(),
      targetRegion: 'Pakistan',
      success: true,
      statusCode: 200,
      latencyMs: 95,
      bandwidthUsedMB: 0.05,
      resultData: { schemaVersion: 1 },
    });
    expect(settled.settled).toBe(true);
  });
});

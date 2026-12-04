import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';

import { app } from '../server.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import RoutingSession from '../models/RoutingSession.js';
import TaskSession from '../models/TaskSession.js';
import TaskResult from '../models/TaskResult.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import CreditTransaction from '../models/CreditTransaction.js';
import generateToken from '../utils/generateToken.js';
import { buildIceConfig } from '../config/env.js';
import { getGeoIpMetadata } from '../services/geoIpService.js';
import { getMemoryQueue } from '../services/taskQueueService.js';
import { connectNode, disconnectNode, isNodeConnected } from '../services/socketService.js';
import { rankEligibleNodes } from '../services/taskAllocationService.js';
import { claimTaskOnNode } from '../services/allocationClaimService.js';
import { deductCredits } from '../services/walletService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import {
  createPeer,
  createOffer,
  setRemoteOffer,
  setRemoteAnswer,
  addRemoteIceCandidate,
  sendMessage,
  closePeer,
  closeAllPeers,
  getPeerDiagnostics,
} from '../services/webrtcPeerService.js';
import {
  startAndroidSecureRouting,
  acceptAndroidSecureAnswer,
  acceptAndroidSecureIceCandidate,
  handleSecureRouteClose,
  settleTaskResult,
} from '../services/secureTaskRoutingService.js';
import { handleClose } from '../services/webrtcSignalingService.js';

const runId = `webrtc_sig_${Date.now()}`;
let clientUser;
let nodeUser;
let otherUser;
let verifiedPkNode;
const createdTaskIds = [];
const activeMockSockets = [];

const makeMockSocket = (id, { user = null, node = null, ip = '154.192.0.1' } = {}) => {
  const emitted = {};
  return {
    id,
    user,
    node,
    handshake: { address: ip, headers: {} },
    conn: { remoteAddress: ip },
    joinedRooms: [],
    join(room) { this.joinedRooms.push(room); },
    emit(event, payload) {
      if (!emitted[event]) emitted[event] = [];
      emitted[event].push(payload);
    },
    disconnect() {},
    _emitted: emitted,
  };
};

const makeMockIo = () => {
  const roomEvents = [];
  return {
    to(room) {
      return {
        emit(event, payload) {
          roomEvents.push({ room, event, payload });
        },
      };
    },
    _roomEvents: roomEvents,
  };
};

const makeMockPeerConnection = ({ sdpAnswer = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n', sdpDelayMs = 0 } = {}) => {
  const events = [];
  let remoteDescApplied = false;
  let lastCreatedDc = null;
  return {
    events,
    get lastDc() { return lastCreatedDc; },
    connectionState: 'new',
    iceConnectionState: 'new',
    onconnectionstatechange: null,
    oniceconnectionstatechange: null,
    onicecandidate: null,
    ondatachannel: null,
    createDataChannel(label) {
      lastCreatedDc = {
        label,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send() {},
        close() {
          events.push('dc.close');
          this.onclose?.();
        },
      };
      return lastCreatedDc;
    },
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' }; },
    async createAnswer() { return { type: 'answer', sdp: sdpAnswer }; },
    async setLocalDescription() {},
    async setRemoteDescription(desc) {
      if (sdpDelayMs > 0) await new Promise((r) => setTimeout(r, sdpDelayMs));
      remoteDescApplied = true;
      events.push(`setRemoteDescription:${desc.type}`);
    },
    async addIceCandidate(cand) {
      if (!remoteDescApplied) {
        throw new Error('remote candidate without remote description');
      }
      events.push(`addIceCandidate:${cand.candidate}`);
    },
    close() { events.push('pc.close'); },
    restartIce() { throw new Error('restartIce must never be called'); },
  };
};

const createReservedTask = async ({ targetRegion = 'PK' } = {}) => {
  const [task] = await TestingTask.create([{
    clientId: clientUser._id,
    targetUrl: 'https://example.com/public',
    method: 'GET',
    serviceType: 'performance_testing',
    targetRegion,
    executionLimit: 1,
    estimatedCost: 10,
    status: 'pending',
  }]);
  createdTaskIds.push(task._id);
  await runTransaction((session) => deductCredits({
    userId: clientUser._id,
    taskId: task._id,
    amount: 10,
    description: 'WebRTC signaling regression debit',
    idempotencyKey: `task-submission:${task._id}`,
    session,
  }));
  return task;
};

beforeAll(async () => {
  if (mongoose.connection.readyState !== 1) {
    await new Promise((resolve) => mongoose.connection.once('open', resolve));
  }
  for (const model of [User, Wallet, NodeDevice, TestingTask, RoutingSession, TaskSession, TaskResult, CreditTransaction]) {
    await model.init();
  }

  [clientUser, nodeUser, otherUser] = await User.create([
    { name: 'WebRTC Client', email: `${runId}_client@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    { name: 'WebRTC Node', email: `${runId}_node@test.io`, password: 'Password123!', role: 'node_participant', isVerified: true, status: 'active' },
    { name: 'WebRTC Other', email: `${runId}_other@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
  ]);

  await Wallet.create([
    { userId: clientUser._id, balance: 1000, spentCredits: 0, earnedCredits: 0 },
    { userId: nodeUser._id, balance: 0, spentCredits: 0, earnedCredits: 0, withdrawableCredits: 0 },
    { userId: otherUser._id, balance: 1000, spentCredits: 0, earnedCredits: 0 },
  ]);

  const activeVersion = getGeoIpMetadata()?.versionId || '';
  verifiedPkNode = await NodeDevice.create({
    userId: nodeUser._id,
    deviceName: `${runId}_oppo`,
    region: 'Pakistan',
    countryCode: 'PK',
    countryName: 'Pakistan',
    egressIp: '154.192.***.***',
    egressCountryCode: 'PK',
    egressCountryName: 'Pakistan',
    egressDetectionMethod: 'backend_http_egress',
    egressDetectedAt: new Date(),
    egressExpiresAt: new Date(Date.now() + 600_000),
    egressVerified: true,
    geoConfidence: 'high',
    geoDetectionMethod: 'geoip_mmdb',
    geoProvider: 'DB-IP Country Lite',
    geoDatabaseVersion: activeVersion,
    status: 'active',
    bandwidthLimitMB: 2048,
    usedBandwidthMB: 0,
    maxConcurrentTasks: 2,
    currentActiveTasks: 0,
    healthScore: 1,
    lastSeenAt: new Date(),
  });
});

afterEach(async () => {
  closeAllPeers();
  for (const sock of activeMockSockets.splice(0)) {
    await disconnectNode(sock, 'test_cleanup').catch(() => {});
  }
  await NodeDevice.updateOne(
    { _id: verifiedPkNode._id },
    {
      $set: {
        status: 'active',
        region: 'Pakistan',
        countryCode: 'PK',
        countryName: 'Pakistan',
        egressCountryCode: 'PK',
        egressCountryName: 'Pakistan',
        egressDetectionMethod: 'backend_http_egress',
        egressDetectedAt: new Date(),
        egressExpiresAt: new Date(Date.now() + 600_000),
        egressVerified: true,
        geoConfidence: 'high',
        geoDetectionMethod: 'geoip_mmdb',
        geoProvider: 'DB-IP Country Lite',
        geoDatabaseVersion: getGeoIpMetadata()?.versionId || '',
        currentActiveTasks: 0,
        lastSeenAt: new Date(),
        connectionIp: '',
        connectionDetectedAt: null,
      },
    }
  );
});

afterAll(async () => {
  closeAllPeers();
  if (createdTaskIds.length > 0) {
    await TaskResult.deleteMany({ taskId: { $in: createdTaskIds } });
    await TaskSession.deleteMany({ taskId: { $in: createdTaskIds } });
    await RoutingSession.deleteMany({ taskId: { $in: createdTaskIds } });
    await BandwidthUsage.deleteMany({ taskId: { $in: createdTaskIds } });
    await CreditTransaction.deleteMany({ taskId: { $in: createdTaskIds } });
    await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
  }
  const userIds = [clientUser?._id, nodeUser?._id, otherUser?._id].filter(Boolean);
  await NodeDevice.deleteMany({ userId: { $in: userIds } });
  await Wallet.deleteMany({ userId: { $in: userIds } });
  await User.deleteMany({ _id: { $in: userIds } });
});

describe('1. Backend early ICE candidate buffering', () => {
  it('buffers early candidates before setRemoteDescription, flushes in FIFO order, and applies late candidates directly', async () => {
    const id = `${runId}_buf_order`;
    const pc = makeMockPeerConnection({ sdpDelayMs: 40 });
    createPeer(id, {}, { peerConnection: pc });
    await createOffer(id);

    const cand1 = 'candidate:1 1 UDP 2122252543 192.0.2.10 50001 typ host';
    const cand2 = 'candidate:2 1 UDP 1685987071 198.51.100.2 50002 typ srflx';
    const cand3 = 'candidate:3 1 UDP 2122252544 192.0.2.10 50003 typ host';

    // Arrive before setRemoteAnswer starts
    expect(await addRemoteIceCandidate(id, cand1, '0')).toEqual({ accepted: true, queued: true });
    expect(await addRemoteIceCandidate(id, cand2, '0')).toEqual({ accepted: true, queued: true });
    expect(getPeerDiagnostics(id).pendingRemoteCandidates).toBe(2);

    // Start async setRemoteAnswer and send cand3 while remote SDP is in-flight
    const answerPromise = setRemoteAnswer(id, 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n');
    expect(await addRemoteIceCandidate(id, cand3, '0')).toEqual({ accepted: true, queued: true });
    await answerPromise;

    expect(getPeerDiagnostics(id).remoteDescriptionSet).toBe(true);
    expect(getPeerDiagnostics(id).pendingRemoteCandidates).toBe(0);

    // Arrives after remote SDP applied -> applied immediately
    const cand4 = 'candidate:4 1 UDP 1685987072 203.0.113.5 50004 typ relay';
    expect(await addRemoteIceCandidate(id, cand4, '0')).toEqual({ accepted: true, queued: false });

    expect(pc.events).toEqual([
      'setRemoteDescription:answer',
      `addIceCandidate:${cand1}`,
      `addIceCandidate:${cand2}`,
      `addIceCandidate:${cand3}`,
      `addIceCandidate:${cand4}`,
    ]);
  });

  it('rejects malformed, session-mismatched, and excess candidates beyond buffer limit and clears queue on close', async () => {
    const id = `${runId}_buf_limits`;
    const pc = makeMockPeerConnection();
    createPeer(id, {}, { peerConnection: pc });

    expect(await addRemoteIceCandidate(id, '', '0')).toMatchObject({ accepted: false, reason: 'malformed_candidate' });
    expect(await addRemoteIceCandidate(id, 'not-a-valid-candidate', '0')).toMatchObject({ accepted: false, reason: 'malformed_candidate' });
    expect(await addRemoteIceCandidate(id, 'candidate:1 1 UDP 1 192.0.2.1 5000 typ host', 'toolongmid')).toMatchObject({ accepted: false, reason: 'malformed_mid' });
    expect(await addRemoteIceCandidate(id, {
      routingSessionId: 'other-session-id',
      candidate: 'candidate:1 1 UDP 1 192.0.2.1 5000 typ host',
    })).toMatchObject({ accepted: false, reason: 'session_mismatch' });

    for (let i = 0; i < 64; i += 1) {
      const res = await addRemoteIceCandidate(id, `candidate:${i} 1 UDP 1 192.0.2.1 ${5000 + i} typ host`, '0');
      expect(res).toEqual({ accepted: true, queued: true });
    }
    const overflow = await addRemoteIceCandidate(id, 'candidate:65 1 UDP 1 192.0.2.1 6000 typ host', '0');
    expect(overflow).toEqual({ accepted: false, queued: false, reason: 'buffer_full' });
    expect(getPeerDiagnostics(id).pendingRemoteCandidates).toBe(64);

    // Queue clears cleanly on responder failure/close
    closePeer(id, 'test_clear');
    expect(getPeerDiagnostics(id)).toBeNull();
    expect(await addRemoteIceCandidate(id, 'candidate:66 1 UDP 1 192.0.2.1 6001 typ host', '0')).toEqual({
      accepted: false,
      queued: false,
      reason: 'peer_unavailable',
    });

    // Responder path also flushes buffered candidates after setRemoteOffer
    const respId = `${runId}_resp_buf`;
    const respPc = makeMockPeerConnection();
    createPeer(respId, {}, { peerConnection: respPc });
    await addRemoteIceCandidate(respId, 'candidate:99 1 UDP 1 192.0.2.99 5099 typ host', '0');
    await setRemoteOffer(respId, 'v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n');
    expect(respPc.events).toEqual([
      'setRemoteDescription:offer',
      'addIceCandidate:candidate:99 1 UDP 1 192.0.2.99 5099 typ host',
    ]);
  });
});

describe('2. ICE failure and timeout lifecycle', () => {
  it('invokes exactly one terminal error callback on ICE_TIMEOUT without restartIce or spurious onClose', async () => {
    const id = `${runId}_timeout_once`;
    const pc = makeMockPeerConnection();
    const errors = [];
    const closes = [];

    createPeer(
      id,
      {
        onError: (err) => errors.push(err),
        onClose: (ev) => closes.push(ev),
      },
      { peerConnection: pc, iceConnectionTimeoutMs: 35 }
    );

    await createOffer(id);
    await addRemoteIceCandidate(id, 'candidate:1 1 UDP 1 192.0.2.1 5100 typ host', '0');
    expect(getPeerDiagnostics(id).pendingRemoteCandidates).toBe(1);

    await new Promise((r) => setTimeout(r, 90));

    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('ICE_TIMEOUT');
    expect(closes).toHaveLength(0);
    expect(getPeerDiagnostics(id)).toBeNull();

    // Subsequent ICE failed state events after timeout must not re-fire
    pc.iceConnectionState = 'failed';
    pc.oniceconnectionstatechange?.();
    pc.connectionState = 'failed';
    pc.onconnectionstatechange?.();
    expect(errors).toHaveLength(1);
  });

  it('invokes exactly one terminal failure when both iceConnectionState and connectionState report failed', async () => {
    const id = `${runId}_dual_fail`;
    const pc = makeMockPeerConnection();
    const errors = [];
    const closes = [];

    createPeer(
      id,
      {
        onError: (err) => errors.push(err),
        onClose: (ev) => closes.push(ev),
      },
      { peerConnection: pc, iceConnectionTimeoutMs: 5000 }
    );
    await createOffer(id);

    pc.iceConnectionState = 'failed';
    pc.oniceconnectionstatechange?.();
    pc.connectionState = 'failed';
    pc.onconnectionstatechange?.();

    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('ICE_FAILED');
    expect(closes).toHaveLength(0);
    expect(getPeerDiagnostics(id)).toBeNull();
  });
});

describe('3. webrtc:close lifecycle and capacity release', () => {
  it('releases assigned task and node capacity on node webrtc:close, ignores duplicates, and preserves settled tasks', async () => {
    // (a) Node disconnect via webrtc:close
    const task1 = await createReservedTask({ targetRegion: 'PK' });
    const claim1 = await claimTaskOnNode(task1._id, verifiedPkNode._id, 'PK');
    expect(claim1).not.toBeNull();
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(1);

    const emittedToNode = [];
    const { routingSessionId: routeId1, authToken: token1 } = await startAndroidSecureRouting({
      taskId: task1._id,
      clientId: clientUser._id,
      nodeId: verifiedPkNode._id,
      emitToNode: (event, payload) => emittedToNode.push({ event, payload }),
    });

    const nodeSocket = makeMockSocket(`${runId}_sock_node`, { node: verifiedPkNode });
    const clientSocket = makeMockSocket(`${runId}_sock_client`, { user: clientUser });
    const outsiderSocket = makeMockSocket(`${runId}_sock_outsider`, { user: otherUser });
    const io = makeMockIo();

    // Unauthorized caller rejected
    await handleClose(io, outsiderSocket, { routingSessionId: routeId1, authToken: token1, reason: 'hijack' });
    expect(outsiderSocket._emitted['webrtc:error']?.[0]?.code).toBe('BINDING_MISMATCH');
    expect((await TestingTask.findById(task1._id)).status).toBe('assigned');

    // Authorized node closes route
    await handleClose(io, nodeSocket, { routingSessionId: routeId1, authToken: token1, reason: 'PeerConnectionStateFailed' });
    expect((await TestingTask.findById(task1._id)).status).toBe('failed');
    expect((await RoutingSession.findById(routeId1)).status).toBe('failed');
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(0);
    expect(getPeerDiagnostics(routeId1)).toBeNull();
    expect(emittedToNode.some((e) => e.event === 'secure_route:error')).toBe(true);

    // Duplicate close must be idempotent and never decrement capacity below 0
    await handleClose(io, nodeSocket, { routingSessionId: routeId1, authToken: token1, reason: 'duplicate' });
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(0);

    // (b) Client disconnect via webrtc:close
    const task2 = await createReservedTask({ targetRegion: 'Pakistan' });
    await claimTaskOnNode(task2._id, verifiedPkNode._id, 'Pakistan');
    const { routingSessionId: routeId2, authToken: token2 } = await startAndroidSecureRouting({
      taskId: task2._id,
      clientId: clientUser._id,
      nodeId: verifiedPkNode._id,
      emitToNode: () => {},
    });
    await handleClose(io, clientSocket, { routingSessionId: routeId2, authToken: token2, reason: 'client_aborted' });
    expect((await TestingTask.findById(task2._id)).status).toBe('failed');
    expect((await RoutingSession.findById(routeId2)).closeReason).toBe('client_disconnected');
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(0);

    // (c) Settled/completed task MUST NOT be failed or decremented by late webrtc:close
    const task3 = await createReservedTask({ targetRegion: 'PK' });
    await claimTaskOnNode(task3._id, verifiedPkNode._id, 'PK');
    const { routingSessionId: routeId3, authToken: token3 } = await startAndroidSecureRouting({
      taskId: task3._id,
      clientId: clientUser._id,
      nodeId: verifiedPkNode._id,
      emitToNode: () => {},
    });
    await TestingTask.updateOne({ _id: task3._id }, { $set: { status: 'running' } });
    await RoutingSession.updateOne({ _id: routeId3 }, { $set: { status: 'active' } });
    await settleTaskResult(routeId3, {
      contractVersion: 1,
      serviceType: 'performance_testing',
      taskId: String(task3._id),
      routingSessionId: routeId3,
      nodeId: String(verifiedPkNode._id),
      executedAt: new Date().toISOString(),
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 55,
      bandwidthUsedMB: 0.02,
      uploadBandwidthMB: 0.01,
      packetLoss: null,
      resultData: { schemaVersion: 1, executions: [] },
    });

    expect((await TestingTask.findById(task3._id)).status).toBe('settled');
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(0);

    await handleClose(io, nodeSocket, { routingSessionId: routeId3, authToken: token3, reason: 'late_close_after_settle' });
    expect((await TestingTask.findById(task3._id)).status).toBe('settled');
    expect((await RoutingSession.findById(routeId3)).status).toBe('completed');
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(0);

    // (d) Direct DataChannel/close helper releases once
    const task4 = await createReservedTask({ targetRegion: 'PK' });
    await claimTaskOnNode(task4._id, verifiedPkNode._id, 'PK');
    const { routingSessionId: routeId4 } = await startAndroidSecureRouting({
      taskId: task4._id,
      clientId: clientUser._id,
      nodeId: verifiedPkNode._id,
      emitToNode: () => {},
    });
    await handleSecureRouteClose({ routingSessionId: routeId4, closeReason: 'datachannel_closed' });
    expect((await TestingTask.findById(task4._id)).status).toBe('failed');
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(0);
  });
});

describe('4. Country normalization and egress verification during task claiming', () => {
  it('ranks and claims a verified Pakistani node when task targets PK or Pakistan', async () => {
    const sock = makeMockSocket(`${runId}_pk_rank`, { user: nodeUser, node: verifiedPkNode });
    activeMockSockets.push(sock);
    await connectNode(sock, verifiedPkNode);

    const rankedPk = await rankEligibleNodes('PK');
    expect(rankedPk.nodes.some((n) => String(n._id) === String(verifiedPkNode._id))).toBe(true);

    const task = await createReservedTask({ targetRegion: 'PK' });
    const claimed = await claimTaskOnNode(task._id, verifiedPkNode._id, 'PK');
    expect(claimed).not.toBeNull();
    expect(String(claimed.node._id)).toBe(String(verifiedPkNode._id));
    expect(claimed.task.status).toBe('assigned');
  });

  it('rejects expired, unverified connected, legacy geoip-lite, low-confidence, stale DB version, and wrong-country nodes', async () => {
    const invalidCases = [
      { egressExpiresAt: new Date(Date.now() - 60_000) },
      { egressVerified: false, connectionIp: '154.192.***.***', connectionDetectedAt: new Date() },
      { geoDetectionMethod: 'geoip_database', geoProvider: 'geoip-lite' },
      { geoConfidence: 'low' },
      { geoDatabaseVersion: 'DBIP-Country-Lite:1999-01-01T00:00:00.000Z' },
      { region: 'Germany', countryCode: 'DE', countryName: 'Germany', egressCountryCode: 'DE', egressCountryName: 'Germany' },
    ];

    for (const patch of invalidCases) {
      await NodeDevice.updateOne({ _id: verifiedPkNode._id }, { $set: patch });
      const task = await createReservedTask({ targetRegion: 'PK' });
      const claimed = await claimTaskOnNode(task._id, verifiedPkNode._id, 'PK');
      expect(claimed).toBeNull();
      expect((await TestingTask.findById(task._id)).status).toBe('pending');
      expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(0);

      // Restore valid PK baseline before next case
      await NodeDevice.updateOne({ _id: verifiedPkNode._id }, {
        $set: {
          region: 'Pakistan',
          countryCode: 'PK',
          countryName: 'Pakistan',
          egressCountryCode: 'PK',
          egressCountryName: 'Pakistan',
          egressVerified: true,
          egressDetectionMethod: 'backend_http_egress',
          egressDetectedAt: new Date(),
          egressExpiresAt: new Date(Date.now() + 600_000),
          geoConfidence: 'high',
          geoDetectionMethod: 'geoip_mmdb',
          geoProvider: 'DB-IP Country Lite',
          geoDatabaseVersion: getGeoIpMetadata()?.versionId || '',
          connectionIp: '',
          connectionDetectedAt: null,
        },
      });
    }
  });
});

describe('5. TURN configuration parsing and node-datachannel credential handling', () => {
  it('supports single TURN URI, multiple comma-separated URIs, turns:, and special characters safely without leaking secrets', () => {
    const single = buildIceConfig({
      NODE_ENV: 'production',
      WEBRTC_STUN_URLS: 'stun:stun.example.com:3478',
      WEBRTC_TURN_URL: 'turn:turn1.example.com:3478',
      WEBRTC_TURN_USERNAME: 'u1',
      WEBRTC_TURN_CREDENTIAL: 'p1',
    });
    expect(single.iceServersW3C[1]).toEqual({
      urls: 'turn:turn1.example.com:3478',
      username: 'u1',
      credential: 'p1',
    });
    expect(single.backendNativeIceServers[1]).toEqual({
      hostname: 'turn1.example.com',
      port: 3478,
      username: 'u1',
      password: 'p1',
      relayType: 'TurnUdp',
    });
    expect(single.turnCapabilities.backendUdpTurnSupported).toBe(true);

    const multi = buildIceConfig({
      NODE_ENV: 'production',
      WEBRTC_STUN_URLS: 'stun:stun.example.com:3478',
      WEBRTC_TURN_URL: 'turn:udp.example.com:3478?transport=udp, turns:tls.example.com:5349',
      WEBRTC_TURN_USERNAME: '1735:user@realm',
      WEBRTC_TURN_CREDENTIAL: 'sec:ret@+=/1',
    });
    expect(multi.iceServersW3C[1].urls).toEqual([
      'turn:udp.example.com:3478?transport=udp',
      'turns:tls.example.com:5349',
    ]);
    expect(multi.backendNativeIceServers).toEqual([
      'stun:stun.example.com:3478',
      {
        hostname: 'udp.example.com',
        port: 3478,
        username: '1735:user@realm',
        password: 'sec:ret@+=/1',
        relayType: 'TurnUdp',
      },
    ]);
    expect(multi.turnCapabilities).toMatchObject({
      configured: true,
      totalTurnUrls: 2,
      udpTurnUrls: 1,
      tcpTlsTurnUrls: 1,
      backendUdpTurnSupported: true,
      backendTcpTlsSupported: false,
    });

    // Structured native IceServer config accepts special characters in real node-datachannel peer
    const peerId = `${runId}_special_creds`;
    createPeer(peerId, {}, { backendNativeIceServers: multi.backendNativeIceServers });
    expect(getPeerDiagnostics(peerId).state).toBe('created');
    closePeer(peerId, 'test_done');

    const turnsOnly = buildIceConfig({
      NODE_ENV: 'production',
      WEBRTC_STUN_URLS: 'stun:stun.example.com:3478',
      WEBRTC_TURN_URL: 'turns:tls.example.com:5349',
      WEBRTC_TURN_USERNAME: 'u_tls',
      WEBRTC_TURN_CREDENTIAL: 'c_tls',
    });
    expect(turnsOnly.turnCapabilities.backendUdpTurnSupported).toBe(false);
    expect(turnsOnly.turnCapabilities.backendTcpTlsSupported).toBe(false);
    expect(JSON.stringify(turnsOnly.turnCapabilities)).not.toContain('u_tls');
    expect(JSON.stringify(turnsOnly.turnCapabilities)).not.toContain('c_tls');
  });

  it('rejects invalid TURN URIs, incomplete credentials, and control characters without exposing credentials', () => {
    const secretUser = 'secretUserValue99';
    const secretPass = 'secretPassValue88';

    const badConfigs = [
      { WEBRTC_TURN_URL: 'http://not-turn.example.com:3478', WEBRTC_TURN_USERNAME: secretUser, WEBRTC_TURN_CREDENTIAL: secretPass },
      { WEBRTC_TURN_URL: 'turn:user:pass@turn.example.com:3478', WEBRTC_TURN_USERNAME: secretUser, WEBRTC_TURN_CREDENTIAL: secretPass },
      { WEBRTC_TURN_URL: 'turn:turn.example.com:99999', WEBRTC_TURN_USERNAME: secretUser, WEBRTC_TURN_CREDENTIAL: secretPass },
      { WEBRTC_TURN_URL: 'turns:turn.example.com:5349?transport=udp', WEBRTC_TURN_USERNAME: secretUser, WEBRTC_TURN_CREDENTIAL: secretPass },
      { WEBRTC_TURN_URL: 'turn:turn.example.com:3478?foo=bar', WEBRTC_TURN_USERNAME: secretUser, WEBRTC_TURN_CREDENTIAL: secretPass },
      { WEBRTC_TURN_URL: 'turn:turn.example.com:3478', WEBRTC_TURN_USERNAME: secretUser },
      { WEBRTC_TURN_URL: 'turn:turn.example.com:3478', WEBRTC_TURN_CREDENTIAL: secretPass },
      { WEBRTC_TURN_USERNAME: secretUser, WEBRTC_TURN_CREDENTIAL: secretPass },
      { WEBRTC_TURN_URL: 'turn:turn.example.com:3478', WEBRTC_TURN_USERNAME: `${secretUser}\n`, WEBRTC_TURN_CREDENTIAL: secretPass },
    ];

    for (const envVars of badConfigs) {
      let caught = null;
      try {
        buildIceConfig(envVars);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught.message).not.toContain(secretUser);
      expect(caught.message).not.toContain(secretPass);
    }
  });
});

describe('6. Node connect ack ordering and complete end-to-end persisted task pipeline', () => {
  it('emits node_connect_ack before marking node connected and skips disconnected sockets', async () => {
    let ackSawConnectedState = null;
    const sock = {
      id: `${runId}_ack_order`,
      user: nodeUser,
      node: verifiedPkNode,
      connected: true,
      handshake: { address: '154.192.0.1', headers: {} },
      conn: { remoteAddress: '154.192.0.1' },
      join() {},
      emit(event) {
        if (event === 'node_connect_ack') {
          ackSawConnectedState = isNodeConnected(verifiedPkNode._id);
        }
      },
      disconnect() {},
    };
    activeMockSockets.push(sock);
    await connectNode(sock, verifiedPkNode);
    expect(ackSawConnectedState).toBe(false);
    expect(isNodeConnected(verifiedPkNode._id)).toBe(true);
    await disconnectNode(sock, 'ack_order_cleanup');

    const droppedSock = {
      id: `${runId}_dropped_mid_connect`,
      user: nodeUser,
      node: verifiedPkNode,
      connected: false,
      handshake: { address: '154.192.0.1', headers: {} },
      conn: { remoteAddress: '154.192.0.1' },
      join() {},
      emit() {},
      disconnect() {},
    };
    await connectNode(droppedSock, verifiedPkNode);
    expect(isNodeConnected(verifiedPkNode._id)).toBe(false);
  });

  it('executes full task pipeline from HTTP creation through real DataChannel task_request and atomic DB settlement while keeping browser inspect disabled', async () => {
    const clientToken = generateToken(clientUser._id);

    // Browser inspection must remain fail-closed / unavailable
    const capRes = await request(app)
      .get('/api/tasks/capabilities')
      .set('Authorization', `Bearer ${clientToken}`);
    expect(capRes.status).toBe(200);
    expect(capRes.body.browserPageInspectEnabled).toBe(false);

    const browserAttempt = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        targetUrl: 'https://example.com',
        serviceType: 'BROWSER_PAGE_INSPECT',
        targetRegion: 'PK',
        executionLimit: 1,
      });
    expect([400, 404]).toContain(browserAttempt.status);

    // 1. Client creates task via REST API (validates, prices, debits wallet)
    const clientWalletBefore = (await Wallet.findOne({ userId: clientUser._id })).balance;
    const nodeWalletBefore = (await Wallet.findOne({ userId: nodeUser._id })).balance;
    const createRes = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        targetUrl: 'https://example.com/status',
        serviceType: 'performance_testing',
        targetRegion: 'PK',
        executionLimit: 1,
      });
    expect(createRes.status).toBe(201);
    const taskId = createRes.body.task._id;
    createdTaskIds.push(taskId);
    const reservedCost = createRes.body.task.estimatedCost;
    expect((await Wallet.findOne({ userId: clientUser._id })).balance).toBe(clientWalletBefore - reservedCost);

    // Drain any InMemoryQueue retry attempts while the node socket is still disconnected
    // so the background worker cannot race against the deterministic claimTaskOnNode assertion.
    const memQueue = getMemoryQueue();
    const drainDeadline = Date.now() + 5000;
    while (
      (memQueue.isProcessing || memQueue.jobs.some((j) => String(j.data?.taskId) === String(taskId))) &&
      Date.now() < drainDeadline
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    memQueue.jobs = memQueue.jobs.filter((j) => String(j.data?.taskId) !== String(taskId));

    // Connect node after enqueue attempt so the test drives allocation/claim/WebRTC deterministically
    const sock = makeMockSocket(`${runId}_e2e_sock`, { user: nodeUser, node: verifiedPkNode });
    activeMockSockets.push(sock);
    await connectNode(sock, verifiedPkNode);

    // 2. Eligibility ranking + atomic claim
    const ranking = await rankEligibleNodes('PK');
    expect(ranking.nodes.some((n) => String(n._id) === String(verifiedPkNode._id))).toBe(true);
    const claimed = await claimTaskOnNode(taskId, verifiedPkNode._id, 'PK');
    expect(claimed).not.toBeNull();
    expect(claimed.task.status).toBe('assigned');
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(1);
    await TaskSession.create({
      taskId,
      clientId: clientUser._id,
      nodeId: verifiedPkNode._id,
      sessionToken: `${runId}_sess`,
      status: 'created',
    });

    // 3. Real node-datachannel initiator (backend) <-> responder (simulated Android peer)
    const nodePeerSessionId = `${runId}_android_peer`;
    let offerPayload = null;
    const settledEvents = [];
    let resolvedRequestMsg = null;
    let routeSessionId = null;

    const routedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for DataChannel task_request')), 10000);
      startAndroidSecureRouting({
        taskId,
        clientId: clientUser._id,
        nodeId: verifiedPkNode._id,
        emitToNode: async (event, payload) => {
          if (event === 'secure_route:offer') {
            offerPayload = payload;
            routeSessionId = payload.routingSessionId;
            createPeer(nodePeerSessionId, {
              onIceCandidate: ({ candidate, mid }) => {
                acceptAndroidSecureIceCandidate({
                  routingSessionId: routeSessionId,
                  authToken: payload.authToken,
                  candidate,
                  mid,
                  nodeId: verifiedPkNode._id,
                }).catch(() => {});
              },
              onMessage: ({ msg }) => {
                if (msg.type === 'task_request') {
                  clearTimeout(timer);
                  resolvedRequestMsg = msg;
                  resolve(msg);
                }
              },
            });
            const answerSdp = await setRemoteOffer(nodePeerSessionId, payload.sdp);
            await acceptAndroidSecureAnswer({
              routingSessionId: routeSessionId,
              authToken: payload.authToken,
              sdp: answerSdp,
              nodeId: verifiedPkNode._id,
            });
          } else if (event === 'secure_route:ice_candidate') {
            addRemoteIceCandidate(nodePeerSessionId, payload.candidate, payload.mid || '0').catch(() => {});
          } else if (event === 'secure_route:settled') {
            settledEvents.push(payload);
          }
        },
      }).catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const receivedReq = await routedPromise;
    expect(offerPayload).toBeTruthy();
    expect(receivedReq.payload.taskId).toBe(String(taskId));
    expect(receivedReq.payload.authorizedHost).toBe('example.com');
    expect(receivedReq.payload.authorizedMethod).toBe('GET');

    // Wait briefly for backend onOpen DB updates ('running') to finish
    await new Promise((r) => setTimeout(r, 120));
    expect((await TestingTask.findById(taskId)).status).toBe('running');
    expect((await TaskSession.findOne({ taskId })).status).toBe('running');

    // 4. Node sends task_result over real DataChannel -> triggers backend settleTaskResult
    const nowIso = new Date().toISOString();
    await sendMessage(nodePeerSessionId, 'task_result', {
      taskId: String(taskId),
      routingSessionId: routeSessionId,
      targetRegion: 'PK',
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 64,
      bandwidthUsedMB: 0.05,
      downloadBandwidthMB: 0.05,
      uploadBandwidthMB: 0.01,
      packetLoss: null,
      resultData: {
        schemaVersion: 2,
        requestedExecutions: 1,
        attemptedExecutions: 1,
        completedExecutions: 1,
        totalDurationMs: 64,
        averageLatencyMs: 64,
        totalResponseSizeBytes: 512,
        executions: [{
          execution: 1,
          startedAt: nowIso,
          completedAt: nowIso,
          success: true,
          statusCode: 200,
          finalUrl: 'https://example.com/status',
          contentType: 'text/html',
          latencyMs: 64,
          responseSizeBytes: 512,
          downloadBandwidthMB: 0.05,
          uploadBandwidthMB: 0.01,
          tunForwarding: {
            active: true,
            confirmed: true,
            packetsInDelta: 8,
            bytesInDelta: 640,
            packetsOutDelta: 10,
            bytesOutDelta: 1024,
          },
        }],
      },
    });

    // Wait for settlement commit
    const settleWaitStart = Date.now();
    while (settledEvents.length === 0 && Date.now() - settleWaitStart < 5000) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(settledEvents).toHaveLength(1);
    expect(settledEvents[0].settled).toBe(true);

    // 5. Verify persisted DB state & exactly-once reward
    const persistedTask = await TestingTask.findById(taskId);
    expect(persistedTask.status).toBe('settled');
    const persistedRoute = await RoutingSession.findById(routeSessionId);
    expect(persistedRoute.status).toBe('completed');
    expect(persistedRoute.closeReason).toBe('task_completed');

    expect(await TaskResult.countDocuments({ taskId })).toBe(1);
    const savedResult = await TaskResult.findOne({ taskId });
    expect(savedResult.success).toBe(true);
    expect(savedResult.observedExitCountryCode).toBe('PK');
    expect(await BandwidthUsage.countDocuments({ taskId })).toBe(1);

    const nodeWalletAfter = await Wallet.findOne({ userId: nodeUser._id });
    expect(nodeWalletAfter.balance).toBeGreaterThan(nodeWalletBefore);
    expect(await CreditTransaction.countDocuments({ taskId, type: 'credit' })).toBe(1);
    expect(await CreditTransaction.countDocuments({ taskId, type: 'debit' })).toBe(1);
    expect((await NodeDevice.findById(verifiedPkNode._id)).currentActiveTasks).toBe(0);

    // Duplicate settlement attempt must be idempotent
    const dup = await settleTaskResult(routeSessionId, {
      taskId: String(taskId),
      routingSessionId: routeSessionId,
      targetRegion: 'PK',
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 64,
      bandwidthUsedMB: 0.05,
      uploadBandwidthMB: 0.01,
      packetLoss: null,
      resultData: {},
    });
    expect(dup.settled).toBe(false);
    expect((await Wallet.findOne({ userId: nodeUser._id })).balance).toBe(nodeWalletAfter.balance);
  });
});

import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import http from 'node:http';
import mongoose from 'mongoose';
import { io as ioClient } from 'socket.io-client';
import User from '../models/User.js';
import NodeDevice from '../models/NodeDevice.js';
import generateToken from '../utils/generateToken.js';
import {
  authenticateSocketHandshake,
  initSocketServer,
  getConnectedNodesList,
  broadcastNodeStatus,
  emitToNode,
} from '../services/socketService.js';
import { stopSessionCleanup } from '../services/routingSessionService.js';

// Real replica-set reads; exercises the Socket.IO handshake middleware directly.
let contributor;
let node;
const VALID_KEY = `nsk_live_${'a1'.repeat(24)}`;

const handshake = async (auth = {}, query = {}, headers = {}) => {
  const socket = { handshake: { auth, query, headers } };
  let error;
  await authenticateSocketHandshake(socket, (result) => { error = result; });
  return { socket, error };
};

beforeAll(async () => {
  if (mongoose.connection.readyState === 0) await mongoose.connect(process.env.MONGO_URI);
  contributor = await User.create({
    name: 'Socket Sec Contributor',
    email: `socket_sec_${Date.now()}@test.io`,
    password: 'fixture-hash',
    role: 'node_participant',
    isVerified: true,
  });
  node = await NodeDevice.create({
    userId: contributor._id,
    deviceName: 'Socket Sec fixture',
    region: 'SOCKSEC',
    status: 'active',
    bandwidthLimitMB: 1000,
    healthScore: 100,
    lastSeenAt: new Date(),
    maxConcurrentTasks: 1,
    apiKey: VALID_KEY,
  });
});

afterAll(async () => {
  await NodeDevice.deleteMany({ userId: contributor._id });
  await User.deleteMany({ _id: contributor._id });
});

describe('Socket handshake: node API key operator injection (S1)', () => {
  it('still authenticates a node with its genuine string API key', async () => {
    const { socket, error } = await handshake({ apiKey: VALID_KEY });
    expect(error).toBeUndefined();
    expect(socket.socketType).toBe('node');
    expect(String(socket.node._id)).toBe(String(node._id));
  });

  it.each([
    ['$ne operator', { $ne: null }],
    ['$regex prefix probe', { $regex: '^nsk_live_' }],
    ['$gt operator', { $gt: '' }],
    ['$exists operator', { $exists: true }],
    ['array value', [VALID_KEY]],
    ['numeric value', 12345678901234567],
  ])('rejects a non-string apiKey (%s) without matching any node', async (_label, injected) => {
    for (const field of ['apiKey', 'nodeApiKey']) {
      const { socket, error } = await handshake({ [field]: injected });
      expect(error?.message).toMatch(/Invalid Node API Key/);
      expect(socket.node).toBeUndefined();
      expect(socket.socketType).toBeUndefined();
    }
  });

  it('rejects malformed string keys before querying', async () => {
    for (const bad of ['short', `${VALID_KEY}\n`, 'has space in it 1234', 'x'.repeat(200)]) {
      const { socket, error } = await handshake({ apiKey: bad });
      expect(error?.message).toMatch(/Invalid Node API Key/);
      expect(socket.node).toBeUndefined();
    }
  });

  it('rejects an operator object passed as the JWT nodeId', async () => {
    const token = generateToken(contributor);
    const { socket, error } = await handshake({ token, nodeId: { $ne: null } });
    expect(error?.message).toMatch(/invalid node id/);
    expect(socket.node).toBeUndefined();
  });
});

describe('Socket handshake: web dashboard vs phone node slot (B1)', () => {
  it('binds a participant JWT as a node only when the device asks for it', async () => {
    const token = generateToken(contributor);

    // Phone / agent: explicit role 'node' (with or without nodeId).
    const phone = await handshake({ token, role: 'node' });
    expect(phone.error).toBeUndefined();
    expect(phone.socket.socketType).toBe('node');
    const phoneById = await handshake({ token, nodeId: String(node._id), role: 'node' });
    expect(phoneById.socket.socketType).toBe('node');

    // Web portal: current build sends 'client'; older bundles sent the user's role.
    for (const role of ['client', 'node_participant', undefined]) {
      const web = await handshake(role === undefined ? { token } : { token, role });
      expect(web.error).toBeUndefined();
      expect(web.socket.socketType).toBe('client');
      expect(web.socket.node).toBeUndefined();
    }
  });

  describe('live Socket.IO server', () => {
    let httpServer;
    let ioServer;
    let baseUrl;
    const clients = [];

    const connect = (auth) => new Promise((resolve, reject) => {
      const client = ioClient(baseUrl, { auth, transports: ['websocket'], reconnection: false, forceNew: true });
      clients.push(client);
      client.once('connect', () => resolve(client));
      client.once('connect_error', reject);
    });
    const waitFor = async (predicate, timeoutMs = 3000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (await predicate()) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };
    const nodeEntry = () => getConnectedNodesList().find((n) => String(n.nodeId) === String(node._id));

    beforeAll(async () => {
      httpServer = http.createServer();
      ioServer = await initSocketServer(httpServer);
      await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
      baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
    });

    afterAll(async () => {
      for (const client of clients) client.disconnect();
      stopSessionCleanup();
      await new Promise((resolve) => ioServer.close(() => resolve()));
    });

    it('keeps the phone connected when the participant opens the web dashboard', async () => {
      const token = generateToken(contributor);
      const phone = await connect({ token, apiKey: VALID_KEY, nodeId: String(node._id), role: 'node' });
      expect(await waitFor(() => Boolean(nodeEntry()))).toBe(true);
      let phoneDisconnectReason = null;
      phone.on('disconnect', (reason) => { phoneDisconnectReason = reason; });

      const phoneEvents = [];
      const webEvents = [];
      phone.onAny((event) => phoneEvents.push(event));

      // Current web build, plus an older cached bundle that still sends the user's role.
      const web = await connect({ token, role: 'client' });
      const legacyWeb = await connect({ token, role: 'node_participant' });
      web.onAny((event) => webEvents.push(event));

      // Give any eviction a chance to happen before asserting it did not.
      await new Promise((r) => setTimeout(r, 400));
      expect(phoneDisconnectReason).toBeNull();
      expect(phone.connected).toBe(true);
      expect(web.connected).toBe(true);
      expect(legacyWeb.connected).toBe(true);
      expect(nodeEntry()).toBeTruthy();

      // Dashboard still observes its own node's status, via the watch room...
      broadcastNodeStatus(String(node._id), { status: 'active', online: true });
      expect(await waitFor(() => webEvents.includes('node_status_change'))).toBe(true);

      // ...but device-only control traffic reaches the phone, never the browser.
      emitToNode(String(node._id), 'secure_route:offer', { routingSessionId: 'test', sdp: 'x' });
      expect(await waitFor(() => phoneEvents.includes('secure_route:offer'))).toBe(true);
      await new Promise((r) => setTimeout(r, 150));
      expect(webEvents).not.toContain('secure_route:offer');
    });
  });
});

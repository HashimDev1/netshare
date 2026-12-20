import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import mongoose from 'mongoose';

vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: vi.fn().mockResolvedValue({ valid: true }),
}));

import config from '../config/env.js';
import taskRoutes from '../routes/taskRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import User from '../models/User.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import RoutingSession from '../models/RoutingSession.js';
import ScreenshotArtifact from '../models/ScreenshotArtifact.js';
import TaskResult from '../models/TaskResult.js';
import Wallet from '../models/Wallet.js';
import CreditTransaction from '../models/CreditTransaction.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { ensureScreenshotArtifactIndexes } from '../services/indexMigrationService.js';
import {
  LocalPrivateScreenshotStore,
  cleanupScreenshotArtifactsForTask,
  configureScreenshotObjectStore,
  inspectJpeg,
  inspectWebp,
  verifyScreenshotArtifact,
} from '../services/screenshotArtifactService.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

// Structurally valid baseline JPEG header (SOI, APP0, DQT, SOF0 360x240, SOS) closed with EOI.
const jpeg = (() => {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const dqt = Buffer.concat([Buffer.from([0xff, 0xdb, 0x00, 0x43, 0x00]), Buffer.alloc(64, 1)]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xf0, 0x01, 0x68, 0x03,
    0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, dqt, sof, sos, Buffer.alloc(32, 0x55), Buffer.from([0xff, 0xd9])]);
})();

// Minimal lossless WebP (VP8L) header for a 360x240 image.
const webp = (() => {
  const bits = (360 - 1) | ((240 - 1) << 14);
  const vp8l = Buffer.alloc(13);
  vp8l.write('VP8L', 0, 'ascii');
  vp8l.writeUInt32LE(5, 4);
  vp8l[8] = 0x2f;
  vp8l.writeUInt32LE(bits >>> 0, 9);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), vp8l, Buffer.alloc(9)]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
})();

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const api = express();
api.use(express.json());
api.use('/api/tasks', taskRoutes);
api.use(errorHandler);

let client;
let contributor;
let node;
let nodeToken;
let clientToken;
let privateRoot;
const taskIds = [];
const bearer = token => ({ Authorization: `Bearer ${token}` });

const createFixture = async ({ performanceProfile = 'pageload', executionSource = 'node' } = {}) => {
  const task = await TestingTask.create({
    clientId: client._id,
    targetUrl: 'https://example.com',
    method: 'GET',
    serviceType: 'performance_testing',
    performanceProfile,
    executionSource,
    targetRegion: 'PLART',
    executionLimit: 1,
    estimatedCost: 10,
    assignedNodeId: node._id,
    status: 'running',
  });
  const now = Date.now();
  const route = await RoutingSession.create({
    taskId: task._id,
    clientId: client._id,
    nodeId: node._id,
    authTokenHash: crypto.randomBytes(32).toString('hex'),
    authTokenExpiresAt: new Date(now + 5 * 60 * 1000),
    authTokenIssuedAt: new Date(now),
    status: 'active',
    startedAt: new Date(now - 1000),
    expiresAt: new Date(now + 5 * 60 * 1000),
  });
  taskIds.push(task._id);
  return { task, route };
};

const requestGrant = (task, route, body) => request(api)
  .post(`/api/tasks/${task._id}/browser-artifacts/upload-grant`)
  .set(bearer(nodeToken))
  .send({ nodeId: String(node._id), routingSessionId: String(route._id), ...body });

const frameGrant = (task, route, frameIndex, bytes = jpeg, contentType = 'image/jpeg') => requestGrant(task, route, {
  contentType, sizeBytes: bytes.length, sha256: sha(bytes), role: 'frame', frameIndex, timestampMs: frameIndex * 500,
});

const upload = (task, grant, bytes, contentType) => request(api)
  .put(`/api/tasks/${task._id}/browser-artifacts/${grant.artifact.artifactId}`)
  .set(bearer(nodeToken))
  .set('X-NetShare-Artifact-Grant', grant.upload.grantToken)
  .set('Content-Type', contentType)
  .send(bytes);

beforeAll(async () => {
  if (mongoose.connection.readyState === 0) await mongoose.connect(process.env.MONGO_URI);
  await ensureScreenshotArtifactIndexes();
  const indexNames = (await ScreenshotArtifact.collection.indexes()).map(index => index.name);
  expect(indexNames).not.toContain('taskId_1');
  privateRoot = path.resolve(`.pageload-private-${process.pid}-${Date.now()}`);
  configureScreenshotObjectStore(new LocalPrivateScreenshotStore(privateRoot));
  const suffix = new mongoose.Types.ObjectId();
  [client, contributor] = await User.create([
    { name: 'PL owner', email: `pl-owner-${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true },
    { name: 'PL node', email: `pl-node-${suffix}@test.io`, password: 'fixture', role: 'node_participant', isVerified: true },
  ]);
  node = await NodeDevice.create({
    userId: contributor._id, deviceName: 'PL node', region: 'PLART', status: 'active',
    bandwidthLimitMB: 100, usedBandwidthMB: 0, maxConcurrentTasks: 20, currentActiveTasks: 1,
  });
  nodeToken = jwt.sign({ id: contributor._id }, config.jwt.secret, { expiresIn: '1h' });
  clientToken = jwt.sign({ id: client._id }, config.jwt.secret, { expiresIn: '1h' });
  await Wallet.create([{ userId: client._id, balance: 100 }, { userId: contributor._id, balance: 0 }]);
  await Promise.all([TaskResult.init(), CreditTransaction.init()]);
});

afterAll(async () => {
  await ScreenshotArtifact.deleteMany({ taskId: { $in: taskIds } });
  await TaskResult.deleteMany({ taskId: { $in: taskIds } });
  await BandwidthUsage.deleteMany({ taskId: { $in: taskIds } });
  await CreditTransaction.deleteMany({ taskId: { $in: taskIds } });
  await Wallet.deleteMany({ userId: { $in: [client?._id, contributor?._id].filter(Boolean) } });
  await RoutingSession.deleteMany({ taskId: { $in: taskIds } });
  await TestingTask.deleteMany({ _id: { $in: taskIds } });
  await NodeDevice.deleteOne({ _id: node?._id });
  await User.deleteMany({ _id: { $in: [client?._id, contributor?._id].filter(Boolean) } });
  if (privateRoot?.startsWith(path.resolve('.'))) await fs.rm(privateRoot, { recursive: true, force: true });
  await mongoose.disconnect();
});

describe('Page-load filmstrip and final screenshot artifacts', () => {
  it('parses JPEG and WebP frame dimensions and rejects malformed images', () => {
    expect(inspectJpeg(jpeg)).toEqual({ width: 360, height: 240 });
    expect(inspectWebp(webp)).toEqual({ width: 360, height: 240 });
    expect(() => inspectJpeg(png)).toThrow(/JPEG/);
    expect(() => inspectJpeg(Buffer.concat([jpeg, Buffer.from('<script>')]))).toThrow(/JPEG/);
    expect(() => inspectWebp(jpeg)).toThrow(/WebP/);
  });

  it('accepts one final PNG plus up to ten indexed frames for a page-load task', async () => {
    const { task, route } = await createFixture();
    const finalGrant = await requestGrant(task, route, {
      contentType: 'image/png', sizeBytes: png.length, sha256: sha(png), role: 'final', timestampMs: 2400,
    });
    expect(finalGrant.status).toBe(201);
    expect(Object.keys(finalGrant.body.artifact).sort()).toEqual(['artifactId', 'contentType', 'sha256', 'sizeBytes']);
    expect((await upload(task, finalGrant.body, png, 'image/png')).status).toBe(201);

    const first = await frameGrant(task, route, 0);
    expect(first.status).toBe(201);
    const stored = await upload(task, first.body, jpeg, 'image/jpeg');
    expect(stored.status).toBe(201);
    expect(stored.body.artifact.contentType).toBe('image/jpeg');

    const webpGrant = await frameGrant(task, route, 1, webp, 'image/webp');
    expect(webpGrant.status).toBe(201);
    expect((await upload(task, webpGrant.body, webp, 'image/webp')).status).toBe(201);

    // Same slot twice, out-of-range index, and a second final are all refused.
    expect((await frameGrant(task, route, 0)).status).toBe(409);
    expect((await frameGrant(task, route, 10)).status).toBe(400);
    expect((await requestGrant(task, route, {
      contentType: 'image/png', sizeBytes: png.length, sha256: sha(png), role: 'final',
    })).status).toBe(409);

    const rows = await ScreenshotArtifact.find({ taskId: task._id }).sort({ role: 1, frameIndex: 1 });
    expect(rows.map(row => [row.role, row.frameIndex, row.timestampMs, row.width])).toEqual([
      ['final', null, 2400, 1],
      ['frame', 0, 0, 360],
      ['frame', 1, 500, 360],
    ]);
    expect(await verifyScreenshotArtifact(stored.body.artifact, {
      taskId: task._id, nodeId: node._id, routingSessionId: route._id, role: 'frame', frameIndex: 0,
    })).toBe(true);
    expect(await verifyScreenshotArtifact(stored.body.artifact, {
      taskId: task._id, nodeId: node._id, routingSessionId: route._id, role: 'frame', frameIndex: 1,
    })).toBe(false);
  });

  it('rejects frames that are PNG, untimed, oversized or uploaded with a different content type', async () => {
    const { task, route } = await createFixture();
    expect((await requestGrant(task, route, {
      contentType: 'image/png', sizeBytes: png.length, sha256: sha(png), role: 'frame', frameIndex: 0, timestampMs: 0,
    })).status).toBe(400);
    expect((await requestGrant(task, route, {
      contentType: 'image/jpeg', sizeBytes: jpeg.length, sha256: sha(jpeg), role: 'frame', frameIndex: 0,
    })).status).toBe(400);
    expect((await requestGrant(task, route, {
      contentType: 'image/jpeg', sizeBytes: 300 * 1024, sha256: sha(jpeg), role: 'frame', frameIndex: 0, timestampMs: 0,
    })).status).toBe(400);
    expect((await requestGrant(task, route, {
      contentType: 'image/jpeg', sizeBytes: jpeg.length, sha256: sha(jpeg), role: 'final',
    })).status).toBe(400);
    const grant = await frameGrant(task, route, 2);
    expect(grant.status).toBe(201);
    expect((await upload(task, grant.body, jpeg, 'image/png')).status).toBe(403);
  });

  it('refuses frames for network-profile, cloud and BROWSER_PAGE_INSPECT tasks', async () => {
    const network = await createFixture({ performanceProfile: 'network' });
    expect((await frameGrant(network.task, network.route, 0)).status).toBe(409);
    const cloud = await createFixture({ executionSource: 'cloud' });
    expect((await frameGrant(cloud.task, cloud.route, 0)).status).toBe(409);
    const bpi = await createFixture();
    await TestingTask.updateOne({ _id: bpi.task._id }, {
      serviceType: 'BROWSER_PAGE_INSPECT', browserPageInspect: { captureScreenshot: true },
    });
    expect((await frameGrant(bpi.task, bpi.route, 0)).status).toBe(409);
  });

  it('keeps every listed artifact during task cleanup and removes the rest', async () => {
    const { task, route } = await createFixture();
    const ids = [];
    for (const index of [0, 1, 2]) {
      const grant = await frameGrant(task, route, index);
      expect((await upload(task, grant.body, jpeg, 'image/jpeg')).status).toBe(201);
      ids.push(grant.body.artifact.artifactId);
    }
    expect(await cleanupScreenshotArtifactsForTask(task._id, 'task_terminal', ids.slice(0, 2))).toBe(1);
    const active = await ScreenshotArtifact.find({ taskId: task._id, status: 'stored' });
    expect(active.map(row => row.artifactId).sort()).toEqual(ids.slice(0, 2).sort());
  });

  it('settles a page-load result, registers its images, exposes analysis and serves frames to the owner', async () => {
    const { task, route } = await createFixture();
    const finalGrant = await requestGrant(task, route, {
      contentType: 'image/png', sizeBytes: png.length, sha256: sha(png), role: 'final', timestampMs: 2100,
    });
    expect((await upload(task, finalGrant.body, png, 'image/png')).status).toBe(201);
    const frame = await frameGrant(task, route, 0);
    expect((await upload(task, frame.body, jpeg, 'image/jpeg')).status).toBe(201);
    const stray = await frameGrant(task, route, 1);
    expect((await upload(task, stray.body, jpeg, 'image/jpeg')).status).toBe(201);

    const payload = {
      contractVersion: 1, serviceType: 'performance_testing', performanceProfile: 'pageload',
      taskId: String(task._id), routingSessionId: String(route._id), nodeId: String(node._id),
      executedAt: new Date().toISOString(), success: true, successRate: 100, statusCode: 200,
      latencyMs: 2100, bandwidthUsedMB: 0.2, uploadBandwidthMB: 0, packetLoss: null, targetRegion: 'PLART',
      resultData: {
        pageLoad: {
          contractVersion: 1, finalUrl: 'https://example.com/', httpStatus: 200, injectionMethod: 'document_start',
          metrics: { ttfbMs: 80, fcpMs: 700, lcpMs: 1300, cls: 0, tbtApproxMs: null, domElements: 320 },
          requests: [{ url: 'https://example.com/', method: 'GET', statusCode: 200, resourceType: 'document',
            mimeType: 'text/html', encodedBytes: 200000, contentEncoding: null, viaTunnel: true }],
          totalRequests: 1, totalBytes: 200000, limitsHit: [], pageFinishedMs: 2100,
          device: { model: 'Test device', sdkInt: 34, networkType: 'wifi' },
          finalScreenshotArtifact: finalGrant.body.artifact,
          filmstrip: [{ ...frame.body.artifact, frameIndex: 0, timingMs: 0 }],
          artifactError: null, error: null,
        },
        executions: [{ execution: 1, success: true, statusCode: 200, latencyMs: 2100 }],
      },
    };
    expect((await settleTaskResult(route._id, payload)).settled).toBe(true);
    const result = await TaskResult.findOne({ taskId: task._id }).lean();
    expect(result.pageLoad.metrics.tbtApproxMs).toBeNull();
    expect(result.pageLoad.filmstrip).toHaveLength(1);
    expect(result.resultData).toMatchObject({ performanceProfile: 'pageload', httpStatus: 200, totalTimeMs: 2100 });

    const rows = await ScreenshotArtifact.find({ taskId: task._id });
    const statusOf = id => rows.find(row => row.artifactId === id)?.status;
    expect(statusOf(finalGrant.body.artifact.artifactId)).toBe('registered');
    expect(statusOf(frame.body.artifact.artifactId)).toBe('registered');
    expect(statusOf(stray.body.artifact.artifactId)).toBe('deleted');

    const detail = await request(api).get(`/api/tasks/${task._id}`).set(bearer(clientToken));
    expect(detail.status).toBe(200);
    expect(detail.body.pageLoadAnalysis.estimatedScore.score).toBeGreaterThan(80);
    expect(detail.body.pageLoadAnalysis.checks.find(c => c.id === 'text-compression').status).toBe('fail');

    const download = await request(api)
      .get(`/api/tasks/${task._id}/browser-artifacts/${frame.body.artifact.artifactId}`)
      .set(bearer(clientToken));
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toMatch(/^image\/jpeg/);
    expect(download.headers['content-disposition']).toMatch(/\.jpg"$/);

    const csv = await request(api).get(`/api/tasks/${task._id}/report?format=csv`).set(bearer(clientToken));
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Estimated performance score');
    expect(csv.text).toContain('Text resources are compressed');
  });
});

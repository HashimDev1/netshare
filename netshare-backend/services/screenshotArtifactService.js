import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import mongoose from 'mongoose';
import config from '../config/env.js';
import logger from '../lib/logger.js';
import ScreenshotArtifact from '../models/ScreenshotArtifact.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import RoutingSession from '../models/RoutingSession.js';
import NodeDevice from '../models/NodeDevice.js';
import { BROWSER_PAGE_INSPECT, BROWSER_PAGE_INSPECT_MAX_SCREENSHOT_BYTES } from './browserPageInspectService.js';

const ACTIVE_STATUSES = ['pending', 'uploading', 'stored', 'registered'];
export const PAGE_LOAD_MAX_FRAMES = 10;
export const PAGE_LOAD_FRAME_MAX_BYTES = 256 * 1024;
const FRAME_CONTENT_TYPES = new Set(['image/jpeg', 'image/webp']);
// TaskResult paths that may reference a registered screenshot artifact.
const RESULT_ARTIFACT_PATHS = [
  'browserPageInspect.screenshotArtifact.artifactId',
  'pageLoad.finalScreenshotArtifact.artifactId',
  'pageLoad.filmstrip.artifactId',
];
const resultReferencesArtifact = artifactId => ({ $or: RESULT_ARTIFACT_PATHS.map(field => ({ [field]: artifactId })) });
export const isPageLoadTask = task => task?.serviceType === 'performance_testing' &&
  task?.performanceProfile === 'pageload' && (task?.executionSource ?? 'node') !== 'cloud' &&
  task?.executionSource !== 'external';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const artifactError = (message, status = 400, code = 'INVALID_SCREENSHOT_ARTIFACT') =>
  Object.assign(new Error(message), { status, statusCode: status, code, isOperational: true });

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const validId = value => mongoose.isValidObjectId(value);
const isArtifactId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);

export class ScreenshotObjectStore {
  async put(_artifactId, _bytes) { throw artifactError('Screenshot storage is unavailable', 503, 'STORAGE_UNAVAILABLE'); }
  async get(_artifactId) { throw artifactError('Screenshot storage is unavailable', 503, 'STORAGE_UNAVAILABLE'); }
  async delete(_artifactId) { throw artifactError('Screenshot storage is unavailable', 503, 'STORAGE_UNAVAILABLE'); }
  async exists(_artifactId) { return false; }
}

export class LocalPrivateScreenshotStore extends ScreenshotObjectStore {
  constructor(rootDirectory) {
    super();
    this.rootDirectory = path.resolve(rootDirectory);
  }

  objectPath(artifactId) {
    if (!isArtifactId(artifactId)) throw artifactError('Invalid artifact identifier');
    const candidate = path.resolve(this.rootDirectory, artifactId.slice(0, 2), `${artifactId}.png`);
    if (!candidate.startsWith(`${this.rootDirectory}${path.sep}`)) {
      throw artifactError('Invalid artifact storage path', 400, 'PATH_TRAVERSAL_REJECTED');
    }
    return candidate;
  }

  async put(artifactId, bytes) {
    const destination = this.objectPath(artifactId);
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    let handle;
    try {
      handle = await fs.open(destination, 'wx', 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
    } catch (error) {
      if (error?.code === 'EEXIST') throw artifactError('Artifact object already exists', 409, 'DUPLICATE_ARTIFACT');
      throw error;
    } finally {
      await handle?.close();
    }
  }

  async get(artifactId) { return fs.readFile(this.objectPath(artifactId)); }

  async delete(artifactId) {
    try { await fs.unlink(this.objectPath(artifactId)); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }

  async exists(artifactId) {
    try { await fs.access(this.objectPath(artifactId)); return true; }
    catch { return false; }
  }
}

export class MongoGridFsScreenshotStore extends ScreenshotObjectStore {
  constructor(bucketName = 'netshare_screenshot_artifacts') {
    super();
    this.bucketName = bucketName;
  }

  #bucket() {
    if (!mongoose.connection?.db) {
      throw artifactError('Screenshot storage database is unavailable', 503, 'STORAGE_UNAVAILABLE');
    }
    return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: this.bucketName });
  }

  async put(artifactId, bytes, contentType = 'image/png') {
    if (!isArtifactId(artifactId)) throw artifactError('Invalid artifact identifier');
    const bucket = this.#bucket();
    const existing = await bucket.find({ filename: artifactId }).limit(1).toArray();
    if (existing.length > 0) throw artifactError('Artifact object already exists', 409, 'DUPLICATE_ARTIFACT');
    await new Promise((resolve, reject) => {
      const stream = bucket.openUploadStream(artifactId, {
        metadata: { contentType, sizeBytes: bytes.length, uploadedAt: new Date().toISOString() },
      });
      stream.once('finish', resolve);
      stream.once('error', reject);
      stream.end(bytes);
    });
  }

  async get(artifactId) {
    if (!isArtifactId(artifactId)) throw artifactError('Invalid artifact identifier');
    const bucket = this.#bucket();
    const files = await bucket.find({ filename: artifactId }).limit(1).toArray();
    if (!files.length) throw artifactError('Screenshot artifact object not found', 404, 'ARTIFACT_NOT_FOUND');
    return await new Promise((resolve, reject) => {
      const chunks = [];
      const stream = bucket.openDownloadStream(files[0]._id);
      stream.on('data', chunk => chunks.push(chunk));
      stream.once('end', () => resolve(Buffer.concat(chunks)));
      stream.once('error', reject);
    });
  }

  async delete(artifactId) {
    if (!isArtifactId(artifactId)) return;
    const bucket = this.#bucket();
    const files = await bucket.find({ filename: artifactId }).toArray();
    for (const file of files) {
      await bucket.delete(file._id);
    }
  }

  async exists(artifactId) {
    if (!isArtifactId(artifactId)) return false;
    const bucket = this.#bucket();
    const files = await bucket.find({ filename: artifactId }).limit(1).toArray();
    return files.length > 0;
  }
}

const actualStorageProvider = !config.isProduction && config.screenshotStorage.provider === 'local'
  ? 'local'
  : ((config.screenshotStorage.provider === 'gridfs' || config.isProduction) ? 'gridfs' : null);

let objectStore = actualStorageProvider === 'local'
  ? new LocalPrivateScreenshotStore(config.screenshotStorage.localDirectory)
  : (actualStorageProvider === 'gridfs'
      ? new MongoGridFsScreenshotStore()
      : null);

export const configureScreenshotObjectStore = store => {
  if (store != null && !(store instanceof ScreenshotObjectStore)) {
    throw artifactError('Screenshot object store must implement ScreenshotObjectStore');
  }
  objectStore = store;
};

const requireStore = () => {
  if (!objectStore) throw artifactError('Private screenshot storage is not configured', 503, 'STORAGE_UNAVAILABLE');
  return objectStore;
};

export const inspectPng = bytes => {
  if (!Buffer.isBuffer(bytes) || bytes.length < 45 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw artifactError('Screenshot is not a valid PNG', 415, 'INVALID_PNG');
  }
  let offset = 8;
  let width = null;
  let height = null;
  let sawIdat = false;
  let sawIend = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const chunkEnd = offset + 12 + length;
    if (length > bytes.length || chunkEnd > bytes.length) throw artifactError('PNG contains a truncated chunk', 415, 'INVALID_PNG');
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) throw artifactError('PNG must begin with IHDR', 415, 'INVALID_PNG');
      width = bytes.readUInt32BE(offset + 8);
      height = bytes.readUInt32BE(offset + 12);
      if (width < 1 || height < 1 || width > 3840 || height > 4320) {
        throw artifactError('PNG dimensions exceed the browser contract', 413, 'PNG_DIMENSIONS_EXCEEDED');
      }
    } else if (type === 'IHDR') {
      throw artifactError('PNG contains duplicate IHDR data', 415, 'INVALID_PNG');
    }
    if (type === 'IDAT') sawIdat = true;
    if (type === 'IEND') {
      if (length !== 0 || chunkEnd !== bytes.length) throw artifactError('PNG has invalid trailing data', 415, 'INVALID_PNG');
      sawIend = true;
      break;
    }
    offset = chunkEnd;
  }
  if (!width || !height || !sawIdat || !sawIend) throw artifactError('PNG structure is incomplete', 415, 'INVALID_PNG');
  return { width, height };
};

const checkDimensions = (width, height, label) => {
  if (!(width >= 1 && height >= 1 && width <= 3840 && height <= 4320)) {
    throw artifactError(`${label} dimensions exceed the browser contract`, 413, 'IMAGE_DIMENSIONS_EXCEEDED');
  }
  return { width, height };
};

export const inspectJpeg = bytes => {
  const invalid = () => artifactError('Frame is not a valid JPEG', 415, 'INVALID_JPEG');
  if (!Buffer.isBuffer(bytes) || bytes.length < 128 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff ||
      bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) throw invalid();
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) throw invalid();
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd9 || marker === 0xda) break; // EOI or start of scan before any SOF
    if (marker >= 0xd0 && marker <= 0xd7) { offset += 2; continue; }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) throw invalid();
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) {
      if (length < 7) throw invalid();
      return checkDimensions(bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5), 'JPEG');
    }
    offset += 2 + length;
  }
  throw invalid();
};

export const inspectWebp = bytes => {
  const invalid = () => artifactError('Frame is not a valid WebP image', 415, 'INVALID_WEBP');
  if (!Buffer.isBuffer(bytes) || bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 12) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== bytes.length) throw invalid();
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    return checkDimensions(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3), 'WebP');
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) throw invalid();
    const bits = bytes.readUInt32LE(21);
    return checkDimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1, 'WebP');
  }
  if (chunk === 'VP8 ') {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) throw invalid();
    return checkDimensions(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff, 'WebP');
  }
  throw invalid();
};

export const inspectImage = (bytes, contentType) => {
  if (contentType === 'image/png') return inspectPng(bytes);
  if (contentType === 'image/jpeg') return inspectJpeg(bytes);
  if (contentType === 'image/webp') return inspectWebp(bytes);
  throw artifactError('Unsupported screenshot content type', 415, 'UNSUPPORTED_MEDIA_TYPE');
};

const optionalInt = (value, min, max) => value === undefined || value === null
  ? null
  : (Number.isInteger(value) && value >= min && value <= max ? value : NaN);

// Returns the normalised { role, frameIndex, timestampMs } for a grant request, or throws.
const resolveGrantSlot = ({ task, role, contentType, sizeBytes, frameIndex, timestampMs }) => {
  const resolvedRole = role ?? 'final';
  const index = optionalInt(frameIndex, 0, PAGE_LOAD_MAX_FRAMES - 1);
  const timestamp = optionalInt(timestampMs, 0, 60000);
  if (!['final', 'frame'].includes(resolvedRole) || Number.isNaN(index) || Number.isNaN(timestamp)) {
    throw artifactError('Invalid screenshot upload authorization request');
  }
  const isBpi = task.serviceType === BROWSER_PAGE_INSPECT && task.browserPageInspect?.captureScreenshot === true;
  const isPageLoad = isPageLoadTask(task);
  if (!isBpi && !isPageLoad) {
    throw artifactError('Task is not authorized for screenshot capture', 409, 'TASK_NOT_AUTHORIZED');
  }
  if (resolvedRole === 'final') {
    if (contentType !== 'image/png' || index !== null) {
      throw artifactError('Final screenshots must be PNG without a frame index');
    }
    return { role: 'final', frameIndex: null, timestampMs: isPageLoad ? timestamp : null };
  }
  if (!isPageLoad) throw artifactError('Filmstrip frames are only accepted for page-load runs', 409, 'TASK_NOT_AUTHORIZED');
  if (!FRAME_CONTENT_TYPES.has(contentType) || index === null || timestamp === null ||
      sizeBytes > PAGE_LOAD_FRAME_MAX_BYTES) {
    throw artifactError('Filmstrip frames must be JPEG or WebP with a frame index and timestamp');
  }
  return { role: 'frame', frameIndex: index, timestampMs: timestamp };
};

export const createScreenshotUploadGrant = async ({
  taskId, nodeId, routingSessionId, userId, contentType, sizeBytes, sha256,
  role, frameIndex, timestampMs, now = new Date(),
}) => {
  requireStore();
  if (![taskId, nodeId, routingSessionId, userId].every(validId) ||
      !['image/png', ...FRAME_CONTENT_TYPES].includes(contentType) ||
      !Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > config.screenshotStorage.maxBytes ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw artifactError('Invalid screenshot upload authorization request');
  }
  const [task, node, route] = await Promise.all([
    TestingTask.findById(taskId), NodeDevice.findById(nodeId), RoutingSession.findById(routingSessionId),
  ]);
  if (!task || !['assigned', 'running'].includes(task.status)) {
    throw artifactError('Task is not authorized for screenshot capture', 409, 'TASK_NOT_AUTHORIZED');
  }
  const slot = resolveGrantSlot({ task, role, contentType, sizeBytes, frameIndex, timestampMs });
  if (!node || String(node.userId) !== String(userId) || String(task.assignedNodeId) !== String(node._id)) {
    throw artifactError('Node is not authorized for this task', 403, 'NODE_NOT_AUTHORIZED');
  }
  if (!route || route.status !== 'active' || route.expiresAt <= now ||
      String(route.taskId) !== String(task._id) || String(route.nodeId) !== String(node._id) ||
      String(route.clientId) !== String(task.clientId)) {
    throw artifactError('Routing session is not active for this task and node', 403, 'ROUTE_NOT_AUTHORIZED');
  }
  const existing = await ScreenshotArtifact.findOne({
    taskId: task._id, status: { $in: ACTIVE_STATUSES },
    ...(slot.role === 'final' ? { role: { $in: ['final', null] } } : { role: 'frame', frameIndex: slot.frameIndex }),
  });
  if (existing) throw artifactError('A screenshot artifact already exists for this task slot', 409, 'DUPLICATE_ARTIFACT');

  const artifactId = crypto.randomBytes(16).toString('hex');
  const grantToken = crypto.randomBytes(32).toString('hex');
  const grantExpiresAt = new Date(Math.min(
    route.expiresAt.getTime(), now.getTime() + config.screenshotStorage.uploadGrantTtlMs,
  ));
  const expiresAt = new Date(now.getTime() + config.screenshotStorage.retentionMs);
  const resolvedProvider = objectStore instanceof MongoGridFsScreenshotStore
    ? 'gridfs'
    : (objectStore instanceof LocalPrivateScreenshotStore ? 'local' : (actualStorageProvider || config.screenshotStorage.provider));
  const artifact = await ScreenshotArtifact.create({
    artifactId, taskId: task._id, clientId: task.clientId, nodeId: node._id,
    routingSessionId: route._id, contentType, sizeBytes, sha256, ...slot,
    storageProvider: resolvedProvider, storageKey: artifactId,
    uploadGrantHash: digest(grantToken), uploadGrantExpiresAt: grantExpiresAt, expiresAt,
  });
  return {
    // Reference shape stays exactly { artifactId, contentType, sizeBytes, sha256 } (BPI contract).
    artifact: { artifactId, contentType, sizeBytes, sha256 },
    retentionExpiresAt: expiresAt,
    upload: {
      method: 'PUT',
      path: `/api/tasks/${task._id}/browser-artifacts/${artifactId}`,
      grantToken,
      expiresAt: grantExpiresAt,
    },
  };
};

export const storeScreenshotUpload = async ({
  taskId, artifactId, userId, grantToken, contentType, bytes, now = new Date(),
}) => {
  const store = requireStore();
  if (!validId(taskId) || !validId(userId) || !isArtifactId(artifactId) ||
      typeof grantToken !== 'string' || grantToken.length !== 64 ||
      !['image/png', ...FRAME_CONTENT_TYPES].includes(contentType) ||
      !Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > config.screenshotStorage.maxBytes) {
    throw artifactError('Invalid screenshot upload', bytes?.length > config.screenshotStorage.maxBytes ? 413 : 400);
  }
  const artifact = await ScreenshotArtifact.findOne({ artifactId, taskId, status: 'pending' })
    .select('+uploadGrantHash +storageKey');
  if (!artifact || artifact.uploadGrantExpiresAt <= now || artifact.expiresAt <= now ||
      artifact.uploadGrantHash !== digest(grantToken) || artifact.contentType !== contentType) {
    throw artifactError('Screenshot upload grant is invalid or expired', 403, 'INVALID_UPLOAD_GRANT');
  }
  const node = await NodeDevice.findOne({ _id: artifact.nodeId, userId });
  if (!node) throw artifactError('Node is not authorized for this upload', 403, 'NODE_NOT_AUTHORIZED');
  if (bytes.length !== artifact.sizeBytes || digest(bytes) !== artifact.sha256) {
    throw artifactError('Screenshot size or digest does not match its grant', 422, 'ARTIFACT_INTEGRITY_MISMATCH');
  }
  const dimensions = inspectImage(bytes, artifact.contentType);
  const claimed = await ScreenshotArtifact.findOneAndUpdate({
    _id: artifact._id, status: 'pending', uploadGrantHash: artifact.uploadGrantHash,
    uploadGrantExpiresAt: { $gt: now }, expiresAt: { $gt: now },
  }, { $set: { status: 'uploading', uploadStartedAt: now } }, { new: true }).select('+storageKey');
  if (!claimed) throw artifactError('Screenshot upload has already been consumed', 409, 'DUPLICATE_UPLOAD');
  try {
    await store.put(artifactId, bytes, artifact.contentType);
    const stored = await ScreenshotArtifact.findOneAndUpdate(
      { _id: artifact._id, status: 'uploading' },
      { $set: { status: 'stored', uploadedAt: now, width: dimensions.width, height: dimensions.height },
        $unset: { uploadGrantHash: 1 } },
      { new: true },
    );
    if (!stored) throw artifactError('Screenshot upload state changed unexpectedly', 409, 'UPLOAD_STATE_CHANGED');
    return { artifactId, contentType: stored.contentType, sizeBytes: stored.sizeBytes, sha256: stored.sha256 };
  } catch (error) {
    await store.delete(artifactId).catch(() => {});
    await ScreenshotArtifact.updateOne({ _id: artifact._id }, {
      $set: { status: 'failed', deletionReason: 'upload_failed', deletedAt: new Date() },
      $unset: { uploadGrantHash: 1, storageKey: 1 },
    }).catch(() => {});
    throw error;
  }
};

export const verifyScreenshotArtifact = async (reference, expected) => {
  try {
    const store = requireStore();
    const artifact = await ScreenshotArtifact.findOne({
      artifactId: reference.artifactId,
      taskId: expected.taskId,
      nodeId: expected.nodeId,
      routingSessionId: expected.routingSessionId,
      status: { $in: ['stored', 'registered'] },
      contentType: reference.contentType,
      sizeBytes: reference.sizeBytes,
      sha256: reference.sha256,
      expiresAt: { $gt: new Date() },
      ...(expected.role === 'frame' ? { role: 'frame', frameIndex: expected.frameIndex } : {}),
      ...(expected.role === 'final' ? { role: { $in: ['final', null] } } : {}),
    });
    return Boolean(artifact && await store.exists(artifact.artifactId));
  } catch { return false; }
};

export const registerScreenshotArtifact = async ({ reference, taskId, nodeId, routingSessionId, taskResultId, session }) => {
  if (!reference) return null;
  const registered = await ScreenshotArtifact.findOneAndUpdate({
    artifactId: reference.artifactId, taskId, nodeId, routingSessionId,
    status: 'stored', contentType: reference.contentType, sizeBytes: reference.sizeBytes,
    sha256: reference.sha256, expiresAt: { $gt: new Date() },
  }, { $set: { status: 'registered', taskResultId, registeredAt: new Date() } }, { new: true, session });
  if (!registered) throw artifactError('Screenshot artifact could not be registered', 409, 'ARTIFACT_REGISTRATION_FAILED');
  return registered;
};

const removeArtifact = async (artifact, reason) => {
  const store = requireStore();
  await store.delete(artifact.artifactId);
  await ScreenshotArtifact.updateOne({ _id: artifact._id, status: { $ne: 'deleted' } }, {
    $set: { status: reason === 'expired' ? 'expired' : 'deleted', deletedAt: new Date(), deletionReason: reason },
    $unset: { uploadGrantHash: 1, storageKey: 1 },
  });
};

export const cleanupScreenshotArtifactsForTask = async (taskId, reason = 'task_terminal', keepArtifactIds = null) => {
  if (!validId(taskId)) return 0;
  const keep = (Array.isArray(keepArtifactIds) ? keepArtifactIds : [keepArtifactIds]).filter(isArtifactId);
  const artifacts = await ScreenshotArtifact.find({ taskId, status: { $in: ACTIVE_STATUSES },
    ...(keep.length ? { artifactId: { $nin: keep } } : {}) });
  let removed = 0;
  for (const artifact of artifacts) {
    await removeArtifact(artifact, reason);
    removed += 1;
  }
  return removed;
};

export const cleanupScreenshotArtifacts = async ({ now = new Date(), limit = 100 } = {}) => {
  if (!objectStore) return { inspected: 0, removed: 0 };
  const staleUpload = new Date(now.getTime() - config.screenshotStorage.abandonedUploadMs);
  const orphanBefore = new Date(now.getTime() - config.screenshotStorage.orphanGraceMs);
  const candidates = await ScreenshotArtifact.find({ status: { $in: ACTIVE_STATUSES } })
    .sort({ createdAt: 1 }).limit(Math.min(Math.max(limit, 1), 500));
  let removed = 0;
  for (const artifact of candidates) {
    let reason = null;
    if (artifact.expiresAt <= now) reason = 'expired';
    else if (artifact.status === 'pending' && artifact.uploadGrantExpiresAt <= now) reason = 'grant_expired';
    else if (artifact.status === 'uploading' && artifact.uploadStartedAt <= staleUpload) reason = 'upload_abandoned';
    const task = reason ? null : await TestingTask.findById(artifact.taskId).select('status');
    if (!reason && (!task || ['failed', 'cancelled'].includes(task.status))) reason = 'task_terminal';
    if (!reason && ['stored', 'registered'].includes(artifact.status) && artifact.createdAt <= orphanBefore) {
      const result = await TaskResult.findOne({ taskId: artifact.taskId,
        ...resultReferencesArtifact(artifact.artifactId) }).select('_id');
      if (!result || artifact.status === 'registered' && String(result._id) !== String(artifact.taskResultId)) reason = 'orphaned';
    }
    if (reason) { await removeArtifact(artifact, reason); removed += 1; }
  }
  return { inspected: candidates.length, removed };
};

export const readScreenshotArtifact = async ({ taskId, artifactId, userId, isAdmin = false, now = new Date() }) => {
  const store = requireStore();
  if (!validId(taskId) || !validId(userId) || !isArtifactId(artifactId)) {
    throw artifactError('Screenshot artifact was not found', 404, 'ARTIFACT_NOT_FOUND');
  }
  const task = await TestingTask.findById(taskId).select('clientId');
  if (!task) throw artifactError('Screenshot artifact was not found', 404, 'ARTIFACT_NOT_FOUND');
  if (!isAdmin && String(task.clientId) !== String(userId)) {
    throw artifactError('Only the task owner may retrieve this screenshot', 403, 'ARTIFACT_ACCESS_DENIED');
  }
  const result = await TaskResult.findOne({ taskId, ...resultReferencesArtifact(artifactId) }).select('_id');
  const artifact = result ? await ScreenshotArtifact.findOne({
    artifactId, taskId, taskResultId: result._id, status: 'registered', expiresAt: { $gt: now },
  }).select('+storageKey') : null;
  if (!artifact) throw artifactError('Screenshot artifact was not found', 404, 'ARTIFACT_NOT_FOUND');
  const bytes = await store.get(artifactId).catch(() => null);
  if (!bytes || bytes.length !== artifact.sizeBytes || digest(bytes) !== artifact.sha256) {
    throw artifactError('Screenshot artifact failed integrity verification', 410, 'ARTIFACT_INTEGRITY_FAILURE');
  }
  return { bytes, contentType: artifact.contentType, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 };
};

let cleanupTimer = null;
export const startScreenshotArtifactCleanup = () => {
  if (cleanupTimer || !objectStore) return cleanupTimer;
  const run = () => cleanupScreenshotArtifacts().catch(error =>
    logger.error({ err: error }, 'Screenshot artifact cleanup failed'));
  void run();
  cleanupTimer = setInterval(run, config.screenshotStorage.cleanupIntervalMs);
  cleanupTimer.unref?.();
  return cleanupTimer;
};

export const stopScreenshotArtifactCleanup = () => {
  if (cleanupTimer) clearInterval(cleanupTimer);
  cleanupTimer = null;
};

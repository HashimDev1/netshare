import crypto from 'node:crypto';
import mongoose from 'mongoose';
import DocumentArtifact from '../models/DocumentArtifact.js';
import TestingTask from '../models/TestingTask.js';
import RoutingSession from '../models/RoutingSession.js';
import NodeDevice from '../models/NodeDevice.js';
import { getIntelligenceObjectStore } from './storageAdapterService.js';

export const INTELLIGENCE_DOCUMENT_MAX_BYTES = 4 * 1024 * 1024; // 4 MiB
export const INTELLIGENCE_DOCUMENT_MEDIA_TYPES = new Set([
  'application/pdf',
  'text/csv',
  'text/markdown',
  'text/html',
  'application/json',
  'text/plain',
]);

const ACTIVE_STATUSES = ['pending', 'stored', 'registered'];
const fail = (message, status = 400, code = 'INVALID_DOCUMENT_ARTIFACT') =>
  Object.assign(new Error(message), { status, statusCode: status, code, isOperational: true });
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const isArtifactId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);

const inspectUploadedPayload = (contentType, bytes) => {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > INTELLIGENCE_DOCUMENT_MAX_BYTES) {
    throw fail('Document payload is empty or exceeds maximum 4 MiB size', 413, 'DOCUMENT_TOO_LARGE');
  }
  const baseType = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
  if (!INTELLIGENCE_DOCUMENT_MEDIA_TYPES.has(baseType)) {
    throw fail(`Unsupported document content type: ${baseType}`, 415, 'UNSUPPORTED_DOCUMENT_TYPE');
  }
  if (baseType === 'application/pdf') {
    if (bytes.length < 8 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw fail('Uploaded file does not have a valid %PDF- signature', 415, 'INVALID_PDF');
    }
    return baseType;
  }
  const text = bytes.toString('utf8');
  if (text.includes('\u0000')) {
    throw fail('Text document contains binary NUL bytes', 415, 'INVALID_TEXT_DOCUMENT');
  }
  if (baseType === 'application/json') {
    try { JSON.parse(text); } catch { throw fail('JSON document is not valid JSON', 415, 'INVALID_JSON'); }
  }
  return baseType;
};

export const createDocumentUploadGrant = async ({ taskId, nodeId, routingSessionId, userId, contentType, sizeBytes, sha256 }) => {
  if (!mongoose.isValidObjectId(taskId) || !mongoose.isValidObjectId(nodeId) || !mongoose.isValidObjectId(routingSessionId)) {
    throw fail('Invalid task, node, or routing session identifier');
  }
  const baseType = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
  if (!INTELLIGENCE_DOCUMENT_MEDIA_TYPES.has(baseType)) throw fail(`Unsupported document content type '${baseType}'`);
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > INTELLIGENCE_DOCUMENT_MAX_BYTES) {
    throw fail(`Document size must be between 1 and ${INTELLIGENCE_DOCUMENT_MAX_BYTES} bytes`);
  }
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw fail('A valid lowercase SHA-256 hex digest is required');
  }
  const [task, node, route] = await Promise.all([
    TestingTask.findById(taskId),
    NodeDevice.findById(nodeId),
    RoutingSession.findById(routingSessionId),
  ]);
  if (!task || !node || !route) throw fail('Task, node, or route not found', 404, 'TASK_NOT_FOUND');
  if (task.serviceType !== 'INTELLIGENCE_DOCUMENT_FETCH') throw fail('Task is not an intelligence document fetch task');
  if (String(node.userId) !== String(userId) || String(route.nodeId) !== String(node._id) ||
      String(route.taskId) !== String(task._id) || String(task.assignedNodeId) !== String(node._id)) {
    throw fail('Node upload grant does not match assigned route', 403, 'FORBIDDEN');
  }
  if (!['assigned', 'running'].includes(task.status) || route.status !== 'active' || route.expiresAt <= new Date()) {
    throw fail('Task route is not active for document upload', 409, 'INACTIVE_ROUTE');
  }

  const existing = await DocumentArtifact.findOne({ taskId: task._id, status: { $in: ACTIVE_STATUSES } });
  if (existing) throw fail('A document upload grant is already active for this task', 409, 'DUPLICATE_ARTIFACT');

  const artifactId = crypto.randomBytes(16).toString('hex');
  const grantToken = crypto.randomBytes(32).toString('hex');
  const storageKey = `documents/${artifactId.slice(0, 2)}/${artifactId}.bin`;
  const grantExpiresAt = new Date(Date.now() + 5 * 60 * 1000);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const store = getIntelligenceObjectStore();

  await DocumentArtifact.create([{
    artifactId,
    taskId: task._id,
    routingSessionId: route._id,
    nodeId: node._id,
    nodeUserId: node.userId,
    clientId: task.clientId,
    contentType: baseType,
    sizeBytes,
    sha256,
    storageKey,
    storageProvider: store.mode,
    uploadGrantHash: digest(grantToken),
    grantExpiresAt,
    expiresAt,
  }]);

  return {
    artifactId,
    uploadToken: grantToken,
    uploadUrl: `/api/tasks/${task._id}/document-artifacts/${artifactId}`,
    contentType: baseType,
    maxBytes: INTELLIGENCE_DOCUMENT_MAX_BYTES,
    expiresAt: grantExpiresAt.toISOString(),
  };
};

export const storeDocumentUpload = async ({ taskId, artifactId, userId, grantToken, contentType, bytes }) => {
  if (!mongoose.isValidObjectId(taskId) || !isArtifactId(artifactId)) throw fail('Invalid document upload target');
  if (typeof grantToken !== 'string' || !grantToken) throw fail('Missing document upload grant token', 401, 'UNAUTHORIZED');
  const artifact = await DocumentArtifact.findOne({ taskId, artifactId }).select('+uploadGrantHash');
  if (!artifact || String(artifact.nodeUserId) !== String(userId)) throw fail('Document artifact not found', 404, 'ARTIFACT_NOT_FOUND');
  if (artifact.status !== 'pending') throw fail('Document artifact already uploaded or finalized', 409, 'DUPLICATE_ARTIFACT');
  if (artifact.grantExpiresAt <= new Date()) throw fail('Document upload grant expired', 410, 'GRANT_EXPIRED');

  const expected = Buffer.from(artifact.uploadGrantHash, 'hex');
  const provided = Buffer.from(digest(grantToken), 'hex');
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    throw fail('Invalid document upload grant token', 403, 'FORBIDDEN');
  }

  const baseType = inspectUploadedPayload(contentType, bytes);
  if (baseType !== artifact.contentType) throw fail('Uploaded Content-Type does not match upload grant');
  if (bytes.length !== artifact.sizeBytes) throw fail('Uploaded byte length does not match grant');
  if (digest(bytes) !== artifact.sha256) throw fail('Uploaded SHA-256 digest mismatch');

  const store = getIntelligenceObjectStore();
  await store.put(artifact.storageKey, bytes, { artifactId, taskId: String(taskId), contentType: baseType });

  const claimed = await DocumentArtifact.findOneAndUpdate(
    { _id: artifact._id, status: 'pending' },
    { $set: { status: 'stored', uploadedAt: new Date() } },
    { new: true }
  );
  if (!claimed) {
    await store.delete(artifact.storageKey).catch(() => {});
    throw fail('Document artifact state changed concurrently', 409, 'CONFLICT');
  }
  return {
    artifactId: claimed.artifactId,
    contentType: claimed.contentType,
    sizeBytes: claimed.sizeBytes,
    sha256: claimed.sha256,
  };
};

export const verifyAndRegisterDocumentArtifact = async ({ reference, taskId, nodeId, routingSessionId, taskResultId, session }) => {
  if (!reference || !isArtifactId(reference.artifactId)) throw fail('Invalid document artifact reference');
  const artifact = await DocumentArtifact.findOne({
    artifactId: reference.artifactId,
    taskId,
    nodeId,
    routingSessionId,
  }).session(session);
  if (!artifact) throw fail('Document artifact was not authorized for this task');
  if (!['stored', 'registered'].includes(artifact.status)) throw fail('Document artifact bytes have not been uploaded');
  if (artifact.contentType !== reference.contentType || artifact.sizeBytes !== reference.sizeBytes || artifact.sha256 !== reference.sha256) {
    throw fail('Document artifact metadata mismatch');
  }
  const store = getIntelligenceObjectStore();
  if (!(await store.exists(artifact.storageKey))) {
    throw fail('Document artifact bytes are missing from storage');
  }
  if (artifact.status === 'stored') {
    artifact.status = 'registered';
    artifact.taskResultId = taskResultId;
    artifact.registeredAt = new Date();
    await artifact.save({ session });
  }
  return artifact;
};

export const readDocumentArtifact = async ({ taskId, artifactId, userId, isAdmin = false }) => {
  if (!mongoose.isValidObjectId(taskId) || !isArtifactId(artifactId)) throw fail('Invalid document artifact reference');
  const [task, artifact] = await Promise.all([
    TestingTask.findById(taskId).select('clientId'),
    DocumentArtifact.findOne({ taskId, artifactId }),
  ]);
  if (!task || !artifact) throw fail('Document artifact not found', 404, 'ARTIFACT_NOT_FOUND');
  if (!isAdmin && String(task.clientId) !== String(userId)) throw fail('Forbidden', 403, 'FORBIDDEN');
  const bytes = await getIntelligenceObjectStore().get(artifact.storageKey);
  if (bytes.length !== artifact.sizeBytes || digest(bytes) !== artifact.sha256) {
    throw fail('Stored document integrity check failed', 500, 'INTEGRITY_ERROR');
  }
  return { bytes, contentType: artifact.contentType, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256, storageKey: artifact.storageKey };
};

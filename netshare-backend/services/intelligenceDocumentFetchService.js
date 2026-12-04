import {
  INTELLIGENCE_DOCUMENT_MAX_BYTES,
  INTELLIGENCE_DOCUMENT_MEDIA_TYPES,
} from './documentArtifactService.js';
import { PUBLIC_DATA_FETCH_MAX_BYTES } from './publicDataFetchService.js';
import { validatePublicCollectionUrl } from './intelligenceUrlService.js';

export const INTELLIGENCE_DOCUMENT_FETCH = 'INTELLIGENCE_DOCUMENT_FETCH';
export const INTELLIGENCE_DOCUMENT_FETCH_VERSION = 1;

const reject = (message, code = 'INVALID_INTELLIGENCE_DOCUMENT_FETCH') =>
  Object.assign(new Error(message), { code });

const allowedPayloadFields = new Set([
  'contractVersion', 'serviceType', 'taskId', 'routingSessionId', 'nodeId', 'executedAt',
  'success', 'successRate', 'statusCode', 'latencyMs', 'bandwidthUsedMB',
  'uploadBandwidthMB', 'packetLoss', 'targetRegion', 'resultData',
]);

const allowedResultFields = new Set([
  'schemaVersion', 'finalUrl', 'contentType', 'content', 'documentArtifact',
  'responseSizeBytes', 'httpStatus', 'ttfbMs', 'totalTimeMs', 'error',
]);

const mediaType = value => typeof value === 'string' ? value.split(';', 1)[0].trim().toLowerCase() : '';

export const validateIntelligenceDocumentTarget = async targetUrl => {
  const res = await validatePublicCollectionUrl(targetUrl, { allowHttp: true });
  if (!res.valid) throw reject(`Target rejected: ${res.reason}`, 'SECURITY_REJECTED');
  return res;
};

export const buildIntelligenceDocumentFetchRequest = (task, route) => ({
  contractVersion: INTELLIGENCE_DOCUMENT_FETCH_VERSION,
  serviceType: INTELLIGENCE_DOCUMENT_FETCH,
  taskId: String(task._id),
  routingSessionId: String(route._id),
  targetUrl: task.targetUrl,
  method: 'GET',
  maxResponseBytes: Math.min(INTELLIGENCE_DOCUMENT_MAX_BYTES, task.maxPageBytes || INTELLIGENCE_DOCUMENT_MAX_BYTES),
  acceptedMediaTypes: [...INTELLIGENCE_DOCUMENT_MEDIA_TYPES],
  redirectPolicy: 'public-http-https-validated',
  credentials: 'omit',
});

export const assertIntelligenceDocumentIdentity = (task, route, payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(k => !allowedPayloadFields.has(k)) ||
      payload.contractVersion !== INTELLIGENCE_DOCUMENT_FETCH_VERSION ||
      payload.serviceType !== INTELLIGENCE_DOCUMENT_FETCH ||
      String(payload.taskId) !== String(task._id) ||
      String(payload.routingSessionId) !== String(route._id) ||
      String(payload.nodeId) !== String(route.nodeId)) {
    throw reject('Intelligence document fetch binding mismatch', 'BINDING_MISMATCH');
  }
};

export const validateIntelligenceDocumentResult = async (task, route, payload) => {
  assertIntelligenceDocumentIdentity(task, route, payload);
  if (task.method !== 'GET' || task.executionLimit !== 1) throw reject('Invalid intelligence document fetch task');
  if (payload.successRate !== (payload.success ? 100 : 0)) {
    throw reject('Execution success rate mismatch');
  }
  const executedAt = new Date(payload.executedAt);
  if (!Number.isFinite(executedAt.getTime()) ||
      executedAt.getTime() < new Date(route.startedAt).getTime() - 60000 ||
      executedAt.getTime() > Date.now() + 60000) {
    throw reject('Invalid execution timestamp');
  }

  const data = payload.resultData;
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).some(k => !allowedResultFields.has(k)) ||
      data.schemaVersion !== INTELLIGENCE_DOCUMENT_FETCH_VERSION) {
    throw reject('Invalid intelligence document result schema');
  }
  if (!Number.isInteger(data.httpStatus) || data.httpStatus < 0 || data.httpStatus > 599) {
    throw reject('Invalid HTTP status');
  }
  if (!Number.isInteger(data.responseSizeBytes) || data.responseSizeBytes < 0 || data.responseSizeBytes > INTELLIGENCE_DOCUMENT_MAX_BYTES) {
    throw reject('Invalid response byte count');
  }
  if (!Number.isInteger(data.ttfbMs) || data.ttfbMs < 0 || data.ttfbMs > 300000 ||
      !Number.isInteger(data.totalTimeMs) || data.totalTimeMs < 0 || data.totalTimeMs > 300000) {
    throw reject('Invalid timing metrics');
  }

  let validatedFinalUrl = null;
  if (data.finalUrl != null) {
    const check = await validatePublicCollectionUrl(data.finalUrl, { allowHttp: true });
    if (!check.valid) throw reject(`Invalid final URL: ${check.reason}`, 'SECURITY_REJECTED');
    validatedFinalUrl = check.url;
  }

  if (payload.success) {
    if (data.httpStatus < 200 || data.httpStatus >= 300 || !validatedFinalUrl) {
      throw reject('Successful document fetch requires 2xx HTTP response and valid final URL');
    }
    const baseType = mediaType(data.contentType);
    if (!INTELLIGENCE_DOCUMENT_MEDIA_TYPES.has(baseType)) {
      throw reject(`Unsupported document media type '${baseType}'`);
    }
    const hasInline = typeof data.content === 'string' && data.content.length > 0;
    const hasArtifact = data.documentArtifact && typeof data.documentArtifact === 'object';
    if (!hasInline && !hasArtifact) {
      throw reject('Successful document fetch must include inline content or uploaded document artifact');
    }
    if (hasInline) {
      if (baseType === 'application/pdf') throw reject('PDF documents must use uploaded document artifact storage');
      if (Buffer.byteLength(data.content, 'utf8') > PUBLIC_DATA_FETCH_MAX_BYTES ||
          Buffer.byteLength(data.content, 'utf8') !== data.responseSizeBytes) {
        throw reject('Inline document size mismatch or exceeds 1 MiB');
      }
      if (baseType === 'application/json') {
        try { JSON.parse(data.content); } catch { throw reject('Invalid JSON payload'); }
      }
    }
  } else {
    if (data.content != null || data.documentArtifact != null) {
      throw reject('Failed document fetch cannot persist payload');
    }
  }

  return {
    schemaVersion: INTELLIGENCE_DOCUMENT_FETCH_VERSION,
    finalUrl: validatedFinalUrl || task.targetUrl,
    contentType: mediaType(data.contentType) || '',
    content: payload.success && typeof data.content === 'string' ? data.content : '',
    documentArtifact: payload.success && data.documentArtifact ? data.documentArtifact : null,
    responseSizeBytes: data.responseSizeBytes,
    httpStatus: data.httpStatus,
    ttfbMs: data.ttfbMs,
    totalTimeMs: data.totalTimeMs,
    executedAt,
    error: data.error == null ? null : String(data.error).slice(0, 1000),
  };
};

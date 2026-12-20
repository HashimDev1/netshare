// Real-device page-load runs for performance_testing (performanceProfile = 'pageload').
// The Android node loads the page in an isolated WebView and reports browser metrics,
// a bounded request log, device context and screenshot artifact references. Everything
// here treats that payload as untrusted: values are bounded, unknown keys are dropped and
// unsupported metrics stay null (never coerced to 0).

export const PAGE_LOAD_CONTRACT_VERSION = 1;
export const PAGE_LOAD_LIMITS = Object.freeze({
  maxRequests: 300,
  maxBytes: 15 * 1024 * 1024,
  timeoutMs: 30000,
  maxFrames: 10,
  maxRecordedRequests: 350,
});

const RESOURCE_TYPES = new Set([
  'document', 'script', 'stylesheet', 'image', 'font', 'media', 'json', 'text', 'redirect', 'other',
]);
const LIMIT_NAMES = new Set(['maxRequests', 'maxBytes', 'timeout', 'trafficBudget']);
const INJECTION_METHODS = new Set(['document_start', 'page_started', 'none']);
const RAM_CLASSES = new Set(['<=2GB', '2-4GB', '4-8GB', '>8GB']);
const NETWORK_TYPES = new Set(['wifi', 'cellular', 'ethernet']);
const SUPPORTED_ENTRY_TYPES = ['paint', 'largest-contentful-paint', 'layout-shift', 'longtask'];
const CREDENTIAL_KEY = /(?:token|api[_-]?key|password|secret|credential|signature|auth|session)/i;

const reject = (message, code = 'INVALID_PAGE_LOAD_RESULT') =>
  Object.assign(new Error(message), { status: 400, statusCode: 400, code, isOperational: true });

export const isPageLoadTask = task => task?.serviceType === 'performance_testing' &&
  task?.performanceProfile === 'pageload' &&
  !['cloud', 'external'].includes(task?.executionSource ?? 'node');

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const intIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const numIn = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const shortText = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : null);

/** Optional bounded number: null/undefined -> null, otherwise must be in range. */
const optionalNumber = (value, min, max, label, round = true) => {
  if (value === null || value === undefined) return null;
  if (!numIn(value, min, max)) throw reject(`Invalid page-load ${label}`);
  return round ? Math.round(value) : Math.round(value * 10000) / 10000;
};

/** Drop query values (keep keys) and fragments so stored URLs never carry tokens. */
export const stripUrlForStorage = (value, maxLength = 300) => {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    url.hash = '';
    const keys = [...url.searchParams.keys()];
    url.search = keys.length ? `?${[...new Set(keys)].map(key => `${encodeURIComponent(key)}=`).join('&')}` : '';
    return url.toString().slice(0, maxLength);
  } catch {
    return shortText(value.split(/[?#]/, 1)[0], maxLength);
  }
};

export const assertPageLoadDispatchable = task => {
  const url = new URL(task.targetUrl);
  if (url.protocol !== 'https:' || (url.port && url.port !== '443')) {
    throw Object.assign(new Error('Real-device page load requires an HTTPS target on port 443'), { code: 'INVALID_TASK' });
  }
  if ((task.method || 'GET').toUpperCase() !== 'GET') {
    throw Object.assign(new Error('Real-device page load only supports GET'), { code: 'UNSUPPORTED_METHOD' });
  }
  if (task.executionLimit !== 1) {
    throw Object.assign(new Error('Real-device page load requires one execution'), { code: 'INVALID_TASK' });
  }
};

/** Server-authored limits sent in the task envelope; the phone clamps to its own hard caps too. */
export const buildPageLoadRequest = () => ({
  contractVersion: PAGE_LOAD_CONTRACT_VERSION,
  maxRequests: PAGE_LOAD_LIMITS.maxRequests,
  maxBytes: PAGE_LOAD_LIMITS.maxBytes,
  timeoutMs: PAGE_LOAD_LIMITS.timeoutMs,
  captureFilmstrip: true,
});

const validateMetrics = raw => {
  const metrics = isPlainObject(raw) ? raw : {};
  const lcpElement = isPlainObject(metrics.lcpElement) ? {
    tag: shortText(metrics.lcpElement.tag, 32),
    id: shortText(metrics.lcpElement.id, 80),
    className: shortText(metrics.lcpElement.className, 120),
  } : null;
  const supported = {};
  if (isPlainObject(metrics.supported)) {
    for (const key of SUPPORTED_ENTRY_TYPES) {
      if (typeof metrics.supported[key] === 'boolean') supported[key] = metrics.supported[key];
    }
  }
  return {
    ttfbMs: optionalNumber(metrics.ttfbMs, 0, 120000, 'TTFB'),
    fcpMs: optionalNumber(metrics.fcpMs, 0, 120000, 'FCP'),
    lcpMs: optionalNumber(metrics.lcpMs, 0, 120000, 'LCP'),
    lcpElement,
    cls: optionalNumber(metrics.cls, 0, 100, 'CLS', false),
    tbtApproxMs: optionalNumber(metrics.tbtApproxMs, 0, 120000, 'TBT'),
    domContentLoadedMs: optionalNumber(metrics.domContentLoadedMs, 0, 120000, 'DOMContentLoaded'),
    loadMs: optionalNumber(metrics.loadMs, 0, 120000, 'load'),
    domElements: metrics.domElements === null || metrics.domElements === undefined
      ? null
      : (intIn(metrics.domElements, 0, 1_000_000) ? metrics.domElements : (() => { throw reject('Invalid DOM element count'); })()),
    supported,
  };
};

const validateRequest = (raw, maxBytes) => {
  if (!isPlainObject(raw) || typeof raw.url !== 'string' || raw.url.length > 2048) throw reject('Invalid page-load request record');
  const method = typeof raw.method === 'string' && /^[A-Z]{1,10}$/.test(raw.method) ? raw.method : null;
  if (!method) throw reject('Invalid page-load request method');
  if (raw.statusCode !== null && raw.statusCode !== undefined && !intIn(raw.statusCode, 0, 599)) {
    throw reject('Invalid page-load request status');
  }
  if (raw.encodedBytes !== null && raw.encodedBytes !== undefined && !intIn(raw.encodedBytes, 0, maxBytes)) {
    throw reject('Invalid page-load request size');
  }
  const blocked = raw.blocked === true;
  return {
    url: stripUrlForStorage(raw.url),
    method,
    statusCode: raw.statusCode ?? null,
    resourceType: RESOURCE_TYPES.has(raw.resourceType) ? raw.resourceType : (blocked ? null : 'other'),
    mimeType: shortText(raw.mimeType, 100),
    startMs: optionalNumber(raw.startMs, 0, 120000, 'request start'),
    ttfbMs: optionalNumber(raw.ttfbMs, 0, 120000, 'request TTFB'),
    endMs: optionalNumber(raw.endMs, 0, 120000, 'request end'),
    encodedBytes: raw.encodedBytes ?? null,
    contentEncoding: shortText(raw.contentEncoding, 40),
    cacheControl: shortText(raw.cacheControl, 200),
    fromCache: raw.fromCache === true,
    blocked,
    reason: blocked ? shortText(raw.reason, 80) : null,
    viaTunnel: raw.viaTunnel === true,
  };
};

const validateDevice = raw => {
  const device = isPlainObject(raw) ? raw : {};
  return {
    model: shortText(device.model, 80),
    androidVersion: shortText(device.androidVersion, 20),
    sdkInt: intIn(device.sdkInt, 21, 100) ? device.sdkInt : null,
    webViewVersion: shortText(device.webViewVersion, 40),
    cpuCores: intIn(device.cpuCores, 1, 128) ? device.cpuCores : null,
    ramClass: RAM_CLASSES.has(device.ramClass) ? device.ramClass : null,
    networkType: NETWORK_TYPES.has(device.networkType) ? device.networkType : null,
    widthCssPx: intIn(device.widthCssPx, 100, 4000) ? device.widthCssPx : null,
    heightCssPx: intIn(device.heightCssPx, 100, 8000) ? device.heightCssPx : null,
    devicePixelRatio: numIn(device.devicePixelRatio, 0.5, 6) ? Math.round(device.devicePixelRatio * 100) / 100 : null,
  };
};

const REFERENCE_KEYS = 'artifactId,contentType,sha256,sizeBytes';
const validateReference = (raw, contentTypes, maxBytes) => {
  const reference = {
    artifactId: raw?.artifactId, contentType: raw?.contentType, sizeBytes: raw?.sizeBytes, sha256: raw?.sha256,
  };
  if (typeof reference.artifactId !== 'string' || !/^[a-f0-9]{32}$/.test(reference.artifactId) ||
      !contentTypes.includes(reference.contentType) || !intIn(reference.sizeBytes, 1, maxBytes) ||
      typeof reference.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(reference.sha256)) {
    throw reject('Invalid page-load screenshot reference', 'ARTIFACT_UNAVAILABLE');
  }
  return reference;
};

/** Server-side roll-up of the request log; never trusts client-side totals for the summary. */
export const summariseResources = (requests, targetUrl) => {
  let targetHost = null;
  try { targetHost = new URL(targetUrl).hostname.toLowerCase(); } catch { /* ignore */ }
  const byType = {};
  let thirdPartyRequests = 0;
  let blockedRequests = 0;
  let tunnelRequests = 0;
  let transferredBytes = 0;
  for (const request of requests) {
    if (request.blocked) { blockedRequests += 1; continue; }
    const type = request.resourceType || 'other';
    byType[type] ??= { count: 0, bytes: 0 };
    byType[type].count += 1;
    byType[type].bytes += request.encodedBytes ?? 0;
    transferredBytes += request.encodedBytes ?? 0;
    if (request.viaTunnel) tunnelRequests += 1;
    try {
      if (targetHost && new URL(request.url).hostname.toLowerCase() !== targetHost) thirdPartyRequests += 1;
    } catch { /* unparsable URLs are not counted as third party */ }
  }
  return {
    byType,
    recordedRequests: requests.length,
    completedRequests: requests.length - blockedRequests,
    blockedRequests,
    thirdPartyRequests,
    tunnelRequests,
    directRequests: requests.length - blockedRequests - tunnelRequests,
    transferredBytes,
  };
};

export const validatePageLoadResult = async (
  task,
  route,
  payload,
  { verifyScreenshotArtifact = async () => false, maxFrameBytes = 256 * 1024, maxFinalBytes = 2 * 1024 * 1024 } = {},
) => {
  if (payload?.performanceProfile !== 'pageload') throw reject('Result is not a page-load result', 'BINDING_MISMATCH');
  if (payload.nodeId && String(payload.nodeId) !== String(route.nodeId)) throw reject('Node mismatch', 'BINDING_MISMATCH');
  const data = payload.resultData?.pageLoad;
  if (!isPlainObject(data) || data.contractVersion !== PAGE_LOAD_CONTRACT_VERSION) {
    throw reject('Unsupported page-load contract version');
  }
  if (!intIn(data.httpStatus, 0, 599) || data.httpStatus !== payload.statusCode) {
    throw reject('Page-load HTTP status does not match the result summary');
  }
  if (payload.success && (data.httpStatus < 200 || data.httpStatus >= 400)) {
    throw reject('Successful page load must have a successful main-document status');
  }
  let finalUrl = null;
  if (data.finalUrl !== null && data.finalUrl !== undefined) {
    let parsed;
    try { parsed = new URL(data.finalUrl); } catch { throw reject('Invalid page-load final URL'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || data.finalUrl.length > 2048) {
      throw reject('Invalid page-load final URL');
    }
    if ([...parsed.searchParams.keys()].some(key => CREDENTIAL_KEY.test(key))) {
      throw reject('Final URL contains credential-like parameters');
    }
    finalUrl = stripUrlForStorage(data.finalUrl, 2048);
  }

  const maxBytes = PAGE_LOAD_LIMITS.maxBytes;
  if (!Array.isArray(data.requests) || data.requests.length > PAGE_LOAD_LIMITS.maxRecordedRequests) {
    throw reject('Invalid page-load request log');
  }
  const requests = data.requests.map(request => validateRequest(request, maxBytes));
  // One in-flight response may overshoot the byte cap before the phone cancels the load.
  if (!intIn(data.totalBytes, 0, maxBytes + 4 * 1024 * 1024) || !intIn(data.totalRequests, 0, 1000)) {
    throw reject('Invalid page-load totals');
  }
  if (typeof payload.bandwidthUsedMB === 'number' && payload.bandwidthUsedMB + 0.01 < data.totalBytes / (1024 * 1024)) {
    throw reject('Reported bandwidth is lower than the page-load transfer');
  }
  const limitsHit = Array.isArray(data.limitsHit)
    ? [...new Set(data.limitsHit.filter(name => LIMIT_NAMES.has(name)))]
    : [];

  const expected = { taskId: task._id, nodeId: route.nodeId, routingSessionId: route._id };
  let finalScreenshotArtifact = null;
  if (data.finalScreenshotArtifact !== null && data.finalScreenshotArtifact !== undefined) {
    if (!isPlainObject(data.finalScreenshotArtifact) ||
        Object.keys(data.finalScreenshotArtifact).sort().join(',') !== REFERENCE_KEYS) {
      throw reject('Invalid page-load screenshot reference', 'ARTIFACT_UNAVAILABLE');
    }
    finalScreenshotArtifact = validateReference(data.finalScreenshotArtifact, ['image/png'], maxFinalBytes);
    if (!await verifyScreenshotArtifact(finalScreenshotArtifact, { ...expected, role: 'final' })) {
      throw reject('Final screenshot is not registered to this task and route', 'ARTIFACT_UNAVAILABLE');
    }
  }
  if (data.filmstrip !== undefined && data.filmstrip !== null && !Array.isArray(data.filmstrip)) {
    throw reject('Invalid page-load filmstrip');
  }
  const rawFrames = data.filmstrip ?? [];
  if (rawFrames.length > PAGE_LOAD_LIMITS.maxFrames) throw reject('Too many filmstrip frames');
  const seenIndexes = new Set();
  const filmstrip = [];
  for (const frame of rawFrames) {
    if (!isPlainObject(frame) || !intIn(frame.frameIndex, 0, PAGE_LOAD_LIMITS.maxFrames - 1) ||
        seenIndexes.has(frame.frameIndex) ||
        (frame.timingMs !== null && frame.timingMs !== undefined && !intIn(frame.timingMs, 0, 60000))) {
      throw reject('Invalid filmstrip frame');
    }
    seenIndexes.add(frame.frameIndex);
    const reference = validateReference(frame, ['image/jpeg', 'image/webp'], maxFrameBytes);
    if (!await verifyScreenshotArtifact(reference, { ...expected, role: 'frame', frameIndex: frame.frameIndex })) {
      throw reject('Filmstrip frame is not registered to this task and route', 'ARTIFACT_UNAVAILABLE');
    }
    filmstrip.push({ ...reference, frameIndex: frame.frameIndex, timingMs: frame.timingMs ?? null });
  }
  filmstrip.sort((a, b) => a.frameIndex - b.frameIndex);
  if (!payload.success && (finalScreenshotArtifact || filmstrip.length)) {
    throw reject('Failed page loads must not reference screenshots');
  }

  return {
    contractVersion: PAGE_LOAD_CONTRACT_VERSION,
    finalUrl,
    httpStatus: data.httpStatus,
    injectionMethod: INJECTION_METHODS.has(data.injectionMethod) ? data.injectionMethod : 'none',
    metrics: validateMetrics(data.metrics),
    requests,
    totalRequests: data.totalRequests,
    totalBytes: data.totalBytes,
    limitsHit,
    pageFinishedMs: optionalNumber(data.pageFinishedMs, 0, 120000, 'page finished time'),
    device: validateDevice(data.device),
    finalScreenshotArtifact,
    filmstrip,
    resourceSummary: summariseResources(requests, task.targetUrl),
    artifactError: shortText(data.artifactError, 300),
    error: shortText(data.error, 500),
    sourceNodeId: route.nodeId,
    executedAt: (() => {
      const date = new Date(payload.executedAt);
      return Number.isFinite(date.getTime()) ? date : new Date();
    })(),
  };
};

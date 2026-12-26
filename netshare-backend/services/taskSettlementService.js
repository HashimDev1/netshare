import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import NodeDevice from '../models/NodeDevice.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import ParticipationSession from '../models/ParticipationSession.js';
import MlShadowEvaluation from '../models/MlShadowEvaluation.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { addCredits, refundCredits, refundFailedTaskCredits } from './walletService.js';
import { calculateExecutionSettlement } from './rewardService.js';
import PricingPolicy from '../models/PricingPolicy.js';
import { formatCredits } from './creditPrecision.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import CreditTransaction from '../models/CreditTransaction.js';
import { closePeer } from './webrtcPeerService.js';
import config from '../config/env.js';
import { recordAlert } from './anomalyService.js';
import logger from '../lib/logger.js';
import { PUBLIC_DATA_FETCH, PUBLIC_DATA_FETCH_VERSION, assertPublicDataFetchIdentity, validatePublicDataFetchResult } from './publicDataFetchService.js';
import {
  BROWSER_PAGE_INSPECT, BROWSER_PAGE_INSPECT_VERSION,
  assertBrowserPageInspectIdentity, validateBrowserPageInspectResult,
} from './browserPageInspectService.js';
import { isPageLoadTask, validatePageLoadResult } from './pageLoadService.js';
import {
  cleanupScreenshotArtifactsForTask,
  registerScreenshotArtifact,
  verifyScreenshotArtifact,
} from './screenshotArtifactService.js';
import { settleRegionalUptimeRun } from './regionalUptimeMonitorService.js';
import { settleContentChangeRun } from './contentChangeMonitorService.js';
import { settleEcommerceObservation } from './ecommerceMonitorService.js';
import { settleSslCertificateRun } from './sslCertificateMonitorService.js';
import {
  SSL_CERTIFICATE_CHECK, SSL_CERTIFICATE_CHECK_VERSION,
  assertSslCheckIdentity, validateSslCheckResult,
} from './sslCheckService.js';
import {
  ACCESSIBILITY_HTML_MAX_SAMPLE_BYTES,
  analyzeAccessibilityHtml,
  buildAccessibilityReportFromLegacy,
} from './accessibilityAnalysisService.js';
import {
  INTELLIGENCE_DOCUMENT_FETCH,
  INTELLIGENCE_DOCUMENT_FETCH_VERSION,
  assertIntelligenceDocumentIdentity,
  validateIntelligenceDocumentResult,
} from './intelligenceDocumentFetchService.js';
import { verifyAndRegisterDocumentArtifact } from './documentArtifactService.js';
import {
  settleIntelligenceTaskTransaction,
  finalizeSettledIntelligenceDocument,
  finalizeSettledProjectServiceTask,
} from './intelligenceCollectionService.js';
import { resolveTrustedTaskProvenance } from '../lib/dataProvenance.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import { notifyAndPush, emitUserEvent, emitNodeAvailabilityUpdate } from './notificationService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import { getDevLocalhostDeviceRegion, isEligibleDevLocalhostNode } from '../config/localhostDevHelper.js';

const invalid = (message, code = 'INVALID_RESULT') => Object.assign(new Error(message), { code });

const finiteMetric = (value, max) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
const shortText = (value, max = 1000) => value == null ? null : String(value).slice(0, max);
export const storedTunEvidence = value => {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('Invalid TUN evidence');
  const counters = {};
  for (const key of ['bytesInDelta', 'bytesOutDelta', 'packetsInDelta', 'packetsOutDelta']) {
    if (value[key] == null) { counters[key] = null; continue; }
    if (!Number.isSafeInteger(value[key]) || !finiteMetric(value[key], 1024 ** 4)) throw invalid('Invalid TUN counter');
    counters[key] = value[key];
  }
  return { active: value.active === true, confirmed: value.confirmed === true, ...counters };
};
const safeError = value => shortText(value)?.replace(/([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+/gi, '$1[redacted]')
  .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');

const validatedResultData = (task, node, data) => {
  if (data?.schemaVersion !== 2) {
    const legacy = data && typeof data === 'object' ? data : {};
    return {
      targetRegion: task.targetRegion, nodeRegion: node.region,
      responseSizeBytes: finiteMetric(legacy.responseSizeBytes, 1024 * 1024 * 1024) ? legacy.responseSizeBytes : null,
      contentType: shortText(legacy.contentType, 200),
      ttfbMs: finiteMetric(legacy.ttfbMs, 300000) ? legacy.ttfbMs : null,
      totalTimeMs: finiteMetric(legacy.totalTimeMs, 300000) ? legacy.totalTimeMs : null,
      error: safeError(legacy.error),
    };
  }
  const records = data.executions;
  if (!Array.isArray(records) || records.length > task.executionLimit || records.length > 100 ||
    data.requestedExecutions !== task.executionLimit || data.attemptedExecutions !== records.length ||
    !Number.isInteger(data.completedExecutions) || data.completedExecutions < 0 ||
    data.completedExecutions > records.length || !finiteMetric(data.totalDurationMs, 300000)) {
    throw invalid('Invalid execution records');
  }
  const target = new URL(task.targetUrl);
  const safeRecords = records.map((record, index) => {
    if (record?.execution !== index + 1 || typeof record.success !== 'boolean' ||
      !Number.isInteger(record.statusCode) || !finiteMetric(record.statusCode, 599) ||
      (record.latencyMs != null && !finiteMetric(record.latencyMs, 300000)) ||
      (record.responseSizeBytes != null && !finiteMetric(record.responseSizeBytes, 1024 * 1024 * 1024)) ||
      (record.downloadBandwidthMB != null && !finiteMetric(record.downloadBandwidthMB, 1024)) ||
      (record.uploadBandwidthMB != null && !finiteMetric(record.uploadBandwidthMB, 1024))) {
      throw invalid('Invalid execution record metrics');
    }
    let finalUrl = null;
    if (record.finalUrl != null) {
      if (typeof record.finalUrl !== 'string' || record.finalUrl.length > 2048) throw invalid('Invalid final URL');
      let parsed;
      try { parsed = new URL(record.finalUrl); } catch { throw invalid('Invalid final URL'); }
      if (parsed.protocol !== target.protocol || parsed.host !== target.host || parsed.username || parsed.password) {
        throw invalid('Final URL escaped the authorized target');
      }
      if ([...parsed.searchParams.keys()].some(key => /(?:token|api[_-]?key|password|secret|credential|signature|auth)/i.test(key))) {
        throw invalid('Final URL contains credential-like parameters');
      }
      finalUrl = parsed.toString();
    }
    const startedAt = record.startedAt == null ? null : new Date(record.startedAt);
    const completedAt = record.completedAt == null ? null : new Date(record.completedAt);
    if ((startedAt && !Number.isFinite(startedAt.getTime())) ||
      (completedAt && !Number.isFinite(completedAt.getTime()))) throw invalid('Invalid execution timestamp');
    const evidence = record.serviceEvidence;
    return {
      execution: record.execution, startedAt: startedAt?.toISOString() ?? null,
      completedAt: completedAt?.toISOString() ?? null, success: record.success,
      statusCode: record.statusCode, finalUrl,
      contentType: shortText(record.contentType, 200), latencyMs: record.latencyMs ?? null,
      responseSizeBytes: record.responseSizeBytes ?? null,
      downloadBandwidthMB: record.downloadBandwidthMB ?? null,
      uploadBandwidthMB: record.uploadBandwidthMB ?? null,
      tunForwarding: storedTunEvidence(record.tunForwarding),
      ttfbMs: finiteMetric(record.ttfbMs, 300000) ? record.ttfbMs : null,
      ...(finiteMetric(record.dnsLookupMs, 300000) ? { dnsLookupMs: record.dnsLookupMs } : {}),
      ...(finiteMetric(record.tcpConnectMs, 300000) ? { tcpConnectMs: record.tcpConnectMs } : {}),
      ...(finiteMetric(record.tlsHandshakeMs, 300000) ? { tlsHandshakeMs: record.tlsHandshakeMs } : {}),
      ...(finiteMetric(record.contentDownloadMs, 300000) ? { contentDownloadMs: record.contentDownloadMs } : {}),
      ...(Number.isInteger(record.redirectCount) && finiteMetric(record.redirectCount, 20) ? { redirectCount: record.redirectCount } : {}),
      ...(record.failureCategory != null ? { failureCategory: shortText(record.failureCategory, 40) } : {}),
      serviceEvidence: evidence && typeof evidence === 'object' ? {
        contentLanguage: shortText(evidence.contentLanguage, 100),
        htmlLanguage: shortText(evidence.htmlLanguage, 100),
        metaLanguage: evidence.metaLanguage != null ? shortText(evidence.metaLanguage, 100) : undefined,
        textDirection: evidence.textDirection != null ? shortText(evidence.textDirection, 16) : undefined,
        ...(Number.isInteger(evidence.hreflangCount) && finiteMetric(evidence.hreflangCount, 1000)
          ? { hreflangCount: evidence.hreflangCount }
          : {}),
        ...(Array.isArray(evidence.hreflangLocales) && evidence.hreflangLocales.length > 0
          ? {
            hreflangLocales: evidence.hreflangLocales
              .map(locale => shortText(locale, 32))
              .filter(Boolean)
              .slice(0, 25),
          }
          : {}),
        responseHeaders: evidence.responseHeaders && typeof evidence.responseHeaders === 'object'
          ? Object.fromEntries(['content-language', 'content-type', 'vary'].filter(key => typeof evidence.responseHeaders[key] === 'string')
            .map(key => [key, shortText(evidence.responseHeaders[key], 500)])) : null,
        httpReachable: evidence.httpReachable === true,
        httpSuccess: evidence.httpSuccess === true,
        ...(typeof evidence.hasHtmlLang === 'boolean' ? { hasHtmlLang: evidence.hasHtmlLang } : {}),
        ...(typeof evidence.hasDocumentTitle === 'boolean' ? { hasDocumentTitle: evidence.hasDocumentTitle } : {}),
        ...(typeof evidence.hasMainLandmark === 'boolean' ? { hasMainLandmark: evidence.hasMainLandmark } : {}),
        ...(typeof evidence.hasViewportMeta === 'boolean' ? { hasViewportMeta: evidence.hasViewportMeta } : {}),
        ...(typeof evidence.hasH1Heading === 'boolean' ? { hasH1Heading: evidence.hasH1Heading } : {}),
        ...(typeof evidence.hasSkipLink === 'boolean' ? { hasSkipLink: evidence.hasSkipLink } : {}),
        ...(Number.isInteger(evidence.imageCount) && finiteMetric(evidence.imageCount, 100000)
          ? { imageCount: evidence.imageCount }
          : {}),
        ...(Number.isInteger(evidence.imagesMissingAlt) && finiteMetric(evidence.imagesMissingAlt, 100000)
          ? { imagesMissingAlt: evidence.imagesMissingAlt }
          : {}),
        ...(Number.isInteger(evidence.imagesEmptyAltCount) && finiteMetric(evidence.imagesEmptyAltCount, 100000)
          ? { imagesEmptyAltCount: evidence.imagesEmptyAltCount }
          : {}),
        ...(Number.isInteger(evidence.navCount) && finiteMetric(evidence.navCount, 10000)
          ? { navCount: evidence.navCount }
          : {}),
        ...(Number.isInteger(evidence.headerCount) && finiteMetric(evidence.headerCount, 10000)
          ? { headerCount: evidence.headerCount }
          : {}),
        ...(Number.isInteger(evidence.footerCount) && finiteMetric(evidence.footerCount, 10000)
          ? { footerCount: evidence.footerCount }
          : {}),
        ...(Number.isInteger(evidence.unlabeledFormFields) && finiteMetric(evidence.unlabeledFormFields, 100000)
          ? { unlabeledFormFields: evidence.unlabeledFormFields }
          : {}),
        ...(Number.isInteger(evidence.positiveTabIndexCount) && finiteMetric(evidence.positiveTabIndexCount, 100000)
          ? { positiveTabIndexCount: evidence.positiveTabIndexCount }
          : {}),
        ...(typeof evidence.htmlLangValue === 'string' && evidence.htmlLangValue.trim()
          ? { htmlLangValue: shortText(evidence.htmlLangValue, 48) }
          : {}),
        ...(typeof evidence.viewportContent === 'string' && evidence.viewportContent.trim()
          ? { viewportContent: shortText(evidence.viewportContent, 200) }
          : {}),
        ...(typeof evidence.documentTitleText === 'string' && evidence.documentTitleText.trim()
          ? { documentTitleText: shortText(evidence.documentTitleText, 200) }
          : {}),
        ...(Number.isInteger(evidence.h1Count) && finiteMetric(evidence.h1Count, 10000)
          ? { h1Count: evidence.h1Count }
          : {}),
        ...(Number.isInteger(evidence.emptyLinkCount) && finiteMetric(evidence.emptyLinkCount, 100000)
          ? { emptyLinkCount: evidence.emptyLinkCount }
          : {}),
        ...(Number.isInteger(evidence.emptyButtonCount) && finiteMetric(evidence.emptyButtonCount, 100000)
          ? { emptyButtonCount: evidence.emptyButtonCount }
          : {}),
        ...(Number.isInteger(evidence.duplicateIdCount) && finiteMetric(evidence.duplicateIdCount, 100000)
          ? { duplicateIdCount: evidence.duplicateIdCount }
          : {}),
        ...(Number.isInteger(evidence.ariaIssueCount) && finiteMetric(evidence.ariaIssueCount, 100000)
          ? { ariaIssueCount: evidence.ariaIssueCount }
          : {}),
        ...(typeof evidence.htmlTruncated === 'boolean' ? { htmlTruncated: evidence.htmlTruncated } : {}),
        ...(finiteMetric(evidence.totalResponseBytes, 1024 * 1024 * 1024)
          ? { totalResponseBytes: evidence.totalResponseBytes }
          : {}),
        ...(finiteMetric(evidence.ttfbMs, 300000) ? { ttfbMs: evidence.ttfbMs } : {}),
        ...(finiteMetric(evidence.dnsLookupMs, 300000) ? { dnsLookupMs: evidence.dnsLookupMs } : {}),
        ...(finiteMetric(evidence.tcpConnectMs, 300000) ? { tcpConnectMs: evidence.tcpConnectMs } : {}),
        ...(finiteMetric(evidence.tlsHandshakeMs, 300000) ? { tlsHandshakeMs: evidence.tlsHandshakeMs } : {}),
        ...(finiteMetric(evidence.contentDownloadMs, 300000) ? { contentDownloadMs: evidence.contentDownloadMs } : {}),
        ...(Number.isInteger(evidence.redirectCount) && finiteMetric(evidence.redirectCount, 20) ? { redirectCount: evidence.redirectCount } : {}),
        ...(finiteMetric(evidence.throughputBytesPerSec, 1024 * 1024 * 1024)
          ? { throughputBytesPerSec: evidence.throughputBytesPerSec }
          : {}),
        responseSizeBytes: finiteMetric(evidence.responseSizeBytes, 1024 * 1024 * 1024) ? evidence.responseSizeBytes : null,
        durationMs: finiteMetric(evidence.durationMs, 300000) ? evidence.durationMs : null,
      } : null,
      error: safeError(record.error),
    };
  });
  if (safeRecords.filter(record => record.success).length !== data.completedExecutions) {
    throw invalid('Execution success count mismatch');
  }
  return {
    schemaVersion: 2, serviceType: task.serviceType, method: task.method || 'GET',
    targetRegion: task.targetRegion, nodeRegion: node.region,
    requestedExecutions: task.executionLimit, attemptedExecutions: safeRecords.length,
    completedExecutions: data.completedExecutions, totalDurationMs: data.totalDurationMs,
    averageLatencyMs: finiteMetric(data.averageLatencyMs, 300000) ? data.averageLatencyMs : null,
    totalResponseSizeBytes: finiteMetric(data.totalResponseSizeBytes, 1024 * 1024 * 1024) ? data.totalResponseSizeBytes : null,
    packetLossMeasured: false, executions: safeRecords, error: safeError(data.error),
  };
};

// Every persisted effect commits together. A crash cannot leave a result without
// its reward, or a reward without its result. Mongo retries write conflicts.
export const settleTaskResult = async (routingSessionId, payload) => {
  if (!payload?.taskId || !routingSessionId) throw invalid('Task and routing session are required', 'SESSION_REQUIRED');
  if (typeof payload.success !== 'boolean') throw invalid('Explicit success is required');
  const bandwidth = payload.bandwidthUsedMB ?? payload.downloadBandwidthMB;
  const latency = payload.latencyMs;
  const upload = payload.uploadBandwidthMB ?? 0;
  const successRate = payload.successRate ?? (payload.success ? 100 : 0);
  const packetLoss = payload.packetLoss ?? null;
  const statusCode = payload.statusCode;
  for (const [name, value, max] of [['bandwidth', bandwidth, 1024], ['latency', latency, 300000],
  ['upload', upload, 1024], ['successRate', successRate, 100], ['packetLoss', packetLoss, 100],
  ['statusCode', statusCode, 599]]) {
    if (name === 'packetLoss' && value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) throw invalid(`Invalid ${name}`);
  }
  const isSslCertObservation = Boolean(payload.success && payload.resultData?.fingerprintSha256 && payload.statusCode === 0);
  if (!Number.isInteger(statusCode) || (payload.success && !isSslCertObservation && (statusCode < 200 || statusCode >= 400))) {
    throw invalid('Successful result must contain a successful HTTP status');
  }

  const activePolicy = await PricingPolicy.findOne({ isActive: true }).sort({ updatedAt: -1 }).lean();
  let outcome;
  try {
    outcome = await runTransaction(async transaction => {
      const task = await TestingTask.findById(payload.taskId).session(transaction);
      if (!task) throw invalid('Task not found', 'TASK_NOT_FOUND');
      const route = await RoutingSession.findById(routingSessionId).session(transaction);
      if (!route) throw invalid('RoutingSession not found', 'SESSION_NOT_FOUND');
      if (String(route.taskId) !== String(task._id) || String(route.clientId) !== String(task.clientId) ||
        !task.assignedNodeId || String(route.nodeId) !== String(task.assignedNodeId)) {
        throw invalid('Task result does not match RoutingSession identity bindings', 'BINDING_MISMATCH');
      }
      if ((payload.routingSessionId && String(payload.routingSessionId) !== String(route._id)) ||
        (payload.targetRegion && payload.targetRegion !== task.targetRegion)) {
        throw invalid('Result payload does not match the assigned route', 'BINDING_MISMATCH');
      }
      if (task.serviceType === PUBLIC_DATA_FETCH) assertPublicDataFetchIdentity(task, route, payload);
      if (task.serviceType === BROWSER_PAGE_INSPECT) assertBrowserPageInspectIdentity(task, route, payload);
      if (task.serviceType === SSL_CERTIFICATE_CHECK) assertSslCheckIdentity(task, route, payload);
      if (task.serviceType === INTELLIGENCE_DOCUMENT_FETCH) assertIntelligenceDocumentIdentity(task, route, payload);
      const existing = await TaskResult.findOne({ taskId: task._id }).session(transaction);
      if (existing) return { taskResult: existing, settled: false };
      if (!['assigned', 'running'].includes(task.status) || ['failed', 'expired', 'completed'].includes(route.status) ||
        route.expiresAt <= new Date() || (config.isProduction && route.status !== 'active')) {
        throw invalid('Task route is not active', 'INACTIVE_ROUTE');
      }
      const node = await NodeDevice.findById(route.nodeId).session(transaction);
      if (!node) throw invalid('Node not found', 'NODE_NOT_FOUND');

      // Guard against mid-task region or incompatible VPN transitions while
      // allowing same-country network re-probes or Wi-Fi/Cellular handoffs to succeed.
      const revisionAtDispatch = Number(route.networkRevisionAtDispatch || 0);
      const currentRevision = Number(node.networkRevision || 0);
      const expectedCountryCode = String(route.expectedCountryCode || 'UNKNOWN').toUpperCase();
      const expectedExternalVpn = Boolean(route.expectedExternalVpn);
      const currentExternalVpn = Boolean(node.externalVpnDetected);
      const directOnlyRequired =
        task.connectionRequirement === 'direct_only' || task.serviceType === BROWSER_PAGE_INSPECT;

      const devLocalhostFallback = isEligibleDevLocalhostNode(node)
        ? (node.deviceObservedCountryCode && node.deviceObservedCountryCode !== 'UNKNOWN' &&
          node.deviceObservedCountryName && node.deviceObservedCountryName !== 'Unknown'
          ? {
            countryCode: String(node.deviceObservedCountryCode).toUpperCase(),
            countryName: node.deviceObservedCountryName,
          }
          : getDevLocalhostDeviceRegion(resolveSupportedCountry))
        : null;
      const freshVerifiedEgress = Boolean(
        node.egressVerified &&
        node.egressCountryCode &&
        node.egressCountryCode !== 'UNKNOWN' &&
        (!node.egressExpiresAt || new Date(node.egressExpiresAt).getTime() > Date.now())
      );
      const regionMatchesVerified = node.egressVerified === true &&
        (!node.egressCountryCode || node.egressCountryCode === expectedCountryCode);
      const regionMatchesDevLocalhost = Boolean(
        devLocalhostFallback && devLocalhostFallback.countryCode === expectedCountryCode
      );
      if (directOnlyRequired && currentExternalVpn) {
        throw invalid('Node network changed during task execution', 'REGION_CHANGED_DURING_TASK');
      }
      if (
        expectedCountryCode &&
        expectedCountryCode !== 'UNKNOWN' &&
        !regionMatchesVerified &&
        !regionMatchesDevLocalhost
      ) {
        throw invalid('Node region changed or became unverified during task execution', 'REGION_CHANGED_DURING_TASK');
      }
      if (revisionAtDispatch > 0 && currentRevision > revisionAtDispatch) {
        const vpnPostureChanged = currentExternalVpn !== expectedExternalVpn;
        const verifiedSplitTunnel = Boolean(node.splitTunnelDetected);
        if (vpnPostureChanged || verifiedSplitTunnel) {
          throw invalid('Node network changed during task execution', 'REGION_CHANGED_DURING_TASK');
        }
      }

      if (bandwidth + upload > Math.max(0, node.bandwidthLimitMB - node.usedBandwidthMB)) throw invalid('Bandwidth limit exceeded');
      const publicFetch = task.serviceType === PUBLIC_DATA_FETCH
        ? await validatePublicDataFetchResult(task, route, payload) : null;
      const intelligenceFetch = task.serviceType === INTELLIGENCE_DOCUMENT_FETCH
        ? await validateIntelligenceDocumentResult(task, route, payload) : null;
      const browserInspect = task.serviceType === BROWSER_PAGE_INSPECT
        ? await validateBrowserPageInspectResult(task, route, payload, { verifyScreenshotArtifact }) : null;
      const sslCheck = task.serviceType === SSL_CERTIFICATE_CHECK
        ? await validateSslCheckResult(task, route, payload) : null;
      const pageLoad = isPageLoadTask(task)
        ? await validatePageLoadResult(task, route, payload, { verifyScreenshotArtifact }) : null;
      const resolvedObservedCountry = freshVerifiedEgress
        ? node.egressCountryName
        : (devLocalhostFallback?.countryName || 'Unknown');
      const resolvedObservedCode = freshVerifiedEgress
        ? node.egressCountryCode
        : (devLocalhostFallback?.countryCode || 'UNKNOWN');
      const resolvedConnClass = node.egressConnectionClass && node.egressConnectionClass !== 'unknown'
        ? node.egressConnectionClass
        : (node.externalVpnDetected ? 'vpn' : ((freshVerifiedEgress || devLocalhostFallback) ? 'direct' : 'unknown'));

      const resultData = sslCheck ? {
        schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
        serviceType: SSL_CERTIFICATE_CHECK,
        targetRegion: task.targetRegion,
        nodeRegion: node.region,
        observedExitCountry: resolvedObservedCountry,
        observedExitCountryCode: resolvedObservedCode,
        observedConnectionClass: resolvedConnClass,
        finalUrl: sslCheck.finalUrl,
        hostname: sslCheck.hostname,
        port: sslCheck.port,
        trusted: sslCheck.trusted,
        trustError: sslCheck.trustError,
        subject: sslCheck.subject,
        issuer: sslCheck.issuer,
        fingerprintSha256: sslCheck.fingerprintSha256,
        validFrom: sslCheck.validFrom,
        validTo: sslCheck.validTo,
        daysRemaining: sslCheck.daysRemaining,
        tlsProtocol: sslCheck.tlsProtocol,
        tlsHandshakeMs: sslCheck.tlsHandshakeMs,
        totalTimeMs: sslCheck.totalTimeMs,
        tunForwarding: sslCheck.tunForwarding || null,
        error: sslCheck.error,
      } : browserInspect ? {
        schemaVersion: BROWSER_PAGE_INSPECT_VERSION,
        serviceType: BROWSER_PAGE_INSPECT,
        targetRegion: task.targetRegion,
        nodeRegion: node.region,
        observedExitCountry: resolvedObservedCountry,
        observedExitCountryCode: resolvedObservedCode,
        observedConnectionClass: resolvedConnClass,
        finalUrl: browserInspect.finalUrl,
        httpStatus: browserInspect.httpStatus,
        pageTitle: browserInspect.pageTitle,
        viewport: browserInspect.viewport,
        textSizeBytes: browserInspect.textSizeBytes,
        screenshotArtifactId: browserInspect.screenshotArtifact?.artifactId ?? null,
        resourceCount: browserInspect.resourceCount,
        blockedResourceCount: browserInspect.blockedResourceCount,
        transferredBytes: browserInspect.transferredBytes,
        ttfbMs: browserInspect.ttfbMs,
        pageLoadTimeMs: browserInspect.pageLoadTimeMs,
        totalTimeMs: browserInspect.totalTimeMs,
        tunForwarding: storedTunEvidence(browserInspect.tunForwarding),
        error: browserInspect.error,
      } : intelligenceFetch ? {
        schemaVersion: INTELLIGENCE_DOCUMENT_FETCH_VERSION,
        serviceType: INTELLIGENCE_DOCUMENT_FETCH,
        targetRegion: task.targetRegion,
        nodeRegion: node.region,
        observedExitCountry: resolvedObservedCountry,
        observedExitCountryCode: resolvedObservedCode,
        observedConnectionClass: resolvedConnClass,
        finalUrl: intelligenceFetch.finalUrl,
        contentType: intelligenceFetch.contentType,
        responseSizeBytes: intelligenceFetch.responseSizeBytes,
        httpStatus: intelligenceFetch.httpStatus,
        documentArtifactId: intelligenceFetch.documentArtifact?.artifactId ?? null,
        ttfbMs: intelligenceFetch.ttfbMs,
        totalTimeMs: intelligenceFetch.totalTimeMs,
        error: intelligenceFetch.error,
      } : pageLoad ? {
        serviceType: 'performance_testing',
        performanceProfile: 'pageload',
        pageLoadContractVersion: pageLoad.contractVersion,
        targetRegion: task.targetRegion,
        nodeRegion: node.region,
        observedExitCountry: resolvedObservedCountry,
        observedExitCountryCode: resolvedObservedCode,
        observedConnectionClass: resolvedConnClass,
        finalUrl: pageLoad.finalUrl,
        httpStatus: pageLoad.httpStatus,
        ttfbMs: pageLoad.metrics.ttfbMs,
        totalTimeMs: pageLoad.pageFinishedMs,
        responseSizeBytes: pageLoad.totalBytes,
        totalRequests: pageLoad.totalRequests,
        error: pageLoad.error,
      } : publicFetch ? {
        schemaVersion: PUBLIC_DATA_FETCH_VERSION,
        serviceType: PUBLIC_DATA_FETCH,
        targetRegion: task.targetRegion,
        nodeRegion: node.region,
        observedExitCountry: resolvedObservedCountry,
        observedExitCountryCode: resolvedObservedCode,
        observedConnectionClass: resolvedConnClass,
        finalUrl: publicFetch.finalUrl,
        contentType: publicFetch.contentType,
        responseSizeBytes: publicFetch.responseSizeBytes,
        httpStatus: publicFetch.httpStatus,
        ttfbMs: publicFetch.ttfbMs,
        totalTimeMs: publicFetch.totalTimeMs,
        tunForwarding: storedTunEvidence(publicFetch.tunForwarding),
        error: publicFetch.error,
      } : validatedResultData(task, node, payload.resultData);
      if (resultData.schemaVersion === 2 &&
        (payload.success !== (resultData.completedExecutions === task.executionLimit &&
          resultData.attemptedExecutions === task.executionLimit) ||
          successRate !== Math.round(resultData.completedExecutions / task.executionLimit * 100))) {
        throw invalid('Result summary does not match execution records');
      }

      const resolvedProvenance = resolveTrustedTaskProvenance({
        node,
        tunEvidence: (sslCheck?.tunForwarding?.confirmed ? sslCheck.tunForwarding : null) ||
          (Array.isArray(resultData?.executions) ? resultData.executions.find(e => e.tunForwarding?.confirmed)?.tunForwarding : null),
        publicFetch,
        intelligenceFetch,
        browserInspect,
        sslCheck,
      });

      const extractAccessibilityAudit = () => {
        if (task.serviceType === BROWSER_PAGE_INSPECT && browserInspect && (task.browserPageInspect?.runAccessibilityAudit || browserInspect.accessibilityAuditPayload)) {
          return analyzeAccessibilityHtml({
            html: browserInspect.rawHtmlSnapshot || '',
            statusCode: browserInspect.httpStatus,
            finalUrl: browserInspect.finalUrl,
            targetUrl: task.targetUrl,
            totalBodyBytes: browserInspect.transferredBytes,
            capturedBytes: browserInspect.rawHtmlSnapshot ? Buffer.byteLength(browserInspect.rawHtmlSnapshot, 'utf8') : 0,
            completedAt: browserInspect.executedAt || new Date(),
            testingMethod: browserInspect.accessibilityAuditPayload ? 'browser_axe_core' : 'browser_rendered',
            browserAudit: browserInspect.accessibilityAuditPayload || null,
            layoutMetrics: browserInspect.pageInspection?.visualDiagnostics || null,
          });
        }
        if (task.serviceType === 'accessibility_testing') {
          const execs = Array.isArray(payload.resultData?.executions) ? payload.resultData.executions : [];
          const lastSampleExec = [...execs].reverse().find(
            (e) => typeof e?.serviceEvidence?.htmlSample === 'string' && e.serviceEvidence.htmlSample.length > 0
          ) || execs[execs.length - 1] || null;
          const rawSample = lastSampleExec?.serviceEvidence?.htmlSample;
          if (typeof rawSample === 'string' && rawSample.length > 0) {
            const boundedSample = Buffer.byteLength(rawSample, 'utf8') > ACCESSIBILITY_HTML_MAX_SAMPLE_BYTES
              ? rawSample.slice(0, ACCESSIBILITY_HTML_MAX_SAMPLE_BYTES)
              : rawSample;
            return analyzeAccessibilityHtml({
              html: boundedSample,
              headers: lastSampleExec?.serviceEvidence?.responseHeaders || null,
              statusCode: lastSampleExec?.statusCode ?? statusCode,
              finalUrl: lastSampleExec?.finalUrl || task.targetUrl,
              targetUrl: task.targetUrl,
              contentType: lastSampleExec?.contentType || '',
              totalBodyBytes: lastSampleExec?.serviceEvidence?.totalResponseBytes ?? lastSampleExec?.responseSizeBytes ?? null,
              capturedBytes: Buffer.byteLength(boundedSample, 'utf8'),
              htmlTruncated: Boolean(lastSampleExec?.serviceEvidence?.htmlTruncated),
              completedAt: lastSampleExec?.completedAt || new Date(),
              testingMethod: 'static_html',
            });
          }
          return buildAccessibilityReportFromLegacy(task, { statusCode, success: payload.success, resultData, completedAt: new Date() });
        }
        return null;
      };
      const accessibilityAudit = extractAccessibilityAudit();

      const [result] = await TaskResult.create([{
        taskId: task._id, clientId: task.clientId, nodeId: node._id, nodeUserId: node.userId,
        serviceType: task.serviceType, targetUrl: task.targetUrl, success: payload.success,
        successRate, latencyMs: latency, packetLoss, bandwidthUsedMB: bandwidth,
        statusCode, resultData, completedAt: new Date(),
        ...(accessibilityAudit ? { accessibilityAudit } : {}),
        targetRegion: task.targetRegion,
        observedExitCountry: resolvedObservedCountry,
        observedExitCountryCode: resolvedObservedCode,
        observedNetworkType: node.lastNetworkType || 'unknown',
        observedConnectionClass: resolvedConnClass,
        observedExternalVpn: Boolean(node.externalVpnDetected),
        observedNodeIp: (node.egressVerified ? node.egressIp : '') || node.observedIp || '',
        provenance: resolvedProvenance,
        ...(publicFetch ? {
          publicFetch: {
            contractVersion: PUBLIC_DATA_FETCH_VERSION,
            content: publicFetch.content,
            contentType: publicFetch.contentType,
            httpStatus: publicFetch.httpStatus,
            sourceNodeId: node._id,
            executedAt: publicFetch.executedAt,
            responseSizeBytes: publicFetch.responseSizeBytes,
            ttfbMs: publicFetch.ttfbMs,
            totalTimeMs: publicFetch.totalTimeMs,
            finalUrl: publicFetch.finalUrl,
            error: publicFetch.error || null,
          }
        } : {}),
        ...(intelligenceFetch ? {
          intelligenceFetch: {
            contractVersion: INTELLIGENCE_DOCUMENT_FETCH_VERSION,
            finalUrl: intelligenceFetch.finalUrl,
            contentType: intelligenceFetch.contentType,
            httpStatus: intelligenceFetch.httpStatus,
            responseSizeBytes: intelligenceFetch.responseSizeBytes,
            content: intelligenceFetch.content || undefined,
            documentArtifact: intelligenceFetch.documentArtifact || undefined,
            sourceNodeId: node._id,
            executedAt: intelligenceFetch.executedAt,
            ttfbMs: intelligenceFetch.ttfbMs,
            totalTimeMs: intelligenceFetch.totalTimeMs,
            error: intelligenceFetch.error,
          }
        } : {}),
        ...(browserInspect ? {
          browserPageInspect: {
            contractVersion: BROWSER_PAGE_INSPECT_VERSION,
            finalUrl: browserInspect.finalUrl,
            httpStatus: browserInspect.httpStatus,
            pageTitle: browserInspect.pageTitle,
            viewport: browserInspect.viewport,
            textContent: browserInspect.textContent,
            textSizeBytes: browserInspect.textSizeBytes,
            screenshotArtifact: browserInspect.screenshotArtifact,
            sourceNodeId: node._id,
            executedAt: browserInspect.executedAt,
            resourceCount: browserInspect.resourceCount,
            blockedResourceCount: browserInspect.blockedResourceCount,
            transferredBytes: browserInspect.transferredBytes,
            ttfbMs: browserInspect.ttfbMs,
            pageLoadTimeMs: browserInspect.pageLoadTimeMs,
            totalTimeMs: browserInspect.totalTimeMs,
            ...(browserInspect.pageInspection ? { pageInspection: browserInspect.pageInspection } : {}),
            error: browserInspect.error,
          }
        } : {}),
        ...(pageLoad ? { pageLoad } : {}),
        ...(sslCheck ? {
          sslCheck: {
            contractVersion: SSL_CERTIFICATE_CHECK_VERSION,
            finalUrl: sslCheck.finalUrl,
            hostname: sslCheck.hostname,
            port: sslCheck.port,
            trusted: sslCheck.trusted,
            trustError: sslCheck.trustError,
            subject: sslCheck.subject,
            issuer: sslCheck.issuer,
            subjectAltNames: Array.isArray(sslCheck.subjectAltNames) ? sslCheck.subjectAltNames : [],
            hostnameMatch: sslCheck.hostnameMatch ?? null,
            chainTrusted: sslCheck.chainTrusted ?? null,
            isSelfSigned: Boolean(sslCheck.isSelfSigned),
            failureCategory: sslCheck.failureCategory || null,
            fingerprintSha256: sslCheck.fingerprintSha256,
            validFrom: sslCheck.validFrom,
            validTo: sslCheck.validTo,
            daysRemaining: sslCheck.daysRemaining,
            tlsProtocol: sslCheck.tlsProtocol,
            tlsHandshakeMs: sslCheck.tlsHandshakeMs,
            totalTimeMs: sslCheck.totalTimeMs,
            sourceNodeId: node._id,
            executedAt: sslCheck.executedAt,
            error: sslCheck.error,
          }
        } : {}),
      }], { session: transaction });
      if (browserInspect?.screenshotArtifact) {
        await registerScreenshotArtifact({
          reference: browserInspect.screenshotArtifact,
          taskId: task._id,
          nodeId: node._id,
          routingSessionId: route._id,
          taskResultId: result._id,
          session: transaction,
        });
      }
      for (const reference of pageLoad
        ? [pageLoad.finalScreenshotArtifact, ...pageLoad.filmstrip].filter(Boolean) : []) {
        await registerScreenshotArtifact({
          reference: {
            artifactId: reference.artifactId, contentType: reference.contentType,
            sizeBytes: reference.sizeBytes, sha256: reference.sha256,
          },
          taskId: task._id,
          nodeId: node._id,
          routingSessionId: route._id,
          taskResultId: result._id,
          session: transaction,
        });
      }
      if (intelligenceFetch?.documentArtifact) {
        await verifyAndRegisterDocumentArtifact({
          reference: intelligenceFetch.documentArtifact,
          taskId: task._id,
          nodeId: node._id,
          routingSessionId: route._id,
          taskResultId: result._id,
          session: transaction,
        });
      }
      const regionalUptimeRun = task.regionalUptimeRunId
        ? await settleRegionalUptimeRun({ task, node, payload, publicFetch, session: transaction, emitNotifications: false })
        : null;
      const contentChangeRun = task.contentChangeRunId
        ? await settleContentChangeRun({
          task,
          node,
          payload: publicFetch ? {
            ...payload,
            statusCode: publicFetch.httpStatus,
            latencyMs: publicFetch.totalTimeMs,
            resultData: {
              ...(payload.resultData || {}),
              content: publicFetch.content,
              contentType: publicFetch.contentType,
              responseSizeBytes: publicFetch.responseSizeBytes,
              error: publicFetch.error,
            },
          } : payload,
          session: transaction,
          emitNotifications: false,
        })
        : null;
      const ecommerceObservation = task.ecommerceObservationId
        ? await settleEcommerceObservation({ task, node, publicFetch, session: transaction, emitNotifications: false })
        : null;
      const sslCertificateRun = task.sslCertificateRunId
        ? await settleSslCertificateRun({ task, node, sslCheck, session: transaction, emitNotifications: false })
        : null;
      const intelligenceCollection = task.intelligenceProjectId
        ? await settleIntelligenceTaskTransaction({
          task,
          taskWorkCompleted: Boolean(payload.success),
          session: transaction,
        })
        : null;
      // Uptime probes and SSL certificate checks measure target availability/cert defects
      // as valid completed observations when real target telemetry was collected.
      const sslCertificateObserved = Boolean(
        sslCheck &&
        sslCheck.fingerprintSha256 &&
        sslCheck.validFrom &&
        sslCheck.validTo
      );
      const ecommerceSucceeded = !ecommerceObservation || ecommerceObservation.status === 'observed';
      const partialPerfBatchCompleted = Boolean(
        task.serviceType === 'performance_testing' &&
        resultData?.schemaVersion === 2 &&
        Number(resultData.completedExecutions || 0) > 0
      );
      const taskWorkCompleted = Boolean(
        ecommerceSucceeded && (
          payload.success ||
          partialPerfBatchCompleted ||
          ((regionalUptimeRun || task.uptimeAlarmId) && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599) ||
          (sslCertificateRun && sslCertificateObserved) ||
          (task.serviceType === SSL_CERTIFICATE_CHECK && sslCertificateObserved)
        )
      );
      let reward = 0;
      let platformAllocation = 0;
      let settlementSummary = null;
      const isMonitorTask = Boolean(
        task.uptimeAlarmId ||
        task.regionalUptimeRunId ||
        task.contentChangeRunId ||
        task.ecommerceObservationId ||
        task.sslCertificateRunId ||
        task.intelligenceProjectId
      );
      const isSelfFunded = String(node.userId) === String(task.clientId);

      if (taskWorkCompleted) {
        if (isSelfFunded && config.isProduction) {
          throw invalid('Self-funded execution reward is forbidden', 'SELF_REWARD_FORBIDDEN');
        }
        const multiExecCompleted = Array.isArray(resultData?.executions) && task.executionLimit > 1
          ? Math.max(1, Number(resultData.completedExecutions || resultData.executions.filter(r => r.success).length || 1))
          : 1;
        settlementSummary = calculateExecutionSettlement({
          task,
          completedExecutions: multiExecCompleted,
          activePolicy,
          bandwidthUsedMB: bandwidth,
        });
        reward = settlementSummary.nodeRewardCredits;
        platformAllocation = settlementSummary.platformAllocationCredits;
        const allowWithdrawableReward = !isSelfFunded;

        let rewardTxDoc = null;
        if (reward > 0) {
          await addCredits({
            userId: node.userId,
            taskId: task._id,
            category: 'node_reward',
            amount: reward,
            description: `Task reward (${settlementSummary.nodeRevenueSharePercent}% of ${formatCredits(settlementSummary.eligibleChargeCredits)} credits): ${task._id}`,
            idempotencyKey: `task-reward:${task._id}`,
            withdrawable: allowWithdrawableReward,
            metadata: {
              policyVersion: settlementSummary.policyVersion,
              eligibleExecutionChargeCredits: settlementSummary.eligibleChargeCredits,
              nodeRevenueSharePercent: settlementSummary.nodeRevenueSharePercent,
              platformRevenueSharePercent: settlementSummary.platformRevenueSharePercent,
              platformAllocationCredits: platformAllocation,
              serviceType: task.serviceType,
              executionLimit: task.executionLimit,
              completedExecutions: settlementSummary.completedExecutions,
              withdrawable: allowWithdrawableReward,
            },
            session: transaction,
          });
          rewardTxDoc = await CreditTransaction.findOne({ idempotencyKey: `task-reward:${task._id}` })
            .select('_id')
            .session(transaction);
        }

        if (settlementSummary.refundSubunits > 0 && !isMonitorTask) {
          await refundCredits({
            userId: task.clientId,
            taskId: task._id,
            amount: settlementSummary.refundCredits,
            description: `Partial execution refund for task ${task._id} (${settlementSummary.requestedExecutions - settlementSummary.completedExecutions} uncompleted execution(s))`,
            idempotencyKey: `task-partial-refund:${task._id}`,
            session: transaction,
          });
        }

        const settlementKind = (
          task.uptimeAlarmId ||
          task.regionalUptimeRunId ||
          task.contentChangeRunId ||
          task.ecommerceObservationId ||
          task.sslCertificateRunId
        ) ? 'monitor_run' : 'task_execution';

        for (const share of settlementSummary.perExecutionShares) {
          const settlementKey = `settlement:${task._id}:${share.executionIndex}`;
          if (await ExecutionSettlement.exists({ idempotencyKey: settlementKey }).session(transaction)) {
            continue;
          }
          await ExecutionSettlement.create([{
            taskId: task._id,
            executionId: `${String(route._id)}:${share.executionIndex}`,
            executionIndex: share.executionIndex,
            clientId: task.clientId,
            nodeUserId: node.userId,
            nodeId: node._id,
            taskResultId: result._id,
            rewardTransactionId: rewardTxDoc?._id || null,
            serviceType: task.serviceType,
            targetRegion: task.targetRegion,
            observedExitCountry: resolvedObservedCountry,
            originalQuoteCredits: settlementSummary.authorizedQuoteCredits,
            eligibleExecutionChargeCredits: share.eligibleChargeCredits,
            clientDebitCredits: share.eligibleChargeCredits,
            nodeRewardCredits: share.nodeRewardCredits,
            platformAllocationCredits: share.platformAllocationCredits,
            eligibleExecutionChargeSubunits: share.eligibleChargeSubunits,
            nodeRewardSubunits: share.nodeRewardSubunits,
            platformAllocationSubunits: share.platformAllocationSubunits,
            nodeRevenueSharePercent: settlementSummary.nodeRevenueSharePercent,
            platformRevenueSharePercent: settlementSummary.platformRevenueSharePercent,
            policyVersion: settlementSummary.policyVersion,
            settlementKind,
            settlementStatus: 'settled',
            withdrawable: allowWithdrawableReward,
            selfFunded: isSelfFunded,
            evidenceSummary: {
              statusCode: Number(statusCode ?? 0),
              latencyMs: latency ?? null,
              bandwidthUsedMB: bandwidth,
              uploadBandwidthMB: upload,
              connectionClass: resolvedConnClass,
              provenance: resolvedProvenance,
            },
            settledAt: new Date(),
            idempotencyKey: settlementKey,
          }], { session: transaction });
        }
      } else {
        await refundFailedTaskCredits(task, {
          reason: resultData?.error || 'Secure task execution failed',
          session: transaction,
        });
      }
      await BandwidthUsage.create([{
        nodeId: node._id, taskId: task._id, sessionId: String(route._id),
        uploadBandwidthMB: upload, downloadBandwidthMB: bandwidth, totalBandwidthMB: upload + bandwidth,
        networkAvailability: 'available', timestamp: new Date()
      }], { session: transaction });
      task.status = taskWorkCompleted ? 'settled' : 'failed';
      task.settlementStatus = taskWorkCompleted
        ? (settlementSummary?.refundSubunits > 0 ? 'partial' : 'settled')
        : 'refunded';
      task.resultSummary = {
        successRate, averageResponseTimeMs: latency, bandwidthConsumedMB: bandwidth,
        message: taskWorkCompleted
          ? `Secure task completed. Eligible charge: ${formatCredits(settlementSummary.eligibleChargeCredits)} credits. Node reward: ${formatCredits(reward)} credits (${settlementSummary.nodeRevenueSharePercent}%).`
          : (resultData?.error || 'Secure task failed')
      };
      await task.save({ session: transaction });
      await TaskSession.updateOne({ taskId: task._id }, {
        $set: {
          status: taskWorkCompleted ? 'completed' : 'failed',
          bandwidthUsedMB: bandwidth, latencyMs: latency
        }, $push: { logs: { message: task.resultSummary.message } }
      }, { session: transaction });
      const previousState = route.status;
      route.status = taskWorkCompleted ? 'completed' : 'failed';
      route.endedAt = new Date();
      route.closeReason = taskWorkCompleted ? 'task_completed' : 'task_failed';
      route.stateHistory.push({ from: previousState, to: route.status, reason: task.resultSummary.message, timestamp: new Date() });
      await route.save({ session: transaction });
      node.usedBandwidthMB += bandwidth + upload;
      node.currentActiveTasks = Math.max(0, node.currentActiveTasks - 1);
      // Never resurrect a disconnected, disabled or blocked node.
      if (['active', 'busy'].includes(node.status)) node.status = node.currentActiveTasks >= node.maxConcurrentTasks ? 'busy' : 'active';
      await node.save({ session: transaction });
      await ParticipationSession.updateOne({ deviceId: node._id, status: 'active' }, {
        $inc: { bandwidthUsed: bandwidth + upload, bandwidthUsedMB: bandwidth + upload, creditsEarned: reward },
        $set: { latency, packetLoss, activeTasksCount: node.currentActiveTasks },
      }, { session: transaction });
      return {
        taskResult: result,
        settled: taskWorkCompleted,
        clientId: String(task.clientId),
        nodeUserId: String(node.userId),
        taskId: String(task._id),
        taskServiceType: task.serviceType,
        estimatedCost: task.estimatedCost || 0,
        nodeRewardCredits: reward,
        platformAllocationCredits: platformAllocation,
        partialRefundCredits: settlementSummary?.refundCredits || 0,
        nodeUpdate: {
          _id: String(node._id),
          status: node.status,
          currentActiveTasks: node.currentActiveTasks,
          maxConcurrentTasks: node.maxConcurrentTasks || 1,
        },
        isSecondLook: Boolean(task.uptimeAlarmId),
        isMonitor: Boolean(task.uptimeAlarmId || task.regionalUptimeRunId || task.contentChangeRunId || task.ecommerceObservationId || task.sslCertificateRunId),
        isIntelligence: Boolean(task.intelligenceProjectId),
        regionalUptimeRun: regionalUptimeRun ? {
          _id: String(regionalUptimeRun._id),
          monitorId: String(regionalUptimeRun.monitorId),
          sequence: regionalUptimeRun.sequence,
          availabilitySuccess: regionalUptimeRun.availabilitySuccess,
          httpStatus: regionalUptimeRun.httpStatus,
          errorReason: regionalUptimeRun.errorReason,
          _alertDecision: regionalUptimeRun._alertDecision || null,
        } : null,
        contentChangeRun: contentChangeRun ? {
          _id: String(contentChangeRun._id),
          monitorId: String(contentChangeRun.monitorId),
          sequence: contentChangeRun.sequence,
          status: contentChangeRun.status,
          errorReason: contentChangeRun.errorReason || null,
          _alertDecision: contentChangeRun._alertDecision || null,
        } : null,
        ecommerceObservation: ecommerceObservation ? {
          _id: String(ecommerceObservation._id),
          monitorId: String(ecommerceObservation.monitorId),
          status: ecommerceObservation.status,
          currency: ecommerceObservation.currency,
          extractedTitle: ecommerceObservation.extractedTitle || null,
          priceDirection: ecommerceObservation.priceDirection,
          priceChangeBasisPoints: ecommerceObservation.priceChangeBasisPoints ?? null,
          stockAvailable: ecommerceObservation.stockAvailable,
          stockChanged: Boolean(ecommerceObservation.stockChanged),
          descriptionChanged: Boolean(ecommerceObservation.descriptionChanged),
          promotionChanged: Boolean(ecommerceObservation.promotionChanged),
          discountPercent: ecommerceObservation.discountPercent ?? null,
          promotionText: ecommerceObservation.promotionText || null,
          triggeredAlerts: Array.isArray(ecommerceObservation.triggeredAlerts) ? ecommerceObservation.triggeredAlerts : [],
          errorReason: ecommerceObservation.errorReason || null,
        } : null,
        sslCertificateRun: sslCertificateRun ? {
          _id: String(sslCertificateRun._id),
          monitorId: String(sslCertificateRun.monitorId),
          status: sslCertificateRun.status,
          certificateStatus: sslCertificateRun.certificateStatus,
          analysisStatus: sslCertificateRun.analysisStatus || null,
          daysRemaining: sslCertificateRun.daysRemaining,
          fingerprintChanged: sslCertificateRun.fingerprintChanged,
          renewalDetected: Boolean(sslCertificateRun.renewalDetected),
          errorReason: sslCertificateRun.errorReason,
          _alertDecision: sslCertificateRun._alertDecision || null,
        } : null,
        intelligenceCollection,
      };
    });
  } catch (error) {
    if (!error.code || error.status === 503 || error.status === 409) {
      await recordAlert({
        dedupKey: `settlement-review:${payload.taskId}`, alertType: 'settlement_failure',
        relatedTaskId: payload.taskId, severity: 'high', description: 'Secure task settlement failed; administrative review required.',
        evidence: { taskId: String(payload.taskId), routingSessionId: String(routingSessionId), financialEffects: 'rolled_back' },
      }).catch(alertError => logger.error({ err: alertError, taskId: payload.taskId }, 'Settlement review alert could not be persisted'));
    }
    throw error;
  }
  if (payload.serviceType === 'performance_testing' && payload.performanceProfile === 'pageload') {
    const stored = outcome.taskResult?.pageLoad;
    const keep = stored ? [stored.finalScreenshotArtifact, ...(stored.filmstrip || [])]
      .filter(Boolean).map(reference => reference.artifactId) : [];
    await cleanupScreenshotArtifactsForTask(payload.taskId, payload.success ? 'superseded' : 'task_failed', keep)
      .catch(error => logger.error({ err: error, taskId: payload.taskId }, 'Page-load artifact cleanup failed after settlement'));
  }
  if (payload.serviceType === BROWSER_PAGE_INSPECT) {
    const keepArtifactId = outcome.taskResult?.browserPageInspect?.screenshotArtifact?.artifactId ?? null;
    await cleanupScreenshotArtifactsForTask(
      payload.taskId,
      payload.success ? 'superseded' : 'task_failed',
      keepArtifactId,
    ).catch(error => logger.error({ err: error, taskId: payload.taskId }, 'Screenshot artifact cleanup failed after settlement'));
  }
  closePeer(String(routingSessionId), 'task_result_committed');

  if (outcome.clientId && outcome.taskId) {
    const postHooks = [];
    const isBatchChildTask = Boolean(outcome.isMonitor || outcome.isIntelligence);
    const statusKey = outcome.settled ? 'completed' : 'failed';
    const refundNote = !outcome.settled && !outcome.isMonitor && outcome.estimatedCost > 0
      ? ` Refunded ${outcome.estimatedCost} credits.`
      : '';
    // A second look for an alarm is not a result the client asked for. The alarm tells them what it saw.
    if (!outcome.isSecondLook) postHooks.push(notifyAndPush({
      userId: outcome.clientId,
      eventKey: `task:${outcome.taskId}:${statusKey}`,
      type: 'task_status',
      title: outcome.settled ? 'Task Completed' : 'Task Failed',
      relatedType: 'task',
      relatedId: outcome.taskId,
      skipEmail: isBatchChildTask,
      message: `Task ${outcome.taskId} ${statusKey}.${refundNote}`,
    }));
    if (!outcome.settled && !outcome.isMonitor && outcome.estimatedCost > 0) {
      postHooks.push(notifyAndPush({
        userId: outcome.clientId,
        eventKey: `wallet:refund:${outcome.taskId}`,
        type: 'wallet_refund',
        title: 'Task Credits Refunded',
        relatedType: 'wallet',
        relatedId: outcome.taskId,
        skipEmail: true,
        message: `Refunded ${outcome.estimatedCost} credits for failed task ${outcome.taskId}.`,
      }));
      emitUserEvent(outcome.clientId, 'wallet:updated', { reason: 'task_refund' });
    }
    if (outcome.settled && outcome.nodeUserId && outcome.nodeRewardCredits > 0) {
      postHooks.push(notifyAndPush({
        userId: outcome.nodeUserId,
        eventKey: `node:earnings:${outcome.taskId}`,
        type: 'node_earnings',
        title: 'Node Reward Earned',
        relatedType: 'node_earnings',
        relatedId: outcome.taskId,
        link: '/node/wallet',
        skipEmail: true,
        message: `Earned ${outcome.nodeRewardCredits} credits for completing ${outcome.taskServiceType || 'task'} execution.`,
      }));
      emitUserEvent(outcome.nodeUserId, 'wallet:updated', {
        reason: 'task_reward',
        taskId: outcome.taskId,
        amount: outcome.nodeRewardCredits,
      });
    } else if (outcome.settled && outcome.partialRefundCredits > 0) {
      emitUserEvent(outcome.clientId, 'wallet:updated', { reason: 'partial_task_refund' });
    }
    emitUserEvent(outcome.clientId, 'task:status', { taskId: outcome.taskId, status: outcome.settled ? 'settled' : 'failed' });
    if (outcome.nodeUpdate) {
      emitNodeAvailabilityUpdate(outcome.nodeUpdate);
    }

    if (outcome.regionalUptimeRun) {
      const r = outcome.regionalUptimeRun;
      const decision = r._alertDecision;
      if (decision?.shouldAlert) {
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: decision.eventKey,
          type: decision.type,
          title: decision.title,
          relatedType: decision.relatedType,
          relatedId: decision.relatedId,
          link: decision.link,
          skipEmail: decision.skipEmail,
          message: decision.message,
        }));
      }
      emitUserEvent(outcome.clientId, 'monitor:updated', { kind: 'uptime', monitorId: r.monitorId });
    }

    if (outcome.contentChangeRun) {
      const c = outcome.contentChangeRun;
      if (c._alertDecision) {
        if (c._alertDecision.shouldAlert) {
          postHooks.push(notifyAndPush({
            userId: outcome.clientId,
            eventKey: c._alertDecision.eventKey,
            type: c._alertDecision.type,
            title: c._alertDecision.title,
            relatedType: c._alertDecision.relatedType,
            relatedId: c._alertDecision.relatedId,
            link: c._alertDecision.link,
            skipEmail: c._alertDecision.skipEmail,
            message: c._alertDecision.message,
          }));
        }
      } else if (c.status === 'changed') {
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `content_monitor:${c.monitorId}:changed:${c._id}`,
          type: 'monitor_change',
          title: 'Content Change Detected',
          relatedType: 'content_monitor',
          relatedId: c.monitorId,
          message: `Monitored endpoint content changed on check #${c.sequence || c._id.slice(-6)}.`,
        }));
      } else if (c.status === 'failed') {
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `content_monitor:${c.monitorId}:failed:${c._id}`,
          type: 'monitor_error',
          title: 'Content Change Check Failed',
          relatedType: 'content_monitor',
          relatedId: c.monitorId,
          message: c.errorReason || `Scheduled content check #${c.sequence || c._id.slice(-6)} failed.`,
        }));
      }
      emitUserEvent(outcome.clientId, 'monitor:updated', { kind: 'content_change', monitorId: c.monitorId });
    }

    if (outcome.ecommerceObservation) {
      const e = outcome.ecommerceObservation;
      const triggered = new Set(e.triggeredAlerts || []);
      const absPct = e.priceChangeBasisPoints != null ? Math.abs(e.priceChangeBasisPoints / 100).toFixed(2) : null;
      const pct = absPct ? ` (${absPct}%)` : '';
      const label = e.extractedTitle || 'monitored product';

      if (triggered.has('price_drop') || triggered.has('price_increase')) {
        const isDrop = triggered.has('price_drop');
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `ecommerce_monitor:${e.monitorId}:price:${e._id}`,
          type: 'monitor_change',
          title: isDrop ? 'Price Drop Detected' : 'Price Increase Detected',
          relatedType: 'ecommerce_monitor',
          relatedId: e.monitorId,
          message: `Observed ${e.currency || ''} price ${isDrop ? 'decrease' : 'increase'}${pct} on ${label}.`.replace(/\s+/g, ' ').trim(),
        }));
      }
      if (triggered.has('price_below')) {
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `ecommerce_monitor:${e.monitorId}:price_below:${e._id}`,
          type: 'monitor_change',
          title: 'Target Price Threshold Reached',
          relatedType: 'ecommerce_monitor',
          relatedId: e.monitorId,
          message: `${label} reached your configured target price threshold.`,
        }));
      }
      if (triggered.has('restock') || triggered.has('out_of_stock')) {
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `ecommerce_monitor:${e.monitorId}:stock:${e._id}`,
          type: 'monitor_change',
          title: e.stockAvailable ? 'Product Back In Stock' : 'Product Out Of Stock',
          relatedType: 'ecommerce_monitor',
          relatedId: e.monitorId,
          message: e.stockAvailable ? `${label} availability changed to In Stock.` : `${label} availability changed to Out of Stock.`,
        }));
      }
      if (e.descriptionChanged) {
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `ecommerce_monitor:${e.monitorId}:desc:${e._id}`,
          type: 'monitor_change',
          title: 'Product Description Updated',
          relatedType: 'ecommerce_monitor',
          relatedId: e.monitorId,
          message: 'Monitored product description text changed from the previous observation.',
        }));
      }
      if (e.promotionChanged) {
        const promoDetail = e.discountPercent != null
          ? `Discount updated to ${e.discountPercent}%${e.promotionText ? ` (${e.promotionText})` : ''}.`
          : (e.promotionText ? `Promotion updated: ${e.promotionText}.` : 'Promotional discount or offer was removed.');
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `ecommerce_monitor:${e.monitorId}:promo:${e._id}`,
          type: 'monitor_change',
          title: 'Product Promotion Updated',
          relatedType: 'ecommerce_monitor',
          relatedId: e.monitorId,
          message: promoDetail,
        }));
      }
      if (e.status === 'failed') {
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `ecommerce_monitor:${e.monitorId}:failed:${e._id}`,
          type: 'monitor_error',
          title: 'E-Commerce Check Failed',
          relatedType: 'ecommerce_monitor',
          relatedId: e.monitorId,
          message: e.errorReason || 'Scheduled e-commerce check failed.',
        }));
      }
      emitUserEvent(outcome.clientId, 'monitor:updated', { kind: 'ecommerce', monitorId: e.monitorId });
    }

    if (outcome.sslCertificateRun) {
      const s = outcome.sslCertificateRun;
      if (s._alertDecision) {
        if (s._alertDecision.shouldAlert) {
          postHooks.push(notifyAndPush({
            userId: outcome.clientId,
            eventKey: s._alertDecision.eventKey,
            type: s._alertDecision.type,
            title: s._alertDecision.title,
            relatedType: s._alertDecision.relatedType,
            relatedId: s._alertDecision.relatedId,
            skipEmail: s._alertDecision.skipEmail,
            message: s._alertDecision.message,
          }));
        }
      } else if (['expired', 'untrusted', 'expiring_soon', 'changed', 'failed'].includes(s.certificateStatus)) {
        const titleMap = {
          expired: 'SSL Certificate Expired',
          untrusted: 'SSL Trust Verification Failed',
          expiring_soon: 'SSL Certificate Expiring Soon',
          changed: 'SSL Certificate Fingerprint Changed',
          failed: 'SSL Check Failed',
        };
        postHooks.push(notifyAndPush({
          userId: outcome.clientId,
          eventKey: `ssl_monitor:${s.monitorId}:${s.certificateStatus}:${s._id}`,
          type: 'monitor_alert',
          title: titleMap[s.certificateStatus],
          relatedType: 'ssl_monitor',
          relatedId: s.monitorId,
          message: s.errorReason || (s.daysRemaining != null ? `Certificate expires in ${s.daysRemaining} day(s).` : 'Certificate alert detected.'),
        }));
      }
      emitUserEvent(outcome.clientId, 'monitor:updated', { kind: 'ssl', monitorId: s.monitorId });
    }

    if (outcome.intelligenceCollection) {
      if (outcome.intelligenceCollection.frontierItemId) {
        postHooks.push(
          finalizeSettledIntelligenceDocument({
            taskId: outcome.taskId,
            projectId: outcome.intelligenceCollection.projectId,
            frontierItemId: outcome.intelligenceCollection.frontierItemId,
            taskWorkCompleted: outcome.settled,
          })
        );
      } else {
        postHooks.push(
          finalizeSettledProjectServiceTask({
            taskId: outcome.taskId,
            projectId: outcome.intelligenceCollection.projectId,
            taskWorkCompleted: outcome.settled,
          })
        );
      }
    }

    await Promise.allSettled(postHooks);
  }

  // Update linked shadow evaluation telemetry with verified task execution outcome
  if (config.enableMlShadowEvaluation && outcome.taskResult) {
    MlShadowEvaluation.updateOne(
      { taskId: payload.taskId },
      {
        $set: {
          taskOutcome: {
            success: Boolean(payload.success),
            statusCode: typeof payload.statusCode === 'number' ? payload.statusCode : null,
            latencyMs: typeof payload.latencyMs === 'number' ? payload.latencyMs : (typeof payload.latency === 'number' ? payload.latency : null),
            settledAt: new Date(),
          },
        },
      }
    ).catch(err => logger.debug({ err: err.message }, 'Could not link shadow evaluation outcome'));
  }

  return outcome;
};

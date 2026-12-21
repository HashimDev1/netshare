import config from '../config/env.js';
import { validatePublicCollectionUrl } from './intelligenceUrlService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import { getGlobalAvailabilitySummary, getRegionAvailability } from './regionAvailabilityService.js';
import { TOOL_GROUPS, getToolDefinition } from './intelligenceToolRegistry.js';

const validateUrlInput = async (url, { allowHttp = true } = {}) => {
  if (!url || typeof url !== 'string') {
    return { valid: false, reason: 'A valid target URL is required.' };
  }
  return validatePublicCollectionUrl(url, { allowHttp });
};

const validateRegionInput = (region) => {
  if (!region) return { valid: true, country: null };
  const resolved = resolveSupportedCountry(String(region));
  if (!resolved) {
    return { valid: false, reason: `Unsupported target region '${region}'.` };
  }
  return { valid: true, country: resolved };
};

export const SERVICE_EXECUTION_STATES = Object.freeze({
  UNDERSTANDING_REQUEST: { code: 'understanding_request', label: 'Understanding request' },
  RESEARCH_PLAN_CREATED: { code: 'research_plan_created', label: 'Research plan created' },
  WAITING_FOR_AUTHORIZATION: { code: 'waiting_for_authorization', label: 'Waiting for authorization' },
  WAITING_FOR_ELIGIBLE_NODES: { code: 'waiting_for_eligible_nodes', label: 'Waiting for eligible nodes' },
  EXECUTING_SERVICE: { code: 'executing_service', label: 'Executing service' },
  COLLECTING_EVIDENCE: { code: 'collecting_evidence', label: 'Collecting evidence' },
  ANALYZING_FINDINGS: { code: 'analyzing_findings', label: 'Analyzing findings' },
  COMPLETED: { code: 'completed', label: 'Completed' },
  PARTIALLY_COMPLETED: { code: 'partially_completed', label: 'Partially completed' },
  FAILED: { code: 'failed', label: 'Failed' },
  CANCELLED: { code: 'cancelled', label: 'Cancelled' },
});

const SERVICE_REGISTRY_LIST = [
  {
    serviceName: 'PUBLIC_DATA_FETCH',
    displayName: 'Public Data Intelligence',
    purpose: 'Fetch and extract readable text, headings, tables, links, business entities, and public metadata from authorized public URLs via distributed Android nodes.',
    supportedInputs: {
      url: { type: 'string', required: true, description: 'Public http:// or https:// URL' },
      targetRegion: { type: 'string', required: false, description: 'Preferred exit country' },
      crawlDepth: { type: 'integer', min: 0, max: 10, default: 1 },
      maxPages: { type: 'integer', min: 1, max: 100, default: 15 },
      preferDocumentFetch: { type: 'boolean', default: false },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.url || params.targetUrl, { allowHttp: true });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      const regRes = validateRegionInput(params.targetRegion);
      if (!regRes.valid) return { ok: false, errors: [regRes.reason] };
      return { ok: true, normalized: { url: urlRes.url, canonicalUrl: urlRes.canonicalUrl, targetRegion: regRes.country?.countryName || null } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'ResearchProject.clientId === req.user._id',
      approvalGate: 'Mandatory 3-minute approval (opt-in auto-approve only within configured spending limit)',
      featureFlag: () => config.publicDataFetchEnabled !== false,
    },
    executionMethod: {
      mode: 'node_task_and_stored_corpus',
      storedReadTools: ['SearchCollection', 'ReadCollectedPage', 'InspectPageMetadata', 'ReadDocumentChunks', 'DiscoverLinks'],
      nodeExecutionTools: ['DiscoverLinks', 'CollectWebPage', 'DiscoverAndCollectLinks'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['documentId', 'title', 'finalUrl', 'httpStatus', 'wordCount', 'headings', 'paragraphs', 'tables', 'extractedRecords', 'links', 'plainText', 'executedAt', 'observedExitCountry'],
    },
    evidenceReferences: {
      models: ['CollectedDocument', 'CrawlFrontierItem', 'TaskResult'],
      citationPrefix: 'S',
    },
    errorAndPartialHandling: 'Distinguishes robots_blocked, limited/JS-shell extraction, HTTP errors, and node transport failures; never fabricates unread text.',
    supportedAiAnalysisOperations: ['summarize', 'extract_entities', 'compare_sources', 'detect_contradictions', 'calculate_metrics', 'export_report'],
  },
  {
    serviceName: 'REGIONAL_UPTIME_MONITOR',
    displayName: 'Regional Website Intelligence',
    purpose: 'Measure regional availability, actual HTTP status codes, response latency, DNS/TLS metrics, and historical uptime across verified residential Android nodes.',
    supportedInputs: {
      targetUrl: { type: 'string', required: true, description: 'Public https:// URL (port 443)' },
      targetRegion: { type: 'string', required: true, description: 'Supported ISO country name or code' },
      expectedStatusCode: { type: 'integer', min: 100, max: 599, default: 200 },
      intervalMinutes: { type: 'integer', min: 5, max: 1440, default: 60 },
      maxRuns: { type: 'integer', min: 1, max: 500, default: 10 },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.targetUrl || params.url, { allowHttp: false });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      const regRes = validateRegionInput(params.targetRegion || params.region);
      if (!regRes.valid) return { ok: false, errors: [regRes.reason] };
      return { ok: true, normalized: { targetUrl: urlRes.url, targetRegion: regRes.country?.countryName || null } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'RegionalUptimeMonitor.clientId === req.user._id',
      approvalGate: 'Manual client confirmation required for recurring CreateMonitoringRequest; region check is free',
      featureFlag: () => config.regionalUptimeMonitorEnabled === true,
    },
    executionMethod: {
      mode: 'recurring_monitor_and_live_availability',
      storedReadTools: ['GetUptimeIntelligence', 'CheckRegionalAvailability'],
      nodeExecutionTools: ['CreateMonitoringRequest'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['monitorId', 'targetUrl', 'targetRegion', 'uptimePercentage', 'averageLatencyMs', 'p95LatencyMs', 'measuredRuns', 'incidentCount', 'incidentTimeline', 'regions'],
    },
    evidenceReferences: {
      models: ['RegionalUptimeMonitor', 'RegionalUptimeRun', 'NodeDevice'],
      citationPrefix: 'C',
    },
    errorAndPartialHandling: 'Separates node connection/allocation failures from target website HTTP/TLS failures; never invents measurements for unavailable regions.',
    supportedAiAnalysisOperations: ['regional_comparison', 'latency_analysis', 'failure_diagnosis', 'sla_summary'],
  },
  {
    serviceName: 'CONTENT_CHANGE_MONITOR',
    displayName: 'Content Change Intelligence',
    purpose: 'Detect meaningful page changes between historical snapshots and baseline captures, separating substantive text changes from dynamic noise.',
    supportedInputs: {
      targetUrl: { type: 'string', required: true, description: 'Public https:// URL (port 443)' },
      targetRegion: { type: 'string', required: true, description: 'Supported ISO country name or code' },
      intervalMinutes: { type: 'integer', min: 5, max: 1440, default: 60 },
      maxRuns: { type: 'integer', min: 1, max: 500, default: 10 },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.targetUrl || params.url, { allowHttp: false });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      const regRes = validateRegionInput(params.targetRegion);
      if (!regRes.valid) return { ok: false, errors: [regRes.reason] };
      return { ok: true, normalized: { targetUrl: urlRes.url, targetRegion: regRes.country?.countryName || null } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'ContentChangeMonitor.clientId === req.user._id',
      approvalGate: 'Manual confirmation required for recurring CreateMonitoringRequest; history reads are free',
      featureFlag: () => config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled !== false,
    },
    executionMethod: {
      mode: 'recurring_monitor_and_project_diff',
      storedReadTools: ['GetContentChangeHistory', 'AnalyzeChanges'],
      nodeExecutionTools: ['CreateMonitoringRequest'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['monitorId', 'targetUrl', 'changeStatus', 'baselineEstablished', 'totalChanges', 'diffSummary', 'recentRuns'],
    },
    evidenceReferences: {
      models: ['ContentChangeMonitor', 'ContentChangeRun', 'CollectedDocument'],
      citationPrefix: 'C',
    },
    errorAndPartialHandling: 'Reports baseline_created explicitly on initial snapshot rather than claiming no changes; keeps failed runs separate from baseline.',
    supportedAiAnalysisOperations: ['classify_changes', 'diff_summary', 'business_impact_analysis'],
  },
  {
    serviceName: 'ECOMMERCE_MONITOR',
    displayName: 'E-Commerce Intelligence',
    purpose: 'Track product names, prices, currencies, stock status, discounts, variants, and historical price observations across public product pages.',
    supportedInputs: {
      productUrl: { type: 'string', required: true, description: 'Public https:// product URL' },
      productName: { type: 'string', required: true, description: 'Product display name' },
      currency: { type: 'string', required: false, default: 'USD' },
      priceFieldPath: { type: 'string', required: false, default: 'auto' },
      stockFieldPath: { type: 'string', required: false },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.productUrl || params.targetUrl || params.url, { allowHttp: false });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      return { ok: true, normalized: { productUrl: urlRes.url } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'EcommerceMonitor.clientId === req.user._id',
      approvalGate: 'Manual confirmation required for recurring CreateMonitoringRequest; observation reads are free',
      featureFlag: () => config.ecommerceMonitorEnabled === true,
    },
    executionMethod: {
      mode: 'recurring_monitor_and_extracted_products',
      storedReadTools: ['GetEcommerceIntelligence', 'ExtractEntitiesAndSpecs', 'CalculateNumericMetrics'],
      nodeExecutionTools: ['CreateMonitoringRequest'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['monitorId', 'productName', 'productUrl', 'currency', 'currentPrice', 'previousPrice', 'priceDirection', 'discountPercent', 'stockAvailable', 'recentObservations'],
    },
    evidenceReferences: {
      models: ['EcommerceMonitor', 'EcommerceObservation', 'CollectedDocument'],
      citationPrefix: 'P',
    },
    errorAndPartialHandling: 'Refuses to aggregate incompatible currencies without conversion rates; distinguishes missing variants or unverified stock from out-of-stock.',
    supportedAiAnalysisOperations: ['price_comparison', 'discount_ranking', 'currency_safe_metrics', 'price_trend_analysis'],
  },
  {
    serviceName: 'SSL_CERTIFICATE_CHECK',
    displayName: 'SSL Certificate Intelligence',
    purpose: 'Inspect live HTTPS certificate trust, issuer, subject/SANs, validity window, expiry countdown, TLS protocol, and SHA-256 fingerprint via Android nodes.',
    supportedInputs: {
      url: { type: 'string', required: true, description: 'Public https:// URL' },
      targetRegion: { type: 'string', required: false },
      warningDays: { type: 'integer', min: 1, max: 90, default: 30 },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.url || params.targetUrl, { allowHttp: false });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      const regRes = validateRegionInput(params.targetRegion);
      if (!regRes.valid) return { ok: false, errors: [regRes.reason] };
      return { ok: true, normalized: { url: urlRes.url, targetRegion: regRes.country?.countryName || null } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'TestingTask.clientId / SslCertificateMonitor.clientId === req.user._id',
      approvalGate: '3-minute approval gate for CheckSslCertificate; manual confirmation for recurring SSL monitor',
      featureFlag: () => config.sslCertificateMonitorEnabled === true,
    },
    executionMethod: {
      mode: 'ad_hoc_node_task_and_monitor',
      storedReadTools: ['GetSslIntelligence'],
      nodeExecutionTools: ['CheckSslCertificate', 'CreateMonitoringRequest'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['taskId', 'hostname', 'trusted', 'trustError', 'issuer', 'subject', 'daysRemaining', 'validFrom', 'validTo', 'tlsProtocol', 'fingerprintSha256'],
    },
    evidenceReferences: {
      models: ['TestingTask', 'TaskResult', 'SslCertificateMonitor', 'SslCertificateRun'],
      citationPrefix: 'C',
    },
    errorAndPartialHandling: 'Surfaces untrusted chain, expired, or hostname-mismatch errors honestly; never states a site is completely secure solely from a valid cert.',
    supportedAiAnalysisOperations: ['cert_posture_explanation', 'expiry_risk_assessment', 'remediation_guidance'],
  },
  {
    serviceName: 'BROWSER_PAGE_INSPECT',
    displayName: 'Browser Page Inspection',
    purpose: 'Capture rendered DOM structure, SEO/OpenGraph metadata, redirects, TTFB, blocked resources, and screenshots on WebView-capable Android nodes.',
    supportedInputs: {
      url: { type: 'string', required: true },
      targetRegion: { type: 'string', required: false },
      captureScreenshot: { type: 'boolean', default: true },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.url || params.targetUrl, { allowHttp: true });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      return { ok: true, normalized: { url: urlRes.url } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'TestingTask.clientId === req.user._id',
      approvalGate: '3-minute approval gate for RunPageInspection',
      featureFlag: () => config.browserPageInspectEnabled === true,
    },
    executionMethod: {
      mode: 'ad_hoc_node_task',
      storedReadTools: ['GetPageInspectionResult'],
      nodeExecutionTools: ['RunPageInspection'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['taskId', 'finalUrl', 'httpStatus', 'pageTitle', 'hasScreenshot', 'ttfbMs', 'totalTimeMs', 'seo', 'structureSummary', 'technical'],
    },
    evidenceReferences: {
      models: ['TestingTask', 'TaskResult', 'ScreenshotArtifact'],
      citationPrefix: 'C',
    },
    errorAndPartialHandling: 'Handles partial/blocked third-party resources and WebView timeouts without inventing missing DOM elements.',
    supportedAiAnalysisOperations: ['seo_audit', 'render_diagnostics', 'content_extraction'],
  },
  {
    serviceName: 'PERFORMANCE_TESTING',
    displayName: 'Performance Testing',
    purpose: 'Measure latency, p95, TTFB, throughput, and success rate from distributed residential Android nodes.',
    supportedInputs: {
      targetUrl: { type: 'string', required: true },
      targetRegion: { type: 'string', required: false },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.targetUrl || params.url, { allowHttp: true });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      return { ok: true, normalized: { targetUrl: urlRes.url } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'TestingTask.clientId === req.user._id',
      approvalGate: '3-minute approval gate via RunServiceAudit(serviceType="performance_testing")',
      featureFlag: () => true,
    },
    executionMethod: {
      mode: 'ad_hoc_node_task',
      storedReadTools: ['GetTechnicalServiceResults'],
      nodeExecutionTools: ['RunServiceAudit'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['taskId', 'targetUrl', 'region', 'averageLatencyMs', 'p95LatencyMs', 'averageTtfbMs', 'throughputBytesPerSec', 'successRate'],
    },
    evidenceReferences: {
      models: ['TestingTask', 'TaskResult'],
      citationPrefix: 'C',
    },
    errorAndPartialHandling: 'Distinguishes node failures from slow target origins and missing timing fields.',
    supportedAiAnalysisOperations: ['latency_breakdown', 'bottleneck_explanation'],
  },
  {
    serviceName: 'ACCESSIBILITY_TESTING',
    displayName: 'Accessibility Testing',
    purpose: 'Inspect static HTML accessibility signals (alt attributes, form labels, html lang, main landmark, viewport meta).',
    supportedInputs: {
      targetUrl: { type: 'string', required: true },
      targetRegion: { type: 'string', required: false },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.targetUrl || params.url, { allowHttp: true });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      return { ok: true, normalized: { targetUrl: urlRes.url } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'TestingTask.clientId === req.user._id',
      approvalGate: '3-minute approval gate via RunServiceAudit(serviceType="accessibility_testing")',
      featureFlag: () => true,
    },
    executionMethod: {
      mode: 'ad_hoc_node_task',
      storedReadTools: ['GetTechnicalServiceResults'],
      nodeExecutionTools: ['RunServiceAudit'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['taskId', 'targetUrl', 'issues', 'imagesMissingAlt', 'unlabeledFormFields', 'hasLangAttribute', 'hasMainLandmark', 'hasViewportMeta'],
    },
    evidenceReferences: {
      models: ['TestingTask', 'TaskResult'],
      citationPrefix: 'C',
    },
    errorAndPartialHandling: 'Explicitly notes static-HTML scope limitations vs full screen-reader/WCAG manual audits.',
    supportedAiAnalysisOperations: ['a11y_issue_summary', 'remediation_priority'],
  },
  {
    serviceName: 'LOCALIZATION_TESTING',
    displayName: 'Localization Testing',
    purpose: 'Inspect regional HTML lang, Content-Language headers, hreflang links, text direction, and locale matching from target regions.',
    supportedInputs: {
      targetUrl: { type: 'string', required: true },
      targetRegion: { type: 'string', required: false },
    },
    validateInputs: async (params = {}) => {
      const urlRes = await validateUrlInput(params.targetUrl || params.url, { allowHttp: true });
      if (!urlRes.valid) return { ok: false, errors: [urlRes.reason] };
      return { ok: true, normalized: { targetUrl: urlRes.url } };
    },
    requiredPermissions: {
      roles: ['platform_client', 'both'],
      ownership: 'TestingTask.clientId === req.user._id',
      approvalGate: '3-minute approval gate via RunServiceAudit(serviceType="localization_testing")',
      featureFlag: () => true,
    },
    executionMethod: {
      mode: 'ad_hoc_node_task',
      storedReadTools: ['GetTechnicalServiceResults'],
      nodeExecutionTools: ['RunServiceAudit'],
      requiresDistributedNode: true,
    },
    resultSchema: {
      fields: ['taskId', 'targetUrl', 'htmlLanguages', 'contentLanguages', 'hreflangCount', 'textDirection', 'localeMatch'],
    },
    evidenceReferences: {
      models: ['TestingTask', 'TaskResult'],
      citationPrefix: 'C',
    },
    errorAndPartialHandling: 'Surfaces missing hreflang or mismatched locale headers without assuming regional translation quality.',
    supportedAiAnalysisOperations: ['locale_mismatch_diagnosis', 'hreflang_audit'],
  },
];

const SERVICE_MAP = new Map(SERVICE_REGISTRY_LIST.map(s => [s.serviceName, s]));

export const getRegisteredService = (serviceName) => {
  const key = String(serviceName || '').trim().toUpperCase();
  return SERVICE_MAP.get(key) || null;
};

export const getServiceRegistryList = () =>
  SERVICE_REGISTRY_LIST.map(s => ({
    serviceName: s.serviceName,
    displayName: s.displayName,
    purpose: s.purpose,
    enabled: s.requiredPermissions.featureFlag(),
    supportedInputs: s.supportedInputs,
    requiredPermissions: {
      roles: s.requiredPermissions.roles,
      ownership: s.requiredPermissions.ownership,
      approvalGate: s.requiredPermissions.approvalGate,
    },
    executionMethod: {
      ...s.executionMethod,
      toolDefinitions: [
        ...s.executionMethod.storedReadTools,
        ...s.executionMethod.nodeExecutionTools,
      ].map(name => {
        const def = getToolDefinition(name);
        return def
          ? { name: def.name, toolGroup: def.toolGroup, requiresApproval: def.executionBoundary?.requiresClientApproval === true }
          : { name, toolGroup: TOOL_GROUPS.CLIENT_INTELLIGENCE, requiresApproval: false };
      }),
    },
    resultSchema: s.resultSchema,
    evidenceReferences: s.evidenceReferences,
    errorAndPartialHandling: s.errorAndPartialHandling,
    supportedAiAnalysisOperations: s.supportedAiAnalysisOperations,
  }));

export const getServiceCatalogWithAvailability = async ({ regions = [] } = {}) => {
  const cleanRegions = (Array.isArray(regions) ? regions : [])
    .map(r => String(r || '').trim())
    .filter(Boolean);
  const [globalAvailability, requestedRegions] = await Promise.all([
    getGlobalAvailabilitySummary().catch(() => ({
      totalOnlineNodes: 0,
      totalEligibleNodes: 0,
      countries: [],
    })),
    cleanRegions.length > 0
      ? getRegionAvailability(cleanRegions).catch(() => [])
      : Promise.resolve([]),
  ]);

  return {
    services: getServiceRegistryList(),
    executionStates: Object.values(SERVICE_EXECUTION_STATES),
    networkAvailability: {
      totalOnlineNodes: globalAvailability.totalOnlineNodes ?? 0,
      totalEligibleNodes: globalAvailability.totalEligibleNodes ?? 0,
      availableCountries: (globalAvailability.countries || []).filter(c => c.available),
      requestedRegions,
    },
  };
};

export const validateServiceExecutionReadiness = async ({ serviceName, targetRegion = null }) => {
  const svc = getRegisteredService(serviceName);
  if (!svc) {
    return { ready: false, reason: `Unknown NetShare service '${serviceName}'.`, code: 'UNKNOWN_SERVICE' };
  }
  if (!svc.requiredPermissions.featureFlag()) {
    return { ready: false, reason: `${svc.displayName} is disabled in server configuration.`, code: 'SERVICE_UNAVAILABLE' };
  }
  if (targetRegion) {
    const resolved = resolveSupportedCountry(String(targetRegion));
    if (!resolved) {
      return { ready: false, reason: `Region '${targetRegion}' is not a supported country.`, code: 'UNSUPPORTED_REGION' };
    }
    const [reg] = await getRegionAvailability([resolved.countryName]).catch(() => [null]);
    if (!reg || !reg.available || Number(reg.eligibleNodes || 0) < 1) {
      return {
        ready: false,
        reason: `No eligible online Android nodes are currently available in ${resolved.countryName}.`,
        code: 'REGION_UNAVAILABLE',
        region: resolved.countryName,
        availability: reg || null,
      };
    }
    return { ready: true, region: resolved.countryName, availability: reg };
  }
  return { ready: true };
};

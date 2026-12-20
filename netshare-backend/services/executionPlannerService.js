import config from '../config/env.js';
import { getExternalProviderStatuses, EXTERNAL_PROVIDERS } from './externalExecutionProviders.js';
import { getRegionAvailability } from './regionAvailabilityService.js';
import { estimateTaskPrice } from './pricingService.js';
import { EXECUTION_MODES } from './unifiedExecutionService.js';
import { isBrowserPageInspectAvailable } from './browserPageInspectService.js';
import { getAiProviderHealth } from './aiProviderService.js';

export const PLANNER_LIMITS = Object.freeze({
  maxUrls: 25,
  maxObservationsPerBranch: 100,
  minTimeoutMs: 1000,
  maxTimeoutMs: 30000,
  defaultTimeoutMs: 25000,
  maxRetries: 2,
});

const SERVICE_CAPABILITY_BLUEPRINTS = Object.freeze({
  performance_testing: {
    id: 'performance_testing',
    label: 'Performance Testing',
    cloud: true,
    node: true,
    // PageSpeed/Lighthouse for performance runs through cloud mode (cloudPerformanceService).
    externalProviders: [EXTERNAL_PROVIDERS.GLOBALPING, EXTERNAL_PROVIDERS.RIPE_ATLAS],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 5,
    description: 'HTTP latency, TTFB, consistency, and regional comparison (cloud mode: Lighthouse via PageSpeed Insights).',
  },
  PUBLIC_DATA_FETCH: {
    id: 'PUBLIC_DATA_FETCH',
    label: 'Public Data Fetch',
    cloud: true,
    node: true,
    externalProviders: [],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 1,
    description: 'Public HTML, JSON, or text collection and extraction.',
  },
  INTELLIGENCE_DOCUMENT_FETCH: {
    id: 'INTELLIGENCE_DOCUMENT_FETCH',
    label: 'Intelligence Document Fetch',
    cloud: true,
    node: true,
    externalProviders: [],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 1,
    description: 'Multi-page research document retrieval and extraction.',
  },
  ECOMMERCE_MONITOR: {
    id: 'ECOMMERCE_MONITOR',
    label: 'E-commerce Monitoring',
    cloud: true,
    node: true,
    externalProviders: [],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 1,
    description: 'Product price, stock, and seller comparison monitoring.',
  },
  REGIONAL_UPTIME_MONITOR: {
    id: 'REGIONAL_UPTIME_MONITOR',
    label: 'Regional Uptime Monitoring',
    cloud: true,
    node: true,
    externalProviders: [EXTERNAL_PROVIDERS.GLOBALPING],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 1,
    description: 'Scheduled regional availability and downtime incident detection.',
  },
  CONTENT_CHANGE_MONITOR: {
    id: 'CONTENT_CHANGE_MONITOR',
    label: 'Content Change Monitoring',
    cloud: true,
    node: true,
    externalProviders: [],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 1,
    description: 'Normalized webpage snapshot comparison and change alerts.',
  },
  SSL_CERTIFICATE_CHECK: {
    id: 'SSL_CERTIFICATE_CHECK',
    label: 'SSL Certificate Check',
    cloud: true,
    node: true,
    externalProviders: [EXTERNAL_PROVIDERS.GLOBALPING],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 1,
    description: 'X.509 certificate validity, issuer chain, and expiry inspection.',
  },
  SSL_CERTIFICATE_MONITOR: {
    id: 'SSL_CERTIFICATE_MONITOR',
    label: 'SSL Certificate Monitoring',
    cloud: true,
    node: true,
    externalProviders: [EXTERNAL_PROVIDERS.GLOBALPING],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 1,
    description: 'Continuous TLS certificate expiration and change monitoring.',
  },
  BROWSER_PAGE_INSPECT: {
    id: 'BROWSER_PAGE_INSPECT',
    label: 'Browser Page Inspection',
    cloudRequiresServerBrowser: true,
    cloud: false,
    node: true,
    externalProviders: [EXTERNAL_PROVIDERS.PAGESPEED],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: false,
    maxCloudObservations: 1,
    description: 'Rendered Android WebView inspection, screenshot, overflow & offline axe-core audit.',
  },
  accessibility_testing: {
    id: 'accessibility_testing',
    label: 'Accessibility Testing',
    cloud: true,
    node: true,
    externalProviders: [EXTERNAL_PROVIDERS.PAGESPEED],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 1,
    description: 'Static HTML WCAG checks, plus optional PageSpeed Lighthouse or Android WebView axe-core.',
  },
  localization_testing: {
    id: 'localization_testing',
    label: 'Localization Testing',
    cloud: true,
    node: true,
    externalProviders: [],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: false,
    maxCloudObservations: 1,
    description: 'Regional HTTP Content-Language, HTML lang/dir, and hreflang verification.',
  },
});

/**
 * Resolves the live service capability registry reflecting current config & external provider status.
 */
export const getServiceCapabilityRegistry = () => {
  const cloudEnabled = Boolean(config.hybrid?.cloudExecutionEnabled);
  const serverBrowserEnabled = Boolean(config.hybrid?.serverBrowserEnabled);
  const extStatuses = getExternalProviderStatuses();
  const registry = {};

  for (const [key, bp] of Object.entries(SERVICE_CAPABILITY_BLUEPRINTS)) {
    const cloudSupported = bp.cloudRequiresServerBrowser
      ? (cloudEnabled && serverBrowserEnabled)
      : (Boolean(bp.cloud) && cloudEnabled);

    const externalProviders = (bp.externalProviders || []).filter((pid) => {
      const st = extStatuses[pid];
      return Boolean(st?.enabled && st?.configured);
    });
    const externalSupported = externalProviders.length > 0;
    const nodeSupported = Boolean(bp.node);

    const availableSourceCount =
      (cloudSupported ? 1 : 0) +
      (nodeSupported ? 1 : 0) +
      (externalSupported ? 1 : 0);

    const hybridSupported = Boolean(bp.hybrid && availableSourceCount >= 2);
    const supportedModes = [];
    supportedModes.push('auto');
    if (cloudSupported) supportedModes.push(EXECUTION_MODES.CLOUD);
    if (nodeSupported) supportedModes.push(EXECUTION_MODES.NODE);
    if (externalSupported) supportedModes.push(EXECUTION_MODES.EXTERNAL);
    if (hybridSupported) supportedModes.push(EXECUTION_MODES.HYBRID);

    registry[key] = {
      serviceType: bp.id,
      label: bp.label,
      description: bp.description,
      supportedModes,
      cloudSupported,
      nodeSupported,
      externalSupported,
      externalProviders,
      hybridSupported,
      multiNode: Boolean(bp.multiNode),
      multiRegion: Boolean(bp.multiRegion),
      supportsMultiUrl: Boolean(bp.supportsMultiUrl),
      maxCloudObservations: bp.maxCloudObservations || 1,
      serverBrowserRequiredForCloud: Boolean(bp.cloudRequiresServerBrowser),
    };
  }

  return registry;
};

const normalizeList = (single, multi, max = PLANNER_LIMITS.maxUrls) => {
  const out = [];
  if (Array.isArray(multi)) {
    for (const v of multi) {
      const s = String(v || '').trim();
      if (s && !out.includes(s)) out.push(s);
      if (out.length >= max) break;
    }
  }
  if (out.length === 0 && single) {
    const s = String(single).trim();
    if (s) out.push(s);
  }
  return out;
};

const safeEstimateCredits = async ({ targetRegion, executionLimit, serviceType, estimatorFn }) => {
  try {
    const regionArg = !targetRegion || targetRegion === 'Cloud' || targetRegion === 'Global'
      ? 'Global'
      : targetRegion;
    const q = await estimatorFn({ targetRegion: regionArg, executionLimit, serviceType });
    return Number(q?.quote?.totalCredits || 8);
  } catch {
    return 8 * Math.max(1, executionLimit);
  }
};

/**
 * Phase 2 Intelligent Task Planner:
 * Evaluates service capabilities, live node availability, external providers, objective cues,
 * observation counts, and budget ceiling to produce an actionable execution plan.
 */
export const buildExecutionPlan = async (
  input = {},
  { availabilityProvider = getRegionAvailability, estimatorFn = estimateTaskPrice } = {}
) => {
  const registry = getServiceCapabilityRegistry();
  const serviceType = String(input.serviceType || 'performance_testing').trim();
  const capability = registry[serviceType];
  if (!capability) {
    throw Object.assign(new Error(`Unknown or unsupported service type: ${serviceType}`), {
      status: 400,
      code: 'UNSUPPORTED_SERVICE',
    });
  }

  const objective = String(input.objective || '').trim();
  const objectiveLower = objective.toLowerCase();
  const requestedModeRaw = String(input.executionMode || input.requestedExecutionMode || 'auto').trim().toLowerCase();
  const allowedModes = new Set(['auto', 'cloud', 'node', 'external', 'hybrid']);
  if (!allowedModes.has(requestedModeRaw)) {
    throw Object.assign(new Error(`Invalid executionMode '${requestedModeRaw}'`), {
      status: 400,
      code: 'INVALID_EXECUTION_MODE',
    });
  }

  if (requestedModeRaw !== 'auto' && !capability.supportedModes.includes(requestedModeRaw)) {
    throw Object.assign(
      new Error(`Execution mode '${requestedModeRaw}' is not supported for '${serviceType}'. Supported modes: ${capability.supportedModes.join(', ')}.`),
      { status: 400, code: 'UNSUPPORTED_EXECUTION_MODE' }
    );
  }

  const targetUrls = normalizeList(input.targetUrl, input.targetUrls, PLANNER_LIMITS.maxUrls);
  if (targetUrls.length === 0) {
    throw Object.assign(new Error('At least one targetUrl is required to build an execution plan.'), {
      status: 400,
      code: 'MISSING_TARGET_URL',
    });
  }

  const targetRegions = normalizeList(input.targetRegion, input.targetRegions, 10);
  const observationCount = Math.min(
    PLANNER_LIMITS.maxObservationsPerBranch,
    Math.max(1, parseInt(input.observationCount ?? input.executionLimit ?? 1, 10) || 1)
  );
  const desiredNodes = Math.min(10, Math.max(1, parseInt(input.nodeCount ?? 1, 10) || 1));
  const maxBudgetCredits = input.maxBudgetCredits != null && input.maxBudgetCredits !== ''
    ? Number(input.maxBudgetCredits)
    : (input.maxCreditBudget != null && input.maxCreditBudget !== '' ? Number(input.maxCreditBudget) : null);

  const timeoutMs = Math.min(
    PLANNER_LIMITS.maxTimeoutMs,
    Math.max(PLANNER_LIMITS.minTimeoutMs, parseInt(input.timeoutMs ?? PLANNER_LIMITS.defaultTimeoutMs, 10) || PLANNER_LIMITS.defaultTimeoutMs)
  );
  const maxRetries = Math.min(
    PLANNER_LIMITS.maxRetries,
    Math.max(0, parseInt(input.retryPolicy?.maxRetries ?? 1, 10) || 1)
  );

  // Inspect live participant regional availability cleanly
  const availability = await availabilityProvider();
  const availableCountries = Array.isArray(availability?.regions)
    ? availability.regions.filter((r) => r.available && r.eligibleNodes > 0)
    : [];
  const availableByKey = new Map(
    availableCountries.flatMap((c) => [
      [String(c.countryName || '').toLowerCase(), c],
      [String(c.region || '').toLowerCase(), c],
      [String(c.countryCode || '').toLowerCase(), c],
    ])
  );

  const nodeAvailableRegions = [];
  const missingNodeRegions = [];
  for (const reg of targetRegions) {
    const matched = availableByKey.get(reg.toLowerCase());
    if (matched) nodeAvailableRegions.push(matched.countryName || matched.region);
    else missingNodeRegions.push(reg);
  }
  const hasAnyLiveNode = availableCountries.length > 0;
  const requestedNodesOnline = targetRegions.length > 0
    ? nodeAvailableRegions.length > 0
    : hasAnyLiveNode;

  // Pick external provider if requested or needed
  const preferredExt = input.externalProvider && capability.externalProviders.includes(String(input.externalProvider).toLowerCase())
    ? String(input.externalProvider).toLowerCase()
    : (
        (objectiveLower.includes('lighthouse') || objectiveLower.includes('vitals') || objectiveLower.includes('contrast') || serviceType === 'BROWSER_PAGE_INSPECT' || serviceType === 'accessibility_testing') &&
        capability.externalProviders.includes(EXTERNAL_PROVIDERS.PAGESPEED)
          ? EXTERNAL_PROVIDERS.PAGESPEED
          : (capability.externalProviders[0] || null)
      );

  if (requestedModeRaw === EXECUTION_MODES.NODE && targetRegions.length > 0 && nodeAvailableRegions.length === 0) {
    // Do NOT silently substitute cloud when user explicitly demanded node execution
    throw Object.assign(
      new Error(`No eligible participant nodes are currently online in ${missingNodeRegions.join(', ')}. Switch to Cloud, External, or Auto mode to proceed.`),
      { status: 400, code: 'NO_ELIGIBLE_NODES_FOR_REGION' }
    );
  }

  let resolvedMode = requestedModeRaw;
  let recommendationReason = `Using customer-selected '${requestedModeRaw}' execution mode.`;

  if (requestedModeRaw === 'auto') {
    const wantsHybrid =
      /hybrid|compare|benchmark|cross[- ]?check|multiple sources/i.test(objectiveLower) ||
      (targetRegions.length > 1 && capability.cloudSupported && requestedNodesOnline);
    const wantsExternalDiag =
      /lighthouse|core web vitals|pagespeed|globalping|contrast/i.test(objectiveLower);

    if (serviceType === 'BROWSER_PAGE_INSPECT') {
      if (requestedNodesOnline) {
        resolvedMode = (wantsHybrid && capability.externalSupported) ? EXECUTION_MODES.HYBRID : EXECUTION_MODES.NODE;
        recommendationReason = resolvedMode === EXECUTION_MODES.HYBRID
          ? 'Selected Hybrid mode: live Android WebView screenshot/axe-core plus external Lighthouse diagnostics.'
          : 'Selected Participant Node mode: live Android WebView node is available to render screenshots and DOM.';
      } else if (capability.externalSupported && preferredExt === EXTERNAL_PROVIDERS.PAGESPEED) {
        resolvedMode = EXECUTION_MODES.EXTERNAL;
        recommendationReason = 'Zero Android nodes currently online; automatically routed Browser Inspection diagnostics to Google PageSpeed Insights v5.';
      } else if (capability.cloudSupported) {
        resolvedMode = EXECUTION_MODES.CLOUD;
        recommendationReason = 'Zero Android nodes online; server-browser runtime enabled for Cloud execution.';
      } else {
        throw Object.assign(
          new Error('No Android WebView node is currently online for Browser Page Inspection and no server-browser runtime is configured.'),
          { status: 400, code: 'NO_BROWSER_EXECUTION_CAPACITY' }
        );
      }
    } else if (wantsExternalDiag && capability.externalSupported && preferredExt) {
      resolvedMode = requestedNodesOnline && capability.hybridSupported ? EXECUTION_MODES.HYBRID : EXECUTION_MODES.EXTERNAL;
      recommendationReason = resolvedMode === EXECUTION_MODES.HYBRID
        ? `Combined ${preferredExt} diagnostics with live NetShare regional participant verification.`
        : `Selected external '${preferredExt}' adapter matching requested diagnostics objective.`;
    } else if (wantsHybrid && capability.hybridSupported && requestedNodesOnline) {
      resolvedMode = EXECUTION_MODES.HYBRID;
      recommendationReason = 'Selected Hybrid mode to compare a Cloud baseline against live regional participant observation(s).';
    } else if (requestedNodesOnline && (!targetRegions.length || missingNodeRegions.length === 0)) {
      resolvedMode = EXECUTION_MODES.NODE;
      recommendationReason = `Selected real NetShare participant node execution (${nodeAvailableRegions.join(', ') || availableCountries[0]?.countryName || 'online network'}).`;
    } else if (missingNodeRegions.length > 0 && capability.externalProviders.includes(EXTERNAL_PROVIDERS.GLOBALPING)) {
      resolvedMode = requestedNodesOnline && capability.hybridSupported ? EXECUTION_MODES.HYBRID : EXECUTION_MODES.EXTERNAL;
      recommendationReason = `Participant coverage unavailable for ${missingNodeRegions.join(', ')}; included Globalping external probes cleanly separated from node sources.`;
    } else if (capability.cloudSupported) {
      resolvedMode = EXECUTION_MODES.CLOUD;
      recommendationReason = hasAnyLiveNode
        ? `Selected region (${missingNodeRegions.join(', ')}) has no online nodes; automatically recommended NetShare Cloud direct execution.`
        : 'No participant nodes currently online; automatically recommended NetShare Cloud direct execution.';
    } else if (capability.externalSupported) {
      resolvedMode = EXECUTION_MODES.EXTERNAL;
      recommendationReason = `Recommended external '${preferredExt}' execution based on live provider availability.`;
    } else {
      resolvedMode = EXECUTION_MODES.NODE;
      recommendationReason = 'Fallback to participant node queue.';
    }
  }

  // Construct concrete per-branch allocations cleanly
  const allocations = [];
  const effectiveRegions = targetRegions.length > 0
    ? targetRegions
    : (availableCountries[0]?.countryName ? [availableCountries[0].countryName] : ['Cloud']);

  const pushAllocation = async (spec) => {
    const unitCost = await safeEstimateCredits({
      targetRegion: spec.targetRegion,
      executionLimit: spec.observationCount,
      serviceType,
      estimatorFn,
    });
    allocations.push({
      ...spec,
      estimatedCredits: unitCost,
      timeoutMs,
      maxRetries,
    });
  };

  for (const url of targetUrls) {
    if (resolvedMode === EXECUTION_MODES.CLOUD) {
      await pushAllocation({
        executionSource: EXECUTION_MODES.CLOUD,
        providerIdentity: 'netshare-cloud',
        targetUrl: url,
        targetRegion: 'Cloud',
        observationCount: Math.min(capability.maxCloudObservations || 1, observationCount),
        nodeCount: 0,
      });
    } else if (resolvedMode === EXECUTION_MODES.EXTERNAL) {
      const extProvider = preferredExt || capability.externalProviders[0];
      if (!extProvider) {
        throw Object.assign(new Error(`No active external provider is available for ${serviceType}.`), {
          status: 400,
          code: 'NO_EXTERNAL_PROVIDER',
        });
      }
      for (const reg of effectiveRegions) {
        await pushAllocation({
          executionSource: EXECUTION_MODES.EXTERNAL,
          providerIdentity: extProvider,
          targetUrl: url,
          targetRegion: reg,
          observationCount,
          nodeCount: 0,
        });
      }
    } else if (resolvedMode === EXECUTION_MODES.NODE) {
      for (const reg of effectiveRegions) {
        await pushAllocation({
          executionSource: EXECUTION_MODES.NODE,
          providerIdentity: 'netshare-participant',
          targetUrl: url,
          targetRegion: reg,
          observationCount,
          nodeCount: desiredNodes,
        });
      }
    } else if (resolvedMode === EXECUTION_MODES.HYBRID) {
      if (capability.cloudSupported) {
        await pushAllocation({
          executionSource: EXECUTION_MODES.CLOUD,
          providerIdentity: 'netshare-cloud',
          targetUrl: url,
          targetRegion: 'Cloud',
          observationCount: Math.min(capability.maxCloudObservations || 1, observationCount),
          nodeCount: 0,
        });
      }
      for (const reg of (nodeAvailableRegions.length ? nodeAvailableRegions : effectiveRegions)) {
        await pushAllocation({
          executionSource: EXECUTION_MODES.NODE,
          providerIdentity: 'netshare-participant',
          targetUrl: url,
          targetRegion: reg,
          observationCount,
          nodeCount: desiredNodes,
        });
      }
      if (capability.externalSupported && preferredExt) {
        await pushAllocation({
          executionSource: EXECUTION_MODES.EXTERNAL,
          providerIdentity: preferredExt,
          targetUrl: url,
          targetRegion: missingNodeRegions[0] || effectiveRegions[0] || 'Global',
          observationCount: 1,
          nodeCount: 0,
        });
      }
    }
  }

  let estimatedTotalCredits = allocations.reduce((sum, item) => sum + item.estimatedCredits, 0);
  let withinBudget = maxBudgetCredits === null || estimatedTotalCredits <= maxBudgetCredits;
  let budgetAdjustmentNote = null;

  // In auto mode with a tight budget ceiling, drop secondary hybrid/external branches cleanly before exceeding budget
  if (requestedModeRaw === 'auto' && !withinBudget && allocations.length > 1) {
    while (allocations.length > 1 && estimatedTotalCredits > maxBudgetCredits) {
      const extIdx = allocations.findIndex((a) => a.executionSource === EXECUTION_MODES.EXTERNAL);
      const dropIdx = extIdx >= 0 ? extIdx : (allocations.length - 1);
      allocations.splice(dropIdx, 1);
      estimatedTotalCredits = allocations.reduce((sum, item) => sum + item.estimatedCredits, 0);
    }
    withinBudget = estimatedTotalCredits <= maxBudgetCredits;
    if (withinBudget) {
      const remainingSources = new Set(allocations.map((a) => a.executionSource));
      if (remainingSources.size === 1) {
        resolvedMode = [...remainingSources][0];
      }
      budgetAdjustmentNote = `Trimmed optional branches to stay within your ${maxBudgetCredits}-credit budget ceiling.`;
    }
  }

  const plannedObservations = allocations.reduce((sum, a) => sum + a.observationCount, 0);
  const sourcesUsed = [...new Set(allocations.map((a) => a.executionSource))];

  return {
    serviceType,
    objective: objective || null,
    requestedMode: requestedModeRaw,
    approvedMode: resolvedMode,
    recommendationReason: budgetAdjustmentNote
      ? `${recommendationReason} ${budgetAdjustmentNote}`
      : recommendationReason,
    supportedModes: capability.supportedModes,
    sourcesUsed,
    allocations,
    coverageSummary: {
      urlCount: targetUrls.length,
      plannedObservations,
      targetRegions: effectiveRegions,
      nodeAvailableRegions,
      missingNodeRegions,
      externalProvider: allocations.find((a) => a.executionSource === EXECUTION_MODES.EXTERNAL)?.providerIdentity || null,
    },
    budgetSummary: {
      estimatedTotalCredits,
      maxBudgetCredits,
      withinBudget,
    },
    policies: {
      timeoutMs,
      maxRetries,
      concurrencyLimit: resolvedMode === EXECUTION_MODES.CLOUD ? 2 : Math.min(5, targetUrls.length || 1),
      failClosedOnSsrf: true,
    },
  };
};

/**
 * Resolves live per-service availability across Cloud, Android Nodes, and External providers
 * from the authoritative service capability registry and platform configuration.
 */
export const getServiceAvailabilitySnapshot = ({
  availSummary = {},
  connectedNodesCount = 0,
  isRestricted = false,
} = {}) => {
  const registry = getServiceCapabilityRegistry();
  const extStatuses = getExternalProviderStatuses();
  const cloudEnabled = Boolean(config.hybrid?.cloudExecutionEnabled);
  const serverBrowserEnabled = Boolean(config.hybrid?.serverBrowserEnabled);
  const eligibleNodesCount = Number(availSummary?.totalEligibleNodes || 0);
  const onlineCountries = Array.isArray(availSummary?.countries)
    ? availSummary.countries.filter((c) => c.available).map((c) => c.countryName || c.region).filter(Boolean)
    : [];

  const serviceDefinitions = [
    {
      id: 'performance_testing',
      name: 'Performance Testing',
      actionRoute: '/client/submit-task?serviceType=performance_testing',
      enabled: true,
    },
    {
      id: 'accessibility_testing',
      name: 'Accessibility Testing',
      actionRoute: '/client/submit-task?serviceType=accessibility_testing',
      enabled: true,
    },
    {
      id: 'localization_testing',
      name: 'Localization Testing',
      actionRoute: '/client/submit-task?serviceType=localization_testing',
      enabled: true,
    },
    {
      id: 'PUBLIC_DATA_FETCH',
      name: 'Public Data Intelligence',
      actionRoute: '/client/submit-task?serviceType=PUBLIC_DATA_FETCH',
      enabled: config.publicDataFetchEnabled === true,
      disabledStatus: 'temporarily_unavailable',
      disabledLabel: 'Temporarily unavailable',
      disabledDetail: 'Public data collection is currently disabled.',
    },
    {
      id: 'REGIONAL_UPTIME_MONITOR',
      name: 'Regional Uptime Monitoring',
      actionRoute: '/client/uptime-monitors',
      enabled: config.regionalUptimeMonitorEnabled === true,
      disabledDetail: 'Regional uptime monitoring is not currently enabled.',
    },
    {
      id: 'CONTENT_CHANGE_MONITOR',
      name: 'Content Change Monitoring',
      actionRoute: '/client/content-monitors',
      enabled: config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true,
      disabledDetail: 'Content change monitoring is not currently enabled.',
    },
    {
      id: 'ECOMMERCE_MONITOR',
      name: 'E-commerce Intelligence',
      actionRoute: '/client/ecommerce-monitors',
      enabled: config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true,
      disabledDetail: 'E-commerce monitoring is not currently enabled.',
    },
    {
      id: 'BROWSER_PAGE_INSPECT',
      name: 'Browser Page Inspection',
      actionRoute: '/client/submit-task?serviceType=BROWSER_PAGE_INSPECT',
      enabled: isBrowserPageInspectAvailable(config.browserPageInspectEnabled),
      disabledStatus: 'temporarily_unavailable',
      disabledLabel: 'Temporarily unavailable',
      disabledDetail: 'Browser page inspection feature flag is currently disabled.',
    },
    {
      id: 'SSL_CERTIFICATE_MONITOR',
      name: 'SSL Certificate Monitoring',
      actionRoute: '/client/ssl-monitors',
      enabled: config.sslCertificateMonitorEnabled === true,
      disabledDetail: 'SSL certificate monitoring is not currently enabled.',
    },
  ];

  const services = serviceDefinitions.map((def) => {
    const bp = SERVICE_CAPABILITY_BLUEPRINTS[def.id] || {};
    const reg = registry[def.id] || {};
    const serviceEnabled = Boolean(def.enabled);

    // 1. Cloud state
    const cloudSupportedForService = Boolean(bp.cloud) || Boolean(bp.cloudRequiresServerBrowser);
    const cloudConfigured = !bp.cloudRequiresServerBrowser ? cloudEnabled : (cloudEnabled && serverBrowserEnabled);
    const cloudOperational = serviceEnabled && Boolean(reg.cloudSupported);
    let cloudStatus = 'unsupported';
    let cloudStatusLabel = 'Unsupported';
    let cloudReason = 'This service requires a real device or external runtime.';
    if (cloudOperational) {
      cloudStatus = 'available';
      cloudStatusLabel = 'Available';
      cloudReason = 'Direct NetShare Cloud execution operational.';
    } else if (!serviceEnabled && cloudSupportedForService) {
      cloudStatus = 'disabled';
      cloudStatusLabel = 'Disabled';
      cloudReason = def.disabledDetail || 'Service feature flag is disabled.';
    } else if (bp.cloudRequiresServerBrowser && !serverBrowserEnabled) {
      cloudStatus = 'unavailable';
      cloudStatusLabel = 'Unavailable';
      cloudReason = 'Requires SERVER_BROWSER_ENABLED=true; currently disabled.';
    } else if (cloudSupportedForService && !cloudEnabled) {
      cloudStatus = 'disabled';
      cloudStatusLabel = 'Disabled';
      cloudReason = 'CLOUD_EXECUTION_ENABLED is false.';
    }

    // 2. Node state
    const nodeSupported = Boolean(reg.nodeSupported);
    const nodeOperational = serviceEnabled && nodeSupported && eligibleNodesCount > 0;
    let nodeStatus = 'offline';
    let nodeStatusLabel = 'Offline (0 ready)';
    let nodeReason = connectedNodesCount > 0
      ? 'Connected Android nodes are busy or completing region verification.'
      : 'No eligible Android participant nodes currently online.';
    if (!serviceEnabled) {
      nodeStatus = 'disabled';
      nodeStatusLabel = 'Disabled';
      nodeReason = def.disabledDetail || 'Service feature flag is disabled.';
    } else if (!nodeSupported) {
      nodeStatus = 'unsupported';
      nodeStatusLabel = 'Unsupported';
      nodeReason = 'Service does not run on participant nodes.';
    } else if (nodeOperational) {
      nodeStatus = 'available';
      nodeStatusLabel = `Available (${eligibleNodesCount} ready)`;
      nodeReason = `${eligibleNodesCount} eligible regional node${eligibleNodesCount === 1 ? '' : 's'} ready.`;
    }

    // 3. External provider state
    const declaredExtProviders = Array.isArray(bp.externalProviders) ? bp.externalProviders : [];
    const activeExtProviders = Array.isArray(reg.externalProviders) ? reg.externalProviders : [];
    const externalSupported = declaredExtProviders.length > 0;
    const externalOperational = serviceEnabled && activeExtProviders.length > 0;
    let externalStatus = externalSupported ? 'disabled' : 'unsupported';
    let externalStatusLabel = externalSupported ? 'Disabled' : 'Not applicable';
    let externalReason = externalSupported
      ? `External providers (${declaredExtProviders.join(', ')}) are disabled in configuration.`
      : 'No external measurement provider integrates this service.';
    if (!serviceEnabled && externalSupported) {
      externalReason = def.disabledDetail || 'Service feature flag is disabled.';
    } else if (externalOperational) {
      externalStatus = 'available';
      externalStatusLabel = `Available (${activeExtProviders.join(', ')})`;
      externalReason = `Active external network(s): ${activeExtProviders.join(', ')}.`;
    } else if (externalSupported) {
      const configuredStatuses = declaredExtProviders
        .map((pid) => extStatuses[pid])
        .filter(Boolean);
      const anyEnabledNotConfigured = configuredStatuses.some((s) => s.enabled && !s.configured);
      if (anyEnabledNotConfigured) {
        externalStatus = 'not_configured';
        externalStatusLabel = 'Not configured';
        externalReason = `Provider API credentials required (${declaredExtProviders.join(', ')}).`;
      }
    }

    const unavailableReasons = [];
    if (!cloudOperational && cloudReason) unavailableReasons.push(`Cloud: ${cloudReason}`);
    if (!nodeOperational && nodeReason) unavailableReasons.push(`Node: ${nodeReason}`);
    if (externalSupported && !externalOperational && externalReason) unavailableReasons.push(`External: ${externalReason}`);

    let recommendedMode = null;
    if (nodeOperational && cloudOperational && reg.hybridSupported) recommendedMode = 'node';
    else if (nodeOperational) recommendedMode = 'node';
    else if (cloudOperational) recommendedMode = 'cloud';
    else if (externalOperational) recommendedMode = 'external';

    // Overall service status & label
    let overall;
    if (!serviceEnabled) {
      overall = {
        status: def.disabledStatus || 'configuration_required',
        statusLabel: def.disabledLabel || 'Configuration required',
        detail: def.disabledDetail || 'This service is disabled in platform settings.',
      };
    } else if (isRestricted) {
      overall = {
        status: 'restricted',
        statusLabel: 'Restricted',
        detail: 'Account is in read-only restricted mode.',
      };
    } else if (cloudOperational || nodeOperational || externalOperational) {
      const activeSources = [
        cloudOperational ? 'Cloud' : null,
        nodeOperational ? `Nodes (${eligibleNodesCount})` : null,
        externalOperational ? `External (${activeExtProviders.join(', ')})` : null,
      ].filter(Boolean);
      overall = {
        status: 'available',
        statusLabel: nodeOperational ? 'Available now' : 'Available (Cloud)',
        detail: `Operational via ${activeSources.join(' + ')}. ${bp.description || ''}`.trim(),
      };
    } else {
      overall = {
        status: 'awaiting_node',
        statusLabel: bp.cloudRequiresServerBrowser ? 'Node required (offline)' : 'Awaiting eligible node',
        detail: unavailableReasons[0] || 'Requires an online eligible Android participant node.',
      };
    }

    return {
      id: def.id,
      name: def.name,
      description: reg.description || bp.description || '',
      actionRoute: def.actionRoute,
      status: overall.status,
      statusLabel: overall.statusLabel,
      detail: overall.detail,
      summary: overall.detail,
      limitation: unavailableReasons.length ? unavailableReasons.join(' | ') : '',
      supportedModes: Array.isArray(reg.supportedModes) ? reg.supportedModes : ['node'],
      recommendedMode,
      availableRegions: [
        ...(cloudOperational ? ['Cloud'] : []),
        ...onlineCountries,
      ],
      unavailableReasons,
      cloud: {
        supported: cloudSupportedForService,
        configured: cloudConfigured,
        operational: cloudOperational,
        status: cloudStatus,
        statusLabel: cloudStatusLabel,
        reason: cloudReason,
      },
      node: {
        supported: nodeSupported,
        configured: true,
        operational: nodeOperational,
        eligibleNodes: eligibleNodesCount,
        connectedNodes: connectedNodesCount,
        activeRegions: onlineCountries,
        status: nodeStatus,
        statusLabel: nodeStatusLabel,
        reason: nodeReason,
      },
      external: {
        supported: externalSupported,
        configured: activeExtProviders.length > 0,
        operational: externalOperational,
        providers: declaredExtProviders,
        activeProviders: activeExtProviders,
        status: externalStatus,
        statusLabel: externalStatusLabel,
        reason: externalReason,
      },
    };
  });

  // 10. AI Research and Analysis (NetShare Intelligence)
  const hasAiProvider = getAiProviderHealth().externalConfigured;
  const liveCollectionOperational = Boolean(config.publicDataFetchEnabled === true) && (cloudEnabled || eligibleNodesCount > 0);
  let aiOverall;
  if (config.intelligenceEnabled !== true) {
    aiOverall = {
      status: 'configuration_required',
      statusLabel: 'Configuration required',
      detail: 'AI Research workspace is currently disabled.',
    };
  } else if (isRestricted) {
    aiOverall = {
      status: 'restricted',
      statusLabel: 'Restricted',
      detail: 'Account is in read-only restricted mode.',
    };
  } else if (liveCollectionOperational) {
    const viaLabel = [cloudEnabled ? 'Cloud' : null, eligibleNodesCount > 0 ? `Nodes (${eligibleNodesCount})` : null].filter(Boolean).join(' + ');
    aiOverall = {
      status: 'available',
      statusLabel: eligibleNodesCount > 0 ? 'Available now' : 'Available (Cloud)',
      detail: `Live web collection via ${viaLabel}${hasAiProvider ? ', AI research assistant, and stored project analysis are active' : ' and stored project analysis are active'}.`,
    };
  } else {
    aiOverall = {
      status: 'stored_analysis',
      statusLabel: 'Available for stored analysis',
      detail: hasAiProvider
        ? 'AI research assistant and saved project analysis are ready; new live web collection awaits an eligible node or Cloud enablement.'
        : 'Saved project analysis and structured AI workspace are ready.',
    };
  }

  services.push({
    id: 'NETSHARE_INTELLIGENCE',
    name: 'AI Research and Analysis',
    description: 'Universal AI Agent and stored multi-page research projects.',
    actionRoute: '/client/agent',
    status: aiOverall.status,
    statusLabel: aiOverall.statusLabel,
    detail: aiOverall.detail,
    summary: aiOverall.detail,
    limitation: liveCollectionOperational ? '' : 'Live web collection unavailable without Cloud or online nodes.',
    supportedModes: [
      'auto',
      ...(cloudEnabled ? ['cloud'] : []),
      'node',
      ...(cloudEnabled ? ['hybrid'] : []),
    ],
    recommendedMode: eligibleNodesCount > 0 ? 'node' : (cloudEnabled ? 'cloud' : 'stored_analysis'),
    availableRegions: [...(cloudEnabled ? ['Cloud'] : []), ...onlineCountries],
    unavailableReasons: liveCollectionOperational
      ? (eligibleNodesCount === 0 ? ['Node: No online Android nodes; live collection executes via Cloud.'] : [])
      : ['Live web collection unavailable; stored project analysis only.'],
    cloud: {
      supported: true,
      configured: cloudEnabled,
      operational: Boolean(config.intelligenceEnabled === true && config.publicDataFetchEnabled === true && cloudEnabled),
      status: config.intelligenceEnabled === true && cloudEnabled ? 'available' : 'disabled',
      statusLabel: config.intelligenceEnabled === true && cloudEnabled ? 'Available' : 'Disabled',
      reason: cloudEnabled ? 'Cloud collection & AI synthesis ready.' : 'Cloud execution disabled.',
    },
    node: {
      supported: true,
      configured: true,
      operational: Boolean(config.intelligenceEnabled === true && eligibleNodesCount > 0),
      eligibleNodes: eligibleNodesCount,
      connectedNodes: connectedNodesCount,
      activeRegions: onlineCountries,
      status: eligibleNodesCount > 0 ? 'available' : 'offline',
      statusLabel: eligibleNodesCount > 0 ? `Available (${eligibleNodesCount} ready)` : 'Offline (0 ready)',
      reason: eligibleNodesCount > 0 ? `${eligibleNodesCount} eligible regional node(s) online.` : 'No eligible Android nodes online.',
    },
    external: {
      supported: true,
      configured: hasAiProvider,
      operational: Boolean(config.intelligenceEnabled === true && hasAiProvider),
      providers: ['llm_providers'],
      activeProviders: hasAiProvider ? ['llm_providers'] : [],
      status: hasAiProvider ? 'available' : 'not_configured',
      statusLabel: hasAiProvider ? 'AI providers ready' : 'Not configured',
      reason: hasAiProvider ? 'External LLM provider(s) active for research synthesis.' : 'Configure AI provider key for external LLM synthesis.',
    },
  });

  return services;
};

export default {
  PLANNER_LIMITS,
  getServiceCapabilityRegistry,
  getServiceAvailabilitySnapshot,
  buildExecutionPlan,
};

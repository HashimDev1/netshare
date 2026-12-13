import config from '../config/env.js';
import { getExternalProviderStatuses, EXTERNAL_PROVIDERS } from './externalExecutionProviders.js';
import { getRegionAvailability } from './regionAvailabilityService.js';
import { estimateTaskPrice } from './pricingService.js';
import { EXECUTION_MODES } from './unifiedExecutionService.js';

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
    externalProviders: [EXTERNAL_PROVIDERS.GLOBALPING, EXTERNAL_PROVIDERS.PAGESPEED, EXTERNAL_PROVIDERS.RIPE_ATLAS],
    hybrid: true,
    multiNode: true,
    multiRegion: true,
    supportsMultiUrl: true,
    maxCloudObservations: 5,
    description: 'HTTP latency, TTFB, consistency, and regional comparison.',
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

export default {
  PLANNER_LIMITS,
  getServiceCapabilityRegistry,
  buildExecutionPlan,
};

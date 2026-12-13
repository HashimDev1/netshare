// Service capability registry filtering helpers matching backend /api/tasks/capabilities.

export const FALLBACK_SERVICE_CAPABILITIES = Object.freeze({
  performance_testing: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
  PUBLIC_DATA_FETCH: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
  accessibility_testing: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
  localization_testing: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
  SSL_CERTIFICATE_CHECK: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
  BROWSER_PAGE_INSPECT: { supportedModes: ["auto", "node"], externalProviders: [] },
  ECOMMERCE_MONITOR: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
  REGIONAL_UPTIME_MONITOR: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
  CONTENT_CHANGE_MONITOR: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
  SSL_CERTIFICATE_MONITOR: { supportedModes: ["auto", "cloud", "node", "hybrid"], externalProviders: [] },
});

export const EXECUTION_MODE_META = Object.freeze({
  auto: { id: "auto", label: "Automatic Recommended" },
  cloud: { id: "cloud", label: "Cloud (Direct Server)" },
  node: { id: "node", label: "Real Participant Network (Android)" },
  external: { id: "external", label: "External Measurement Network" },
  hybrid: { id: "hybrid", label: "Hybrid (Multi-Source)" },
});

/**
 * Returns only execution modes genuinely supported by the service in the active backend config.
 * Unsupported options are never surfaced to the user interface.
 */
export const getSupportedModesForService = (capabilitiesPayload, serviceType) => {
  const registry = capabilitiesPayload?.serviceRegistry;
  const entry = registry?.[serviceType] || FALLBACK_SERVICE_CAPABILITIES[serviceType];
  if (!entry || !Array.isArray(entry.supportedModes)) {
    return [EXECUTION_MODE_META.node];
  }
  return entry.supportedModes
    .map((modeId) => EXECUTION_MODE_META[modeId])
    .filter(Boolean);
};

export const getExternalProvidersForService = (capabilitiesPayload, serviceType) => {
  const entry = capabilitiesPayload?.serviceRegistry?.[serviceType];
  return Array.isArray(entry?.externalProviders) ? entry.externalProviders : [];
};

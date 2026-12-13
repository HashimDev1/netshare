import { AGENT_TOOL_DECLARATIONS } from './intelligenceAgentTools.js';

export const TOOL_GROUPS = Object.freeze({
  COLLECTION: 'category_a_collection',
  CLIENT_INTELLIGENCE: 'category_b_client_intelligence',
});

export const CATEGORY_A_COLLECTION_TOOLS = Object.freeze([
  'DiscoverLinks',
  'CollectPage',
  'CollectWebPage',
  'CollectSelectedLinks',
  'DiscoverAndCollectLinks',
  'CreateMonitoringRequest',
  'RunPageInspection',
  'CheckSslCertificate',
  'RunServiceAudit',
]);

export const REGISTERED_TOOL_NAMES = Object.freeze([
  'DiscoverLinks',
  'CollectPage',
  'CollectWebPage',
  'CollectSelectedLinks',
  'DiscoverAndCollectLinks',
  'SearchCollection',
  'ReadCollectedPage',
  'InspectPageMetadata',
  'ReadDocumentChunks',
  'ExtractStructuredData',
  'ExtractEntitiesAndSpecs',
  'CompareSources',
  'BuildComparisonTable',
  'DetectContradictions',
  'CalculateNumericMetrics',
  'EvaluateEvidenceCoverage',
  'GenerateChartSpec',
  'GenerateComparisonReport',
  'PrepareExport',
  'AnalyzeChanges',
  'GeneratePDF',
  'GenerateHTML',
  'GenerateJSON',
  'GenerateCSV',
  'CreateMonitoringRequest',
  'RunPageInspection',
  'GetPageInspectionResult',
  'CheckSslCertificate',
  'GetSslIntelligence',
  'GetEcommerceIntelligence',
  'GetContentChangeHistory',
  'GetUptimeIntelligence',
  'CheckRegionalAvailability',
  'RunServiceAudit',
  'GetTechnicalServiceResults',
  'SearchImportedProjects',
  'CompareProjects',
  'PlanHybridExecution',
  'GetConsolidatedReport',
]);

export const CATEGORY_B_INTELLIGENCE_TOOLS = Object.freeze(
  REGISTERED_TOOL_NAMES.filter(name => !CATEGORY_A_COLLECTION_TOOLS.includes(name))
);

const ALIAS_DESCRIPTIONS = Object.freeze({
  CollectPage: 'Legacy alias for CollectWebPage: request node collection of a single public URL.',
  CollectSelectedLinks: 'Legacy alias for DiscoverAndCollectLinks: request approval to collect selected frontier links.',
  ReadCollectedPage: 'Read structured metadata and sanitized text excerpt for a collected document.',
  ExtractStructuredData: 'Extract numeric prices, ratings, tables, and structured specifications from collected documents.',
  GenerateComparisonReport: 'Generate a structured multi-source comparison summary across collected documents.',
  AnalyzeChanges: 'Compare document hashes and structural changes between research runs.',
  GeneratePDF: 'Generate a downloadable PDF research report export.',
  GenerateHTML: 'Generate a downloadable HTML research report export.',
  GenerateJSON: 'Generate a downloadable JSON research report export.',
  GenerateCSV: 'Generate a downloadable CSV research report export.',
  CreateMonitoringRequest: 'Prepare a recurring monitor configuration requiring explicit client manual confirmation.',
});

export const TOOL_METADATA = Object.freeze({
  DiscoverLinks: {
    category: 'paid_collection',
    service: 'PUBLIC_DATA_FETCH',
    costModel: { type: 'per_task_quote', taskType: 'PUBLIC_DATA_FETCH', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, counts, links[]',
  },
  CollectPage: {
    category: 'paid_collection',
    service: 'PUBLIC_DATA_FETCH',
    costModel: { type: 'per_task_quote', taskType: 'PUBLIC_DATA_FETCH', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, message',
  },
  CollectWebPage: {
    category: 'paid_collection',
    service: 'PUBLIC_DATA_FETCH',
    costModel: { type: 'per_task_quote', taskType: 'PUBLIC_DATA_FETCH', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, message',
  },
  CollectSelectedLinks: {
    category: 'paid_collection',
    service: 'PUBLIC_DATA_FETCH',
    costModel: { type: 'per_task_quote', taskType: 'PUBLIC_DATA_FETCH', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, message',
  },
  DiscoverAndCollectLinks: {
    category: 'paid_collection',
    service: 'PUBLIC_DATA_FETCH',
    costModel: { type: 'per_task_quote', taskType: 'PUBLIC_DATA_FETCH', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, message',
  },
  SearchCollection: {
    category: 'evidence_read',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'collectedDocumentCount, matchCount, matches[]',
  },
  ReadCollectedPage: {
    category: 'evidence_read',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'documentId, url, title, excerpt, metadata',
  },
  InspectPageMetadata: {
    category: 'evidence_read',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'documentId, url, title, wordCount, nodeRegion, headingCount',
  },
  ReadDocumentChunks: {
    category: 'evidence_read',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'documentId, offset, totalLength, hasMore, content',
  },
  ExtractStructuredData: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'documentCount, records[], entities[]',
  },
  ExtractEntitiesAndSpecs: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'documentCount, entities[], attributes',
  },
  CompareSources: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'sourceCount, comparisons[], agreements[], disagreements[]',
  },
  BuildComparisonTable: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'title, columns[], rows[]',
  },
  DetectContradictions: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'contradictionCount, contradictions[]',
  },
  CalculateNumericMetrics: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'valid, operation, count, min, max, average, deltaPct',
  },
  EvaluateEvidenceCoverage: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'coverageScore, missingItems[], limitations[]',
  },
  GenerateChartSpec: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'chartSpec{title, chartType, unit, series}',
  },
  GenerateComparisonReport: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'summaryMarkdown, sourceCount, findings[]',
  },
  PrepareExport: {
    category: 'export',
    service: 'netshare_intelligence_export',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 30000,
    cancellable: false,
    outputSummary: 'exportId, filename, format, sizeBytes',
  },
  AnalyzeChanges: {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'comparedDocuments, changedCount, unchangedCount',
  },
  GeneratePDF: {
    category: 'export',
    service: 'netshare_intelligence_export',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 30000,
    cancellable: false,
    outputSummary: 'exportId, filename, format, sizeBytes',
  },
  GenerateHTML: {
    category: 'export',
    service: 'netshare_intelligence_export',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 30000,
    cancellable: false,
    outputSummary: 'exportId, filename, format, sizeBytes',
  },
  GenerateJSON: {
    category: 'export',
    service: 'netshare_intelligence_export',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 30000,
    cancellable: false,
    outputSummary: 'exportId, filename, format, sizeBytes',
  },
  GenerateCSV: {
    category: 'export',
    service: 'netshare_intelligence_export',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 30000,
    cancellable: false,
    outputSummary: 'exportId, filename, format, sizeBytes',
  },
  CreateMonitoringRequest: {
    category: 'monitoring',
    service: 'CONTENT_CHANGE_MONITOR',
    costModel: { type: 'recurring_manual_confirmation', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, message',
  },
  RunPageInspection: {
    category: 'paid_node_task',
    service: 'BROWSER_PAGE_INSPECT',
    costModel: { type: 'per_task_quote', taskType: 'BROWSER_PAGE_INSPECT', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, message',
  },
  GetPageInspectionResult: {
    category: 'evidence_read',
    service: 'BROWSER_PAGE_INSPECT',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'count, inspections[]',
  },
  CheckSslCertificate: {
    category: 'paid_node_task',
    service: 'SSL_CERTIFICATE_CHECK',
    costModel: { type: 'per_task_quote', taskType: 'SSL_CERTIFICATE_CHECK', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, message',
  },
  GetSslIntelligence: {
    category: 'evidence_read',
    service: 'SSL_CERTIFICATE_CHECK',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'adHocChecks[], monitors[]',
  },
  GetEcommerceIntelligence: {
    category: 'evidence_read',
    service: 'ECOMMERCE_MONITOR',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'monitorCount, monitors[]',
  },
  GetContentChangeHistory: {
    category: 'evidence_read',
    service: 'CONTENT_CHANGE_MONITOR',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'monitorCount, monitors[]',
  },
  GetUptimeIntelligence: {
    category: 'evidence_read',
    service: 'REGIONAL_UPTIME_MONITOR',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'monitorCount, monitors[], incidentTimeline[]',
  },
  CheckRegionalAvailability: {
    category: 'availability',
    service: 'region_availability',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'totalOnlineNodes, verifiedCountriesCount, regions[]',
  },
  RunServiceAudit: {
    category: 'paid_collection',
    service: 'service_audit',
    costModel: { type: 'per_task_quote', taskType: 'performance_testing', approvalRequired: true },
    requiresDistributedNode: true,
    timeoutMs: 30000,
    cancellable: true,
    outputSummary: 'approvalRequired, approval, serviceType',
  },
  GetTechnicalServiceResults: {
    category: 'evidence_read',
    service: 'technical_audits',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'totalFound, serviceTypesQueried, results[]',
  },
  SearchImportedProjects: {
    category: 'evidence_read',
    service: 'cross_project_search',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'projectsChecked, matches[]',
  },
  CompareProjects: {
    category: 'comparison',
    service: 'cross_project_comparison',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'comparable, comparisonTable, extractedProductsSample[], sharedUrlDeltas[]',
  },
  PlanHybridExecution: {
    category: 'analysis',
    service: 'hybrid_execution_planner',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 10000,
    cancellable: false,
    outputSummary: 'plan, zeroCreditsSpent',
  },
  GetConsolidatedReport: {
    category: 'evidence_read',
    service: 'consolidated_intelligence_report',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'report',
  },
});

const DECLARATION_BY_NAME = new Map(AGENT_TOOL_DECLARATIONS.map(d => [d.name, d]));

const EXPORT_ALIAS_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    variant: { type: 'string', enum: ['default', 'original', 'reader'] },
    documentId: { type: 'string' },
  },
  additionalProperties: false,
});

const ALIAS_TOOL_SCHEMAS = Object.freeze({
  CollectPage: DECLARATION_BY_NAME.get('CollectWebPage')?.parameters,
  CollectSelectedLinks: DECLARATION_BY_NAME.get('DiscoverAndCollectLinks')?.parameters,
  ReadCollectedPage: Object.freeze({
    type: 'object',
    properties: {
      documentId: { type: 'string', description: 'Collected document ID' },
    },
    required: ['documentId'],
    additionalProperties: false,
  }),
  ExtractStructuredData: Object.freeze({
    type: 'object',
    properties: {
      focusKeys: { type: 'array', items: { type: 'string' } },
      limit: { type: 'integer' },
    },
    additionalProperties: false,
  }),
  GeneratePDF: EXPORT_ALIAS_SCHEMA,
  GenerateHTML: EXPORT_ALIAS_SCHEMA,
  GenerateJSON: EXPORT_ALIAS_SCHEMA,
  GenerateCSV: EXPORT_ALIAS_SCHEMA,
});

const TOOL_RANGE_RULES = Object.freeze({
  DiscoverLinks: { limit: { min: 1, max: 100 } },
  CollectSelectedLinks: { maxCount: { min: 1, max: 25 } },
  DiscoverAndCollectLinks: { maxCount: { min: 1, max: 25 } },
  SearchCollection: { limit: { min: 1, max: 50 } },
  ReadDocumentChunks: { offset: { min: 0, max: 5_000_000 }, limit: { min: 100, max: 6000 } },
  AnalyzeChanges: { limit: { min: 1, max: 100 } },
  GetPageInspectionResult: { limit: { min: 1, max: 20 } },
  GetSslIntelligence: { limit: { min: 1, max: 20 } },
  GetEcommerceIntelligence: { limit: { min: 1, max: 20 } },
  GetContentChangeHistory: { limit: { min: 1, max: 20 } },
  GetUptimeIntelligence: { limit: { min: 1, max: 20 } },
  GetTechnicalServiceResults: { limit: { min: 1, max: 25 } },
  SearchImportedProjects: { limit: { min: 1, max: 25 } },
  PlanHybridExecution: { executionLimit: { min: 1, max: 100 }, maxCreditBudget: { min: 1, max: 50000 } },
  CreateMonitoringRequest: {
    expectedStatusCode: { min: 100, max: 599 },
    warningDays: { min: 1, max: 90 },
    intervalMinutes: { min: 5, max: 1440 },
    maxRuns: { min: 1, max: 500 },
    maxBudgetCredits: { min: 1, max: 50000 },
  },
});

export const getToolDefinition = (name) => {
  if (!REGISTERED_TOOL_NAMES.includes(name)) return null;
  const meta = TOOL_METADATA[name] || {
    category: 'analysis',
    service: 'netshare_intelligence',
    costModel: { type: 'free' },
    requiresDistributedNode: false,
    timeoutMs: 15000,
    cancellable: false,
    outputSummary: 'result',
  };
  const decl = DECLARATION_BY_NAME.get(name) || null;
  const isCollectionTool = CATEGORY_A_COLLECTION_TOOLS.includes(name);
  const toolGroup = isCollectionTool ? TOOL_GROUPS.COLLECTION : TOOL_GROUPS.CLIENT_INTELLIGENCE;
  return {
    name,
    description: decl?.description || ALIAS_DESCRIPTIONS[name] || `Authorized NetShare tool ${name}.`,
    toolGroup,
    category: meta.category,
    service: meta.service,
    costModel: meta.costModel,
    requiresDistributedNode: Boolean(meta.requiresDistributedNode),
    executionBoundary: isCollectionTool
      ? {
          canCreateNodeTask: true,
          mayConsumeNodeCredits: true,
          requiresClientApproval: true,
          worksWhenNodesOffline: false,
        }
      : {
          canCreateNodeTask: false,
          mayConsumeNodeCredits: false,
          requiresClientApproval: false,
          worksWhenNodesOffline: true,
        },
    timeoutMs: meta.timeoutMs,
    cancellable: Boolean(meta.cancellable),
    llmExposed: Boolean(decl),
    inputSchema: decl?.parameters || ALIAS_TOOL_SCHEMAS[name] || Object.freeze({ type: 'object', properties: {}, additionalProperties: false }),
    outputSummary: meta.outputSummary,
  };
};

export const getToolCatalog = () => REGISTERED_TOOL_NAMES.map(name => getToolDefinition(name));

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

const validateAndCoerceProperty = (key, rawVal, propSchema) => {
  if (rawVal === undefined || rawVal === null) return { ok: true, value: rawVal };
  const expected = propSchema?.type;
  let value = rawVal;

  if (expected === 'string') {
    if (typeof rawVal !== 'string') {
      return { ok: false, error: `Parameter '${key}' must be a string.` };
    }
    const maxLen = key.toLowerCase().includes('url') ? 2048 : 4000;
    if (rawVal.length > maxLen) {
      return { ok: false, error: `Parameter '${key}' exceeds max length (${maxLen}).` };
    }
    value = rawVal;
  } else if (expected === 'integer') {
    if (typeof rawVal === 'string' && /^-?\d+$/.test(rawVal.trim())) {
      value = Number.parseInt(rawVal.trim(), 10);
    } else if (typeof rawVal === 'number' && Number.isInteger(rawVal)) {
      value = rawVal;
    } else {
      return { ok: false, error: `Parameter '${key}' must be an integer.` };
    }
  } else if (expected === 'number') {
    if (typeof rawVal === 'string' && rawVal.trim() !== '' && Number.isFinite(Number(rawVal.trim()))) {
      value = Number(rawVal.trim());
    } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      value = rawVal;
    } else {
      return { ok: false, error: `Parameter '${key}' must be a finite number.` };
    }
  } else if (expected === 'boolean') {
    if (typeof rawVal !== 'boolean') {
      return { ok: false, error: `Parameter '${key}' must be a boolean.` };
    }
  } else if (expected === 'array') {
    if (!Array.isArray(rawVal)) {
      return { ok: false, error: `Parameter '${key}' must be an array.` };
    }
    if (rawVal.length > 100) {
      return { ok: false, error: `Parameter '${key}' exceeds max 100 items.` };
    }
    if (propSchema?.items?.type) {
      const coercedItems = [];
      for (let i = 0; i < rawVal.length; i += 1) {
        const itemRes = validateAndCoerceProperty(`${key}[${i}]`, rawVal[i], propSchema.items);
        if (!itemRes.ok) return itemRes;
        coercedItems.push(itemRes.value);
      }
      value = coercedItems;
    }
  } else if (expected === 'object') {
    if (!isPlainObject(rawVal)) {
      return { ok: false, error: `Parameter '${key}' must be an object.` };
    }
  }

  if (Array.isArray(propSchema?.enum) && !propSchema.enum.includes(value)) {
    return {
      ok: false,
      error: `Parameter '${key}' must be one of: ${propSchema.enum.join(', ')}.`,
    };
  }
  return { ok: true, value };
};

export const validateToolArguments = (name, args) => {
  const def = getToolDefinition(name);
  if (!def) {
    return {
      ok: false,
      code: 'TOOL_FORBIDDEN',
      value: {},
      errors: [`Unauthorized or unknown agent tool '${name}'.`],
      strippedKeys: [],
    };
  }

  const input = (args === undefined || args === null) ? {} : args;
  if (!isPlainObject(input)) {
    return {
      ok: false,
      code: 'INVALID_TOOL_ARGUMENTS',
      value: {},
      errors: ['Tool arguments must be a plain JSON object.'],
      strippedKeys: [],
    };
  }

  const schema = def.inputSchema || Object.freeze({ type: 'object', properties: {}, additionalProperties: false });
  const props = schema.properties || {};
  const propNames = Object.keys(props);
  const errors = [];
  const strippedKeys = [];
  const clean = {};

  if (schema.additionalProperties !== true) {
    for (const [k, v] of Object.entries(input)) {
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        clean[k] = v;
      } else {
        strippedKeys.push(k);
      }
    }
  } else {
    Object.assign(clean, input);
  }

  const rangeRules = TOOL_RANGE_RULES[name] || {};
  for (const key of propNames) {
    if (!Object.prototype.hasOwnProperty.call(clean, key) || clean[key] === undefined) continue;
    const res = validateAndCoerceProperty(key, clean[key], props[key]);
    if (!res.ok) {
      errors.push(res.error);
      continue;
    }
    const rule = rangeRules[key];
    if (rule && typeof res.value === 'number') {
      if (rule.min != null && res.value < rule.min) {
        errors.push(`Parameter '${key}' must be at least ${rule.min}.`);
        continue;
      }
      if (rule.max != null && res.value > rule.max) {
        errors.push(`Parameter '${key}' must not exceed ${rule.max}.`);
        continue;
      }
    }
    clean[key] = res.value;
  }

  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const reqKey of required) {
    const val = clean[reqKey];
    const missing = val === undefined || val === null || (typeof val === 'string' && val.trim() === '');
    if (missing) {
      errors.push(`Missing required parameter '${reqKey}'.`);
    }
  }

  return {
    ok: errors.length === 0,
    code: errors.length === 0 ? null : 'INVALID_TOOL_ARGUMENTS',
    value: clean,
    errors,
    strippedKeys,
  };
};

export const withToolTimeout = async (promiseOrFactory, ms, toolName, externalSignal = null) => {
  const timeoutMs = Math.max(1, Number(ms || 15000));
  const controller = new AbortController();
  let timer = null;
  const onExternalAbort = () => {
    const cancelErr = new Error(`Tool '${toolName}' cancelled by client.`);
    cancelErr.name = 'AbortError';
    cancelErr.code = 'AGENT_CANCELLED';
    cancelErr.status = 499;
    controller.abort(cancelErr);
  };
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    if (controller.signal.aborted) {
      throw controller.signal.reason || Object.assign(new Error(`Tool '${toolName}' cancelled by client.`), { name: 'AbortError', code: 'AGENT_CANCELLED', status: 499 });
    }
    const targetPromise = typeof promiseOrFactory === 'function'
      ? promiseOrFactory(controller.signal)
      : promiseOrFactory;

    return await Promise.race([
      targetPromise,
      new Promise((_, reject) => {
        if (externalSignal) {
          controller.signal.addEventListener('abort', () => {
            reject(controller.signal.reason || Object.assign(new Error(`Tool '${toolName}' aborted.`), { name: 'AbortError', code: 'AGENT_CANCELLED', status: 499 }));
          }, { once: true });
        }
        timer = setTimeout(() => {
          const err = new Error(`Tool '${toolName}' timed out after ${timeoutMs}ms.`);
          err.status = 504;
          err.statusCode = 504;
          err.code = 'TOOL_TIMEOUT';
          err.isOperational = true;
          controller.abort(err);
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
};

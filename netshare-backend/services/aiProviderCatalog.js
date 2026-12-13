import config from '../config/env.js';

export const PROVIDER_LABELS = Object.freeze({
  gemini: 'Gemini',
  groq: 'Groq',
  cloudflare: 'Cloudflare Workers AI',
  cohere: 'Cohere',
  openai_compatible: 'OpenAI Compatible',
  openai_responses: 'OpenAI Responses',
});

const DEPRECATED_MODEL_PATTERNS = [
  /deepseek/i,
  /^gemini-1\.0/i,
  /^gemini-1\.5/i,
  /^gemini-pro$/i,
  /^llama3-(?:8b|70b)-8192$/i,
];

const PAID_ONLY_MODEL_PATTERNS = [
  /\bopenrouter\b/i,
  /\bnvidia\b/i,
  /^gpt-4o(?!-mini)/i,
  /^gpt-4\.1(?!-mini)/i,
  /^gpt-4-turbo/i,
  /^o[134](?:-|$)/i,
  /^claude-/i,
];

export const AI_PROVIDER_MODELS = Object.freeze({
  gemini: [
    {
      id: 'gemini-3.5-flash-lite',
      label: 'Gemini 3.5 Flash-Lite',
      family: 'Gemini 3.5',
      provider: 'gemini',
      capabilities: ['general', 'fast', 'documents', 'structured', 'reasoning', 'reports', 'tools', 'vision'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      supportsVision: true,
      contextWindow: 1000000,
      freeTier: true,
    },
    {
      id: 'gemini-3.1-flash-lite',
      label: 'Gemini 3.1 Flash-Lite',
      family: 'Gemini 3.1',
      provider: 'gemini',
      capabilities: ['general', 'fast', 'structured', 'tools', 'vision'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      supportsVision: true,
      contextWindow: 1000000,
      freeTier: true,
    },
    {
      id: 'gemini-3.1-pro-preview',
      label: 'Gemini 3.1 Pro',
      family: 'Gemini 3.1',
      provider: 'gemini',
      capabilities: ['reasoning', 'documents', 'comparison', 'reports', 'tools', 'vision'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      supportsVision: true,
      contextWindow: 1000000,
      freeTier: true,
    },
    {
      id: 'gemini-flash-latest',
      label: 'Gemini Flash Latest',
      family: 'Gemini Flash',
      provider: 'gemini',
      capabilities: ['general', 'documents', 'tools', 'vision'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      supportsVision: true,
      contextWindow: 1000000,
      freeTier: true,
    },
  ],
  groq: [
    {
      id: 'openai/gpt-oss-120b',
      label: 'GPT-OSS 120B',
      family: 'GPT-OSS',
      provider: 'groq',
      capabilities: ['reasoning', 'comparison', 'reports', 'tools', 'structured'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 131072,
      freeTier: true,
    },
    {
      id: 'openai/gpt-oss-20b',
      label: 'GPT-OSS 20B',
      family: 'GPT-OSS',
      provider: 'groq',
      capabilities: ['general', 'fast', 'tools', 'structured'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 131072,
      freeTier: true,
    },
    {
      id: 'qwen/qwen3.8-27b',
      label: 'Qwen 3.8 27B',
      family: 'Qwen',
      provider: 'groq',
      capabilities: ['structured', 'extraction', 'tools'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 32768,
      freeTier: true,
    },
    {
      id: 'llama-3.3-70b-versatile',
      label: 'Llama 3.3 70B',
      family: 'Llama',
      provider: 'groq',
      capabilities: ['reasoning', 'documents', 'comparison', 'tools'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 131072,
      freeTier: true,
    },
    {
      id: 'llama-3.1-8b-instant',
      label: 'Llama 3.1 8B',
      family: 'Llama',
      provider: 'groq',
      capabilities: ['general', 'fast', 'tools'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 131072,
      freeTier: true,
    },
  ],
  cloudflare: [
    {
      id: '@cf/google/gemma-4-26b-a4b-it',
      label: 'Gemma 4 26B',
      family: 'Gemma',
      provider: 'cloudflare',
      capabilities: ['general', 'structured', 'extraction', 'documents'],
      supportsTools: false,
      supportsJson: true,
      supportsStreaming: true,
      estimatedNeuronsPerCall: 220,
      neuronWeightPerToken: 0.08,
      contextWindow: 32768,
      freeTier: true,
    },
    {
      id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      label: 'Llama 3.3 70B Fast',
      family: 'Llama',
      provider: 'cloudflare',
      capabilities: ['reasoning', 'general', 'documents', 'tools'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      estimatedNeuronsPerCall: 360,
      neuronWeightPerToken: 0.14,
      contextWindow: 32768,
      freeTier: true,
    },
    {
      id: '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
      label: 'Llama 3.1 8B Fast',
      family: 'Llama',
      provider: 'cloudflare',
      capabilities: ['general', 'fast'],
      supportsTools: false,
      supportsJson: false,
      supportsStreaming: true,
      estimatedNeuronsPerCall: 90,
      neuronWeightPerToken: 0.03,
      contextWindow: 32768,
      freeTier: true,
    },
    {
      id: '@cf/qwen/qwen3.8-27b',
      label: 'Qwen 3.8 27B',
      family: 'Qwen',
      provider: 'cloudflare',
      capabilities: ['structured', 'extraction', 'tools'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      estimatedNeuronsPerCall: 220,
      neuronWeightPerToken: 0.08,
      contextWindow: 32768,
      freeTier: true,
    },
    {
      id: '@cf/zai-org/glm-4.7-flash',
      label: 'GLM 4.7 Flash',
      family: 'GLM',
      provider: 'cloudflare',
      capabilities: ['general', 'fast', 'structured'],
      supportsTools: false,
      supportsJson: true,
      supportsStreaming: true,
      estimatedNeuronsPerCall: 120,
      neuronWeightPerToken: 0.04,
      contextWindow: 32768,
      freeTier: true,
    },
    {
      id: '@cf/openai/gpt-oss-120b',
      label: 'GPT-OSS 120B',
      family: 'GPT-OSS',
      provider: 'cloudflare',
      capabilities: ['reasoning', 'comparison', 'tools'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      estimatedNeuronsPerCall: 480,
      neuronWeightPerToken: 0.18,
      contextWindow: 65536,
      freeTier: true,
    },
    {
      id: '@cf/openai/gpt-oss-20b',
      label: 'GPT-OSS 20B',
      family: 'GPT-OSS',
      provider: 'cloudflare',
      capabilities: ['general', 'fast', 'tools'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      estimatedNeuronsPerCall: 160,
      neuronWeightPerToken: 0.06,
      contextWindow: 65536,
      freeTier: true,
    },
  ],
  cohere: [
    {
      id: 'command-a-plus-05-2026',
      label: 'Command A+',
      family: 'Command A+',
      provider: 'cohere',
      capabilities: ['reasoning', 'comparison', 'documents', 'reports', 'tools', 'v2_docs'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 256000,
      freeTier: true,
    },
    {
      id: 'command-a-reasoning-08-2025',
      label: 'Command A Reasoning',
      family: 'Command A Reasoning',
      provider: 'cohere',
      capabilities: ['reasoning', 'comparison', 'tools'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 256000,
      freeTier: true,
    },
    {
      id: 'command-a-03-2025',
      label: 'Command A',
      family: 'Command A',
      provider: 'cohere',
      capabilities: ['documents', 'structured', 'reports', 'tools', 'v2_docs'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 256000,
      freeTier: true,
    },
    {
      id: 'command-r-plus-08-2024',
      label: 'Command R+',
      family: 'Command R+',
      provider: 'cohere',
      capabilities: ['documents', 'comparison', 'reports', 'tools', 'v2_docs'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 128000,
      freeTier: true,
    },
    {
      id: 'command-r-08-2024',
      label: 'Command R',
      family: 'Command R',
      provider: 'cohere',
      capabilities: ['general', 'fast', 'documents', 'tools', 'v2_docs'],
      supportsTools: true,
      supportsJson: true,
      supportsStreaming: true,
      contextWindow: 128000,
      freeTier: true,
    },
  ],
});

export const isModelDeprecated = (modelId) => {
  const m = String(modelId || '').trim();
  if (!m) return false;
  return DEPRECATED_MODEL_PATTERNS.some((rx) => rx.test(m));
};

export const isPaidOrDisallowedModel = (modelId, provider = '') => {
  const m = String(modelId || '').trim();
  const p = String(provider || '').trim().toLowerCase();
  if (p === 'openrouter' || p === 'nvidia') return true;
  if (!m) return false;
  return PAID_ONLY_MODEL_PATTERNS.some((rx) => rx.test(m));
};

export const findModelSpec = (provider, modelId) => {
  const p = String(provider || '').trim().toLowerCase();
  const list = AI_PROVIDER_MODELS[p] || [];
  return list.find((item) => item.id === modelId) || null;
};

export const inferProviderForModel = (modelId, aiConfig = config.aiProvider) => {
  const clean = String(modelId || '').trim();
  if (!clean || clean === 'auto') return null;

  for (const [provider, list] of Object.entries(AI_PROVIDER_MODELS)) {
    if (list.some((m) => m.id === clean)) return provider;
  }
  if (clean.startsWith('@cf/')) return 'cloudflare';
  if (/^command-/i.test(clean)) return 'cohere';
  if (/^gemini-/i.test(clean)) return 'gemini';
  if (
    clean === aiConfig?.groq?.primaryModel ||
    clean === aiConfig?.groq?.fastModel ||
    clean === aiConfig?.groq?.extractionModel
  ) {
    return 'groq';
  }
  if (
    clean === aiConfig?.cloudflare?.model ||
    clean === aiConfig?.cloudflare?.fastModel
  ) {
    return 'cloudflare';
  }
  if (
    clean === aiConfig?.cohere?.primaryModel ||
    clean === aiConfig?.cohere?.reasoningModel ||
    clean === aiConfig?.cohere?.fastModel
  ) {
    return 'cohere';
  }
  return null;
};

export const estimateCloudflareNeurons = (modelId, inputChars = 400, totalTokens = 0) => {
  const spec = findModelSpec('cloudflare', modelId);
  const base = spec?.estimatedNeuronsPerCall ?? 200;
  const weight = spec?.neuronWeightPerToken ?? 0.08;
  const approxTokens = totalTokens > 0 ? totalTokens : Math.ceil(Math.max(50, inputChars) / 4);
  return Math.max(25, Math.round(base + approxTokens * weight));
};

export const getProviderCredentials = (provider, aiConfig = config.aiProvider) => {
  const ai = aiConfig || {};
  const p = String(provider || '').trim().toLowerCase();
  const hasExplicitKey = ai.provider === p && ai.apiKey !== undefined;
  if (p === 'gemini') {
    const key = (hasExplicitKey ? String(ai.apiKey) : (ai.gemini?.apiKey || '')).trim();
    const explicitEnabled = hasExplicitKey ? Boolean(key) : ai.gemini?.enabled;
    return {
      provider: 'gemini',
      enabled: explicitEnabled === false ? false : Boolean(key),
      configured: Boolean(key) && explicitEnabled !== false,
      apiKey: key,
      baseUrl: ((ai.provider === 'gemini' && ai.baseUrl) ? ai.baseUrl : (ai.gemini?.baseUrl || '')).trim(),
      defaultModel: (ai.provider === 'gemini' && ai.model) ? ai.model : (ai.gemini?.primaryModel || 'gemini-3.5-flash-lite'),
    };
  }
  if (p === 'groq') {
    const key = (hasExplicitKey ? String(ai.apiKey) : (ai.groq?.apiKey || '')).trim();
    const explicitEnabled = hasExplicitKey ? Boolean(key) : ai.groq?.enabled;
    return {
      provider: 'groq',
      enabled: explicitEnabled === false ? false : Boolean(key),
      configured: Boolean(key) && explicitEnabled !== false,
      apiKey: key,
      baseUrl: ((ai.provider === 'groq' && ai.baseUrl) ? ai.baseUrl : (ai.groq?.baseUrl || 'https://api.groq.com/openai/v1')).trim(),
      defaultModel: (ai.provider === 'groq' && ai.model) ? ai.model : (ai.groq?.primaryModel || 'openai/gpt-oss-120b'),
    };
  }
  if (p === 'cloudflare') {
    const accountId = (ai.cloudflare?.accountId || '').trim();
    const apiToken = (hasExplicitKey ? String(ai.apiKey) : (ai.cloudflare?.apiToken || '')).trim();
    const baseUrl = (
      (ai.provider === 'cloudflare' && ai.baseUrl) ? ai.baseUrl :
      (ai.cloudflare?.baseUrl || (accountId ? `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1` : ''))
    ).trim();
    const enabled = hasExplicitKey ? Boolean(apiToken) : Boolean(ai.cloudflare?.enabled);
    return {
      provider: 'cloudflare',
      enabled,
      configured: Boolean(enabled && accountId && apiToken && baseUrl),
      apiKey: apiToken,
      accountId,
      baseUrl,
      defaultModel: (ai.provider === 'cloudflare' && ai.model) ? ai.model : (ai.cloudflare?.model || '@cf/google/gemma-4-26b-a4b-it'),
      dailyNeuronLimit: ai.cloudflare?.dailyNeuronLimit || 10000,
    };
  }
  if (p === 'cohere') {
    const apiKey = (hasExplicitKey ? String(ai.apiKey) : (ai.cohere?.apiKey || '')).trim();
    const enabled = hasExplicitKey ? Boolean(apiKey) : Boolean(ai.cohere?.enabled);
    return {
      provider: 'cohere',
      enabled,
      configured: Boolean(enabled && apiKey),
      apiKey,
      baseUrl: ((ai.provider === 'cohere' && ai.baseUrl) ? ai.baseUrl : (ai.cohere?.baseUrl || 'https://api.cohere.ai/compatibility/v1')).trim(),
      v2BaseUrl: (ai.cohere?.v2BaseUrl || 'https://api.cohere.com/v2').trim(),
      defaultModel: (ai.provider === 'cohere' && ai.model) ? ai.model : (ai.cohere?.primaryModel || 'command-a-plus-05-2026'),
      monthlyRequestLimit: ai.cohere?.monthlyRequestLimit || 1000,
    };
  }
  return null;
};

const TASK_ROUTING_PRIORITIES = {
  general_conversation: [
    ['groq', 'fast'],
    ['cloudflare', 'fast'],
    ['cohere', 'fast'],
    ['gemini', 'fast'],
    ['gemini', 'primary'],
    ['cohere', 'primary'],
  ],
  complex_reasoning: [
    ['groq', 'primary'],
    ['cohere', 'primary'],
    ['cohere', 'reasoning'],
    ['cloudflare', '@cf/openai/gpt-oss-120b'],
    ['gemini', 'primary'],
  ],
  document_analysis: [
    ['gemini', 'primary'],
    ['cohere', 'command-a-03-2025'],
    ['cohere', 'primary'],
    ['cohere', 'command-r-plus-08-2024'],
    ['cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
    ['cloudflare', 'primary'],
    ['groq', 'primary'],
  ],
  structured_extraction: [
    ['groq', 'extraction'],
    ['cloudflare', '@cf/qwen/qwen3.8-27b'],
    ['cloudflare', 'primary'],
    ['gemini', 'primary'],
    ['cohere', 'command-a-03-2025'],
    ['groq', 'fast'],
  ],
  project_comparison: [
    ['cohere', 'primary'],
    ['groq', 'primary'],
    ['cohere', 'command-r-plus-08-2024'],
    ['gemini', 'primary'],
    ['cloudflare', '@cf/openai/gpt-oss-120b'],
  ],
  research_planning: [
    ['gemini', 'primary'],
    ['cohere', 'primary'],
    ['groq', 'primary'],
    ['cohere', 'command-a-03-2025'],
    ['cloudflare', '@cf/openai/gpt-oss-120b'],
    ['cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
  ],
  vision_analysis: [
    ['gemini', 'primary'],
    ['gemini', 'fast'],
  ],
};

const resolveSlotModel = (provider, slot, aiConfig) => {
  const ai = aiConfig || {};
  if (slot && (slot.includes('/') || slot.startsWith('@cf/') || slot.startsWith('command-') || slot.startsWith('gemini-'))) {
    return slot;
  }
  if (provider === 'gemini') {
    return slot === 'fast'
      ? (ai.gemini?.fastModel || 'gemini-3.1-flash-lite')
      : (ai.gemini?.primaryModel || 'gemini-3.5-flash-lite');
  }
  if (provider === 'groq') {
    if (slot === 'fast') return ai.groq?.fastModel || 'openai/gpt-oss-20b';
    if (slot === 'extraction') return ai.groq?.extractionModel || 'qwen/qwen3.8-27b';
    return ai.groq?.primaryModel || 'openai/gpt-oss-120b';
  }
  if (provider === 'cloudflare') {
    return slot === 'fast'
      ? (ai.cloudflare?.fastModel || '@cf/meta/llama-3.1-8b-instruct-fp8-fast')
      : (ai.cloudflare?.model || '@cf/google/gemma-4-26b-a4b-it');
  }
  if (provider === 'cohere') {
    if (slot === 'reasoning') return ai.cohere?.reasoningModel || 'command-a-reasoning-08-2025';
    if (slot === 'fast') return ai.cohere?.fastModel || 'command-r-08-2024';
    return ai.cohere?.primaryModel || 'command-a-plus-05-2026';
  }
  return '';
};

export const buildRoutingCandidates = ({
  requestedProvider = 'auto',
  requestedModel = 'auto',
  taskType = 'general_conversation',
  requiresTools = false,
  requiresJson = false,
  requiresVision = false,
  aiConfig = config.aiProvider,
  isCandidateEligible = () => true,
}) => {
  const reqProv = String(requestedProvider || 'auto').trim().toLowerCase();
  const reqModel = String(requestedModel || '').trim();
  const list = [];
  const seen = new Set();

  const pushCandidate = (provider, model) => {
    if (!provider || !model) return;
    const key = `${provider}:${model}`;
    if (seen.has(key)) return;
    const creds = getProviderCredentials(provider, aiConfig);
    if (!creds || !creds.configured) return;
    if (aiConfig?.freeOnly !== false && isPaidOrDisallowedModel(model, provider)) return;
    if (isModelDeprecated(model)) return;
    const spec = findModelSpec(provider, model);
    if (requiresTools && spec && spec.supportsTools === false) return;
    if (requiresJson && spec && spec.supportsJson === false) return;
    if (requiresVision && (!spec || spec.supportsVision !== true)) return;
    if (!isCandidateEligible(provider, model, creds)) return;
    seen.add(key);
    list.push({
      provider,
      model,
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      v2BaseUrl: creds.v2BaseUrl || '',
      accountId: creds.accountId || '',
      dailyNeuronLimit: creds.dailyNeuronLimit,
      monthlyRequestLimit: creds.monthlyRequestLimit,
      spec,
    });
  };

  if (reqModel && reqModel !== 'auto') {
    const inferred = reqProv !== 'auto' ? reqProv : inferProviderForModel(reqModel, aiConfig);
    if (inferred) {
      pushCandidate(inferred, reqModel);
    }
  } else if (reqProv && reqProv !== 'auto') {
    const defaultM = resolveSlotModel(reqProv, requiresTools ? 'primary' : (taskType === 'general_conversation' ? 'fast' : 'primary'), aiConfig);
    pushCandidate(reqProv, defaultM);
  }

  const normalizedTask = TASK_ROUTING_PRIORITIES[taskType] ? taskType : 'general_conversation';
  for (const [prov, slot] of TASK_ROUTING_PRIORITIES[normalizedTask]) {
    pushCandidate(prov, resolveSlotModel(prov, slot, aiConfig));
  }

  // Add remaining primary/fast candidates across all 4 providers as bounded fallbacks
  for (const prov of ['gemini', 'cohere', 'groq', 'cloudflare']) {
    for (const m of AI_PROVIDER_MODELS[prov] || []) {
      pushCandidate(prov, m.id);
    }
  }

  return list;
};

/**
 * Safe External AI Provider Integration Test Harness (Phase H §3)
 * - Never prints or logs API keys or full secret config values.
 * - Verifies configured provider connectivity cleanly when AI_PROVIDER + AI_API_KEY are set,
 *   or tests graceful circuit-breaker / local_deterministic fallback when unset.
 */
import dotenv from 'file:///f:/NetshareCode/NetshareCode/netshare-backend/node_modules/dotenv/lib/main.js';
dotenv.config({ path: 'f:/NetshareCode/NetshareCode/netshare-backend/.env' });
const { generateHybridCompletion, getAiProviderHealth } = await import('file:///f:/NetshareCode/NetshareCode/netshare-backend/services/aiProviderService.js');

const health = getAiProviderHealth();
console.log('AI Provider Health Snapshot:', JSON.stringify({
  externalConfigured: health.externalConfigured,
  provider: health.provider,
  supportedProviders: health.supportedProviders,
  model: health.model,
  timeoutMs: health.timeoutMs,
  maxRetries: health.maxRetries,
}, null, 2));

if (!health.externalConfigured) {
  console.log('External AI credentials not configured; verifying honest outage/fallback circuit breaker (zero secret exposure)...');
  const fallbackRes = await generateHybridCompletion({
    systemPrompt: 'Summarize only verified facts.',
    userPrompt: 'Compare source A (PKR 100) and source B (PKR 120).',
    localFallbackFn: () => ({ text: 'Local evidence fallback summary verified.' }),
    overrideConfig: { provider: 'openai_compatible', baseUrl: 'http://127.0.0.1:59998/v1', apiKey: 'sk-redaction-check-12345678', timeoutMs: 600, maxRetries: 0 },
  });
  console.log('Fallback Verification:', JSON.stringify({
    providerMode: fallbackRes.providerMode,
    modelUsed: fallbackRes.modelUsed,
    secretRedacted: !String(fallbackRes.fallbackReason || '').includes('sk-redaction-check'),
    usage: fallbackRes.usage,
  }, null, 2));
} else {
  const liveRes = await generateHybridCompletion({
    systemPrompt: 'Respond in JSON: {"ok":true,"mode":"external"} using only provided prompt data.',
    userPrompt: 'Ping check.',
    localFallbackFn: () => ({ text: 'Fallback triggered unexpectedly.' }),
  });
  console.log('External Provider Verification:', JSON.stringify({
    providerMode: liveRes.providerMode,
    modelUsed: liveRes.modelUsed,
    usage: liveRes.usage,
    fallbackTriggered: Boolean(liveRes.fallbackReason),
  }, null, 2));
}

import Anthropic from '@anthropic-ai/sdk';
import { resolveUserProvider, providerLabel, isUncensoredModel } from './providers.js';
import { listAnthropicModels } from './anthropic.js';
import { parseDeepSeekEffort, parseOpenRouterReasoning } from './reasoning.js';

// Shared by the main-process IPC handler and the browser version's server
// (providerApi.js). Model discovery needs credentials and an endpoint, but
// does not require a selected model. `baseUrlFor` lets the Docker server reach
// LM Studio and Ollama on the host (localServerUrl in chatProxy.js).
export async function listProviderModels(input, { fetchImpl = globalThis.fetch, allowLocal = false, baseUrlFor = (provider) => provider.baseUrl } = {}) {
  const provider = resolveUserProvider({
    ...input,
    model: 'model-discovery',
    // OpenRouter exposes a public catalog, unlike the direct cloud APIs.
    apiKey: input?.id === 'openrouter' && !input?.apiKey ? 'public-catalog' : input?.apiKey,
  }, { allowLocal });
  if (provider.error) throw new Error(provider.error);
  if (provider.id === 'anthropic') {
    try {
      return (await listAnthropicModels(provider.apiKey, provider.baseUrl, { fetchImpl })).sort((a, b) => a.label.localeCompare(b.label));
    } catch (err) {
      console.warn('[providers] could not load Anthropic models:', err);
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw new Error('Anthropic rejected the API key. Check your key and its permissions.');
      if (err instanceof Anthropic.APIError && err.status) throw new Error(`Anthropic could not load models (HTTP ${err.status}).`);
      throw new Error('Could not reach Anthropic to load models.');
    }
  }
  const headers = {};
  if (typeof input?.apiKey === 'string' && input.apiKey.trim()) headers.Authorization = `Bearer ${provider.apiKey}`;
  let response;
  try {
    response = await fetchImpl(`${baseUrlFor(provider).replace(/\/+$/, '')}/models`, {
      headers,
      signal: AbortSignal.timeout(15000),
      // Keep credentials on the validated endpoint, including local servers.
      redirect: 'error',
    });
  } catch (err) {
    console.warn(`[providers] could not reach ${provider.id} to load models:`, err);
    throw new Error(`Could not reach ${providerLabel(provider.id)} to load models.`);
  }
  if (!response.ok) {
    if ([401, 403].includes(response.status)) throw new Error(`${providerLabel(provider.id)} rejected the API key. Check your key and its permissions.`);
    throw new Error(`${providerLabel(provider.id)} could not load models (HTTP ${response.status}).`);
  }
  let data;
  try { data = await response.json(); }
  catch (err) {
    console.warn(`[providers] ${provider.id} returned an invalid model list:`, err);
    throw new Error('The provider returned an invalid model list.');
  }
  if (!Array.isArray(data?.data)) throw new Error('The provider returned an invalid model list.');
  const models = new Map();
  for (const model of data.data) {
    if (typeof model?.id !== 'string' || !model.id.trim()) continue;
    // OpenRouter's catalog includes image and audio generators, which can't
    // write code. It describes outputs in architecture.output_modalities;
    // catalogs without that field (the other providers) are left as they are.
    const outputs = model.architecture?.output_modalities;
    if (Array.isArray(outputs) && !(outputs.length === 1 && outputs[0] === 'text')) continue;
    if (provider.id === 'openrouter' && isUncensoredModel(model.id, model.name)) continue;
    // The reasoning levels a model accepts, where the catalog says
    // (reasoning.js); Settings → AI falls back to its own table otherwise.
    const reasoning = provider.id === 'openrouter' ? parseOpenRouterReasoning(model.reasoning)
      : provider.id === 'deepseek' ? parseDeepSeekEffort(model.effort)
        : undefined;
    models.set(model.id, {
      id: model.id,
      label: typeof model.name === 'string' && model.name.trim() ? model.name : model.id,
      ...(reasoning ? { reasoning } : {}),
    });
  }
  return [...models.values()].sort((a, b) => a.label.localeCompare(b.label));
}

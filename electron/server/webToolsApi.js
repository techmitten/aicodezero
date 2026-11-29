// /api/web/*: web search (and, on DeepSeek, page reading) for the AI build
// agent, through the search of the AI provider in Settings → AI, paid by the
// same key that writes the project. Each provider's own search API is used,
// and only on its own endpoint (a custom base URL gets nothing):
//   deepseek    Search and Fetch APIs (api.deepseek.com/v1/tools)
//   anthropic   Messages API with the web_search server tool
//   openai      Responses API with the web_search tool
//   xai         Responses API with the web_search tool
//   gemini      generateContent with Google Search grounding
//   openrouter  Chat Completions with the web plugin
// The build model only ever sees one client tool, web_search (plus web_fetch
// on DeepSeek), so it works the same with every provider; the providers'
// own server-side tools can't sit next to the build's function tools on the
// Chat Completions endpoint most of them are reached through. Apart from
// DeepSeek, a search is a short call to the same model with the provider's
// search switched on, which answers with the facts it found and their sources.
//
// The request reaches this handler the way /api/chat does: withSavedProvider
// has already attached the saved key as `user_provider`, so the key never
// passes through the page, and it only goes to that provider's own host.
// Used by every host (electron/main.js, server.js, the Vite dev server,
// android.js), so Fetch primitives only, like chatProxy.js (Anthropic through
// its SDK, as in anthropic.js).
//
//   POST /api/web/status             -> { available, provider, fetch, searches }
//   POST /api/web/search  { query }  -> { query, answer?, results: [{ title, url, content, published_date? }] } | { error }
//   POST /api/web/fetch   { url }    -> { url, title, content, truncated? } | { error }   (DeepSeek only)
// An error may carry `stop: true`: no later call in this prompt can work
// (bad key, no balance, a model without search).
import Anthropic from '@anthropic-ai/sdk';
import { isForeignOrigin } from './chatProxy.js';
import { resolveUserProvider, providerLabel } from './providers.js';

const DEEPSEEK_TOOLS = 'https://api.deepseek.com/v1/tools';
const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
// Each provider's own endpoint, as in providers.js. Search is offered only
// when the provider in use points there, so a key never goes elsewhere.
const PRESET_HOSTS = {
  deepseek: 'api.deepseek.com',
  anthropic: 'api.anthropic.com',
  openai: 'api.openai.com',
  xai: 'api.x.ai',
  gemini: 'generativelanguage.googleapis.com',
  openrouter: 'openrouter.ai',
};
const TIMEOUT_MS = 20_000;
// A provider that searches and then writes an answer needs longer.
const ANSWER_TIMEOUT_MS = 60_000;
const MAX_QUERY = 128; // DeepSeek's own limit, kept for every provider
const MAX_URL = 8192; // DeepSeek's own limit
const SEARCH_RESULTS = 5;
const MAX_SOURCES = 8;
const MAX_SUMMARY = 800;
const MAX_ANSWER = 3000;
const ANSWER_MAX_TOKENS = 1500;
const MAX_PAGE_CHARS = 12_000;
// Searches the build model may make per request: DeepSeek's are a fraction
// of a cent; the others are a model call plus the provider's search fee
// (about $0.01 to $0.014 each).
const SEARCHES = { deepseek: 5 };
const DEFAULT_SEARCHES = 3;

const UNAVAILABLE = 'Web search is unavailable right now.';
const BUSY = 'Web search is busy right now. Try again in a moment.';
const NOT_OFFERED = 'Web search isn’t available with this AI provider.';

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
});

const onPresetHost = (provider) => {
  try {
    return Boolean(PRESET_HOSTS[provider.id]) && new URL(provider.baseUrl).hostname === PRESET_HOSTS[provider.id];
  } catch {
    return false;
  }
};

// The provider that pays for this request's searches (the `user_provider`
// from Settings → AI), or null when web search isn't offered.
export const webSearchProvider = (payload) => {
  if (payload?.user_provider == null) return null;
  const provider = resolveUserProvider(payload.user_provider);
  return !provider.error && onPresetHost(provider) ? provider : null;
};

const oneLine = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// Only plain web addresses, never javascript: or data: ones, since the AI may
// put a result's address into a page.
export function webUrl(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_URL) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (!url.hostname || url.username || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
}

// A source as a search result, in the same shape the Tavily search returns.
const source = ({ url, title, content = '', date = '' }) => {
  const clean = webUrl(url);
  if (!clean) return null;
  const published = oneLine(date, 40);
  return {
    title: oneLine(title, 200),
    url: clean,
    content: oneLine(content, MAX_SUMMARY),
    ...(published ? { published_date: published } : {}),
  };
};

const uniqueSources = (list) => {
  const seen = new Set();
  return list.map(source).filter((item) => item && !seen.has(item.url) && seen.add(item.url)).slice(0, MAX_SOURCES);
};

// Page Markdown for the model: kept multi-line, blank-line runs squeezed.
const pageText = (value) => {
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  return text.length > MAX_PAGE_CHARS ? { content: `${text.slice(0, MAX_PAGE_CHARS)}…`, truncated: true } : { content: text };
};

const answerText = (value) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_ANSWER) : '');

const callSignal = (request, ms) => {
  const timeout = AbortSignal.timeout(ms);
  return request.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([request.signal, timeout]) : timeout;
};

// An HTTP error from a provider as { status, error, stop? }.
const providerError = (status, provider, kind = 'search') => {
  const label = providerLabel(provider.id);
  if (status === 429) return { status: 503, error: BUSY };
  if (kind === 'fetch' && (status === 403 || status === 404)) return { status: 422, error: 'That page couldn’t be read. Try a different result.' };
  if (status === 401 || status === 403 || status === 402) {
    return status === 402
      ? { status: 402, stop: true, error: `Your ${label} account has no balance left for web search.` }
      : { status: 401, stop: true, error: `${label} rejected the API key in Settings → AI, or the key can’t use web search.` };
  }
  if (status === 400 || status === 404) {
    if (provider.id === 'deepseek') {
      return { status: 400, error: kind === 'fetch' ? 'That address can’t be read.' : 'The search couldn’t run with that query. Try different words.' };
    }
    // Most often the model in use has no web search.
    return { status: 400, stop: true, error: `Web search didn’t work with ${label}’s ${provider.model || 'model'}. Try another model in Settings → AI.` };
  }
  return { status: 503, error: UNAVAILABLE };
};

// One JSON POST: -> { body } or { status, error, stop? }. Never throws.
async function postJson(url, headers, body, request, fetchImpl, { provider, kind = 'search', ms = TIMEOUT_MS }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: callSignal(request, ms),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return { status: timedOut ? 504 : 502, error: timedOut ? 'The web search took too long.' : UNAVAILABLE };
  }
  if (!response.ok) {
    response.body?.cancel().catch(() => {});
    return providerError(response.status, provider, kind);
  }
  try {
    const parsed = await response.json();
    if (parsed && typeof parsed === 'object') return { body: parsed };
  } catch { /* fall through */ }
  return { status: 502, error: UNAVAILABLE };
}

// What the search model is asked, for every provider that answers in prose.
const searchPrompt = (query) => `Search the web for: ${query}

Report the facts you find that answer this, in plain text of at most about 200 words, and say which source each fact comes from. Only report what the search results say; if they don't answer it, say so. No markdown headings, no follow-up questions.`;

// A search's token counts in the chat-completions shape (prompt_tokens with
// any cached input in it, completion_tokens with any thinking), sent back
// with the results so the Build pane's token counter includes them
// (src/lib/providerWeb.js). null when the provider reported none.
const tokenCount = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
export const searchUsageOf = (usage) => {
  if (!usage || typeof usage !== 'object') return null;
  // Gemini's usageMetadata: the search results it read are toolUsePrompt
  // tokens, its thinking is thoughts tokens.
  if ('promptTokenCount' in usage || 'totalTokenCount' in usage) {
    const prompt = tokenCount(usage.promptTokenCount) + tokenCount(usage.toolUsePromptTokenCount);
    const completion = tokenCount(usage.candidatesTokenCount) + tokenCount(usage.thoughtsTokenCount);
    return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: Math.max(tokenCount(usage.totalTokenCount), prompt + completion), prompt_tokens_details: { cached_tokens: tokenCount(usage.cachedContentTokenCount) } };
  }
  // Chat Completions (OpenRouter): already this shape.
  if ('prompt_tokens' in usage || 'completion_tokens' in usage) return usage;
  // Responses API (OpenAI, xAI) and Claude: input_tokens/output_tokens. Claude
  // counts its cache reads and writes apart from input_tokens.
  if ('input_tokens' in usage || 'output_tokens' in usage) {
    const read = tokenCount(usage.cache_read_input_tokens);
    const write = tokenCount(usage.cache_creation_input_tokens);
    const prompt = tokenCount(usage.input_tokens) + read + write;
    const completion = tokenCount(usage.output_tokens);
    return {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: Math.max(tokenCount(usage.total_tokens), prompt + completion),
      prompt_tokens_details: { cached_tokens: read || tokenCount(usage.input_tokens_details?.cached_tokens), cache_write_tokens: write },
    };
  }
  return null;
};

// ---- Each provider's search: -> { usage?, body } or { status, error, stop? } ----

async function searchDeepSeek(query, { provider }, request, fetchImpl) {
  const result = await postJson(`${DEEPSEEK_TOOLS}/search`, { authorization: `Bearer ${provider.apiKey}` },
    { query, count: SEARCH_RESULTS, need_content: false }, request, fetchImpl, { provider });
  if (result.error) return result;
  const raw = Array.isArray(result.body.results) ? result.body.results : [];
  const results = raw.map((r) => source({ url: r?.url, title: r?.title, content: r?.summary || r?.snippet, date: r?.date })).filter(Boolean).slice(0, SEARCH_RESULTS);
  return { body: { query, results } };
}

// OpenAI and xAI: the Responses API with the web_search tool.
async function searchResponses(query, { provider }, request, fetchImpl) {
  const base = provider.id === 'xai' ? 'https://api.x.ai/v1' : 'https://api.openai.com/v1';
  const result = await postJson(`${base}/responses`, { authorization: `Bearer ${provider.apiKey}` }, {
    model: provider.model,
    input: searchPrompt(query),
    tools: [{ type: 'web_search' }],
    max_output_tokens: ANSWER_MAX_TOKENS,
    store: false,
  }, request, fetchImpl, { provider, ms: ANSWER_TIMEOUT_MS });
  if (result.error) return result;
  const parts = (Array.isArray(result.body.output) ? result.body.output : [])
    .filter((item) => item?.type === 'message')
    .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
    .filter((part) => part?.type === 'output_text');
  const answer = answerText(typeof result.body.output_text === 'string' && result.body.output_text
    ? result.body.output_text
    : parts.map((part) => part.text || '').join('\n'));
  const cited = parts.flatMap((part) => (Array.isArray(part.annotations) ? part.annotations : []))
    .filter((note) => note?.type === 'url_citation')
    .map((note) => ({ url: note.url, title: note.title }));
  return { usage: searchUsageOf(result.body.usage), body: { query, answer, results: uniqueSources(cited) } };
}

async function searchGemini(query, { provider }, request, fetchImpl) {
  const model = String(provider.model).replace(/^models\//, '');
  const result = await postJson(`${GEMINI_API}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': provider.apiKey }, {
    contents: [{ role: 'user', parts: [{ text: searchPrompt(query) }] }],
    tools: [{ google_search: {} }],
    generationConfig: { maxOutputTokens: ANSWER_MAX_TOKENS },
  }, request, fetchImpl, { provider, ms: ANSWER_TIMEOUT_MS });
  if (result.error) return result;
  const candidate = result.body.candidates?.[0] || {};
  const answer = answerText((candidate.content?.parts || []).map((part) => part?.text || '').join(''));
  const meta = candidate.groundingMetadata || {};
  const chunks = (Array.isArray(meta.groundingChunks) ? meta.groundingChunks : []).map((chunk) => ({ url: chunk?.web?.uri, title: chunk?.web?.title }));
  return { usage: searchUsageOf(result.body.usageMetadata), body: { query, answer, results: uniqueSources(chunks) } };
}

async function searchOpenRouter(query, { provider }, request, fetchImpl) {
  const result = await postJson('https://openrouter.ai/api/v1/chat/completions', {
    authorization: `Bearer ${provider.apiKey}`,
    'http-referer': 'https://aicodezero.com',
    'x-title': 'AI Code Zero',
  }, {
    model: provider.model,
    messages: [{ role: 'user', content: searchPrompt(query) }],
    plugins: [{ id: 'web', max_results: SEARCH_RESULTS }],
    max_tokens: ANSWER_MAX_TOKENS,
  }, request, fetchImpl, { provider, ms: ANSWER_TIMEOUT_MS });
  if (result.error) return result;
  const message = result.body.choices?.[0]?.message || {};
  const cited = (Array.isArray(message.annotations) ? message.annotations : [])
    .filter((note) => note?.type === 'url_citation')
    .map((note) => ({ url: note.url_citation?.url, title: note.url_citation?.title, content: note.url_citation?.content }));
  return { usage: searchUsageOf(result.body.usage), body: { query, answer: answerText(message.content), results: uniqueSources(cited) } };
}

async function searchAnthropic(query, { provider }, request, fetchImpl) {
  const client = new Anthropic({
    apiKey: provider.apiKey,
    authToken: null,
    baseURL: provider.baseUrl,
    maxRetries: 0,
    fetch: fetchImpl,
    dangerouslyAllowBrowser: true,
  });
  let message;
  try {
    message = await client.messages.create({
      model: provider.model,
      max_tokens: ANSWER_MAX_TOKENS,
      messages: [{ role: 'user', content: searchPrompt(query) }],
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }],
    }, { signal: callSignal(request, ANSWER_TIMEOUT_MS) });
  } catch (err) {
    if (err instanceof Anthropic.APIError && err.status) return providerError(err.status, provider);
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError' || err instanceof Anthropic.APIConnectionTimeoutError;
    return { status: timedOut ? 504 : 502, error: timedOut ? 'The web search took too long.' : UNAVAILABLE };
  }
  const content = Array.isArray(message.content) ? message.content : [];
  const answer = answerText(content.filter((block) => block.type === 'text').map((block) => block.text).join(''));
  const found = content
    .filter((block) => block.type === 'web_search_tool_result' && Array.isArray(block.content))
    .flatMap((block) => block.content)
    .map((item) => ({ url: item?.url, title: item?.title, date: item?.page_age }));
  return { usage: searchUsageOf(message.usage), body: { query, answer, results: uniqueSources(found) } };
}

const SEARCH = {
  deepseek: searchDeepSeek,
  anthropic: searchAnthropic,
  openai: searchResponses,
  xai: searchResponses,
  gemini: searchGemini,
  openrouter: searchOpenRouter,
};

async function fetchDeepSeekPage(url, { provider }, request, fetchImpl) {
  const result = await postJson(`${DEEPSEEK_TOOLS}/fetch`, { authorization: `Bearer ${provider.apiKey}` }, { url }, request, fetchImpl, { provider, kind: 'fetch' });
  if (result.error) return result;
  const page = pageText(result.body.content);
  // DeepSeek bills a fetch only when it returns page content.
  return { body: { url, title: oneLine(result.body.title, 200), ...page } };
}

// Checked before anything is sent, so a bad request costs nothing.
const validate = (kind, payload) => (kind === 'search'
  ? (oneLine(payload.query, MAX_QUERY) ? '' : 'The search needs some words to look for.')
  : (webUrl(typeof payload.url === 'string' ? payload.url.trim() : '') ? '' : 'web_fetch needs a full http:// or https:// address, without a username or password.'));

const KINDS = { '/api/web/status': 'status', '/api/web/search': 'search', '/api/web/fetch': 'fetch' };

// `request` has been through withSavedProvider, which attached the saved
// provider as `user_provider`.
export async function handleWebToolsApi(request, env, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const kind = KINDS[new URL(request.url).pathname.replace(/\/+$/, '')];
  if (!kind) return json(404, { error: 'Not found.' });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  // Only AI Code Zero's own page may spend the key. A JSON body also forces a
  // CORS preflight, which other sites can't pass.
  if (isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
  if (!(request.headers.get('content-type') || '').includes('application/json')) return json(415, { error: 'Send JSON.' });
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'Invalid JSON body.' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return json(400, { error: 'Invalid JSON body.' });

  const provider = webSearchProvider(payload);
  if (kind === 'status') {
    return json(200, provider
      ? { available: true, provider: provider.id, fetch: provider.id === 'deepseek', searches: SEARCHES[provider.id] ?? DEFAULT_SEARCHES }
      : { available: false, provider: '', fetch: false, searches: 0 });
  }
  if (!provider) return json(409, { error: NOT_OFFERED, stop: true });
  if (kind === 'fetch' && provider.id !== 'deepseek') return json(409, { error: 'Reading pages isn’t available with this AI provider.', stop: true });

  const invalid = validate(kind, payload);
  if (invalid) return json(400, { error: invalid });

  let outcome;
  try {
    outcome = kind === 'search'
      ? await SEARCH[provider.id](oneLine(payload.query, MAX_QUERY), { provider }, request, fetchImpl)
      : await fetchDeepSeekPage(webUrl(payload.url.trim()), { provider }, request, fetchImpl);
  } catch (err) {
    console.error(`[web] ${provider.id} ${kind} failed:`, err?.message || err);
    outcome = { status: 502, error: UNAVAILABLE };
  }
  if (outcome.error) return json(outcome.status, { error: outcome.error, ...(outcome.stop ? { stop: true } : {}) });
  return json(200, outcome.usage ? { ...outcome.body, usage: outcome.usage } : outcome.body);
}

// Anthropic (Claude) adapter for the chat proxy. The renderer and the rest of
// the proxy speak the OpenAI Chat Completions shape; Anthropic's Messages API
// does not, so this module translates the request, calls Claude through the
// official SDK, and translates the reply back -- an OpenAI-style SSE stream or
// chat.completion body. It returns a Fetch Response that looks like an
// OpenAI-compatible upstream (errors as { error: { message } } with the
// provider's status), so chatProxy.js's 401/429 handling and relay apply to it
// unchanged.

import Anthropic from '@anthropic-ai/sdk';
import { defaultBuildMaxTokens } from './providers.js';
import { ADAPTIVE_CLAUDE as ADAPTIVE_MODEL, parseAnthropicCapabilities } from './reasoning.js';

// Claude's thinking blocks carry signatures and must be sent back exactly as
// they arrived (same order, same bytes) on the next tool-calling turn. The
// renderer already echoes `reasoning_details` unchanged (llm.js
// REASONING_ECHO_FIELDS), so the reply's full ordered content travels there
// under this type and is reused verbatim when the turn comes back.
const CONTENT_DETAIL = 'anthropic.content';

// ADAPTIVE_MODEL (reasoning.js): families with adaptive thinking and
// output_config.effort. Older models (Haiku 4.5, ...) get neither.
// Opus/Sonnet 4.7 and later and Haiku 5 and later reject temperature/top_p/
// top_k with a 400. Haiku 4.5 still accepts them.
const NO_SAMPLING_MODEL = /^claude-(?:(?:opus|sonnet|fable|mythos)-(?:[5-9]|4-[7-9])|haiku-[5-9])/;
// Models whose safety classifiers can decline a request mid-flight. The
// server-side fallback re-runs a declined request on a suitable model inside
// the same call, so a refusal doesn't end a build.
const FALLBACK_MODEL = /^claude-(?:opus-5|fable-5-1|sonnet-5-5)(?:$|-)/;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
// Prompt caching: cached input is billed at a tenth of the normal price or
// less, and a write costs 1.25x, so a prefix pays for itself on its second use.
const CACHE = { type: 'ephemeral' };

// output_config.effort values. Which a model accepts is in its Models API
// capabilities; Settings only offers those (reasoning.js).
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const FINISH_REASONS = { end_turn: 'stop', stop_sequence: 'stop', tool_use: 'tool_calls', max_tokens: 'length', refusal: 'content_filter' };
const REFUSAL_TEXT = 'Claude declined this request. Try rewording it, or choose another model in Settings → AI.';

const nonBlank = (text) => typeof text === 'string' && text.trim() !== '';

const imageBlock = (url) => {
  const data = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (data) return { type: 'image', source: { type: 'base64', media_type: data[1], data: data[2] } };
  return { type: 'image', source: { type: 'url', url } };
};

// OpenAI message content (a string or [{type:'text'}, {type:'image_url'}])
// to Anthropic content blocks. Anthropic rejects blank text blocks.
const contentBlocks = (content) => {
  if (typeof content === 'string') return nonBlank(content) ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) => {
    // A cache point the renderer marked (llm.js createPageContent).
    if (part?.type === 'text' && nonBlank(part.text)) return [{ type: 'text', text: part.text, ...(part.cache_control ? { cache_control: CACHE } : {}) }];
    if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') return [imageBlock(part.image_url.url)];
    return [];
  });
};

const parseArguments = (raw) => {
  try {
    const value = JSON.parse(raw || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
};

// After a mid-output fallback, blocks the declined model produced before the
// last `fallback` marker must not be replayed (thinking, tool calls); its text
// and everything after the marker echo normally.
const echoableContent = (content) => {
  const boundary = content.findLastIndex((block) => block?.type === 'fallback');
  if (boundary < 0) return content;
  return content.filter((block, i) => i >= boundary || !['thinking', 'redacted_thinking', 'tool_use'].includes(block?.type));
};

// An assistant turn: Claude's original content when the renderer echoed it and
// it still matches the turn's tool calls, otherwise rebuilt from the OpenAI
// fields (a turn from another provider, or one the renderer changed).
const assistantContent = (message) => {
  const callIds = (message.tool_calls || []).map((call) => call.id);
  const original = (message.reasoning_details || []).find((detail) => detail?.type === CONTENT_DETAIL)?.content;
  if (Array.isArray(original)) {
    const content = echoableContent(original);
    const originalIds = content.filter((block) => block?.type === 'tool_use').map((block) => block.id);
    if (originalIds.length === callIds.length && originalIds.every((id, i) => id === callIds[i])) return content;
  }
  return [
    ...contentBlocks(message.content),
    ...(message.tool_calls || []).map((call) => ({
      type: 'tool_use',
      id: call.id,
      name: call.function?.name,
      input: parseArguments(call.function?.arguments),
    })),
  ];
};

// OpenAI messages to { system, messages }. System messages become the
// top-level system prompt; consecutive tool results share one user turn, as
// Anthropic expects all results for a turn's parallel calls together.
export const toAnthropicMessages = (openaiMessages = []) => {
  const system = [];
  const messages = [];
  const push = (role, content) => {
    if (!content.length) return;
    const last = messages.at(-1);
    if (last?.role === role) last.content.push(...content);
    else messages.push({ role, content: [...content] });
  };
  for (const message of openaiMessages) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'system' || message.role === 'developer') {
      const text = contentBlocks(message.content).filter((block) => block.type === 'text').map((block) => block.text).join('\n\n');
      if (text) system.push(text);
    } else if (message.role === 'assistant') {
      push('assistant', assistantContent(message));
    } else if (message.role === 'tool') {
      const text = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '');
      push('user', [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: text || '(empty)' }]);
    } else {
      push('user', contentBlocks(message.content));
    }
  }
  return { system: system.join('\n\n'), messages };
};

const toAnthropicTools = (tools) => (Array.isArray(tools) ? tools : [])
  .filter((tool) => tool?.type === 'function' && tool.function?.name)
  .map((tool) => ({
    name: tool.function.name,
    description: tool.function.description || '',
    input_schema: tool.function.parameters || { type: 'object', properties: {} },
    // Stream large tool inputs (whole pages, surgical edits) as they are
    // written, so the live code peek moves. The renderer already treats
    // arguments as untrusted JSON and validates them before running a tool.
    eager_input_streaming: true,
  }));

// The provider preset sets forcedToolChoice: false, so 'required' and named
// choices arrive here as 'auto' (current Claude models reject forced tool use,
// and the refinement loop nudges the model when no tool is called).
const toAnthropicToolChoice = (choice) => (choice === 'none' ? { type: 'none' } : { type: 'auto' });

// Asked for one long document in a single reply (a whole game, app or page),
// Claude tends to draft it in full in its thinking and then write it again as
// the reply. Thinking and reply share max_tokens, so the real reply comes out
// cut off, or as a skeleton of the code it already wrote while thinking.
// Anthropic's fix for this (the model migration guide, "Long deliverables")
// is this note at the end of the user message, naming the real limit. It
// shortens thinking on code requests much more than a lower effort does.
export const longDeliverableNote = (maxTokens) => `Everything Claude produces in one reply, including any reasoning or drafting it does before the reply, counts toward a single limit of about ${Number(maxTokens).toLocaleString('en-US')} tokens. If that limit is reached before the reply is finished, the user receives a cut-off response and has to start over. Composing an entire output or deliverable in full as reasoning and then again as a reply would double the length of the turn without improving the result, so Claude doesn't do that.
Instead, when the user has asked for a long or effort-intensive deliverable such as a multi-section document, a large table or dataset, or a complete code file such as a complete HTML document or game, Claude spends extra effort on understanding the request, checking the inputs Claude's answer depends on, settling the structure and other difficult decisions, and otherwise using the reasoning space to reason and the output space to write an output. If Claude plans well then it should not need to draft its output multiple times (and Claude is pretty good at planning, so this should not be an issue).`;

// Adds longDeliverableNote to `params` (after max_tokens is final) when the
// request is a whole-document reply (chatProxy's `deliverable`) to a model
// that thinks. Only tool-free requests: these are one-shot, and their
// continuations echo plain text without thinking blocks, so the note never
// edits a history that carries thinking. It goes in its own text block after
// any image or cache-marked parts, which keep their cache points.
export const addLongDeliverableNote = (params) => {
  if (!ADAPTIVE_MODEL.test(params.model) || params.tools?.length || !params.max_tokens) return false;
  const last = params.messages.at(-1);
  if (last?.role !== 'user') return false;
  last.content.push({ type: 'text', text: longDeliverableNote(params.max_tokens) });
  return true;
};

// Finds the user prompt that kicked off the tool loop: the last user message
// before the first tool_use turn (or the last message on turn 1). Attaching
// the long-deliverable note here puts it right at the end of the user turn
// (where Anthropic's "Long deliverables" guide places it) while staying at the
// exact same index on every subsequent turn so prompt caching and signed
// thinking blocks remain byte-for-byte identical.
const initialToolPromptMessage = (messages) => {
  const firstToolTurn = messages.findIndex(
    (msg) => msg?.role === 'assistant' && Array.isArray(msg.content) && msg.content.some((block) => block?.type === 'tool_use'),
  );
  const limit = firstToolTurn >= 0 ? firstToolTurn : messages.length;
  for (let i = limit - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user' && Array.isArray(messages[i].content)) return messages[i];
  }
  return null;
};

// For multi-turn tool builds (a new game creating files one per turn), Claude
// with adaptive thinking tends to draft entire files inside its thinking block
// before calling create_file. Adding the long-deliverable note at the end of
// the initial user prompt tells Claude to plan briefly and write code only in
// tool calls, without mutating history between turns.
export const addToolDeliverableNote = (params) => {
  if (!ADAPTIVE_MODEL.test(params.model) || !params.tools?.length || !params.max_tokens) return false;
  const target = initialToolPromptMessage(params.messages);
  if (!target) return false;
  target.content.push({
    type: 'text',
    text: `${longDeliverableNote(params.max_tokens)}\nWhen writing files with tool calls (such as create_file), never draft or write file contents inside reasoning; plan briefly and write each file directly in its tool call.`,
  });
  return true;
};

// One tool call per turn (chatProxy's `oneToolCall`): a new game creates its
// files one at a time, each turn seeing the files before it, so no single
// reply has to hold the whole game.
export const limitToOneToolCall = (params) => {
  if (!params.tools?.length || params.tool_choice?.type === 'none') return false;
  params.tool_choice = { ...(params.tool_choice || { type: 'auto' }), disable_parallel_tool_use: true };
  return true;
};

// The OpenAI-style request body (after applyProviderSettings) to Messages API
// params. reasoning_effort is the user's level (reasoning.js), sent as
// Claude's own effort. Absent or 'none' means "reasoning off": the lowest
// effort with no thinking config, where Claude mostly skips thinking (Opus
// 5.5 can't turn thinking off at all, so Settings doesn't offer Off there).
export const toAnthropicParams = (body) => {
  const { system, messages } = toAnthropicMessages(body.messages);
  const model = String(body.model || '');
  const effort = body.reasoning_effort;
  const params = {
    model,
    messages,
  };
  if (body.max_tokens != null) params.max_tokens = body.max_tokens;
  // The system prompt (and the tools before it) is the same for every request
  // of a kind, e.g. every build turn, so it gets its own cache breakpoint.
  if (system) params.system = [{ type: 'text', text: system, cache_control: CACHE }];
  const tools = toAnthropicTools(body.tools);
  if (tools.length) {
    params.tools = tools;
    if (body.tool_choice) params.tool_choice = toAnthropicToolChoice(body.tool_choice);
    // Tool loops resend the whole conversation each turn, so automatic caching
    // (a breakpoint that follows the end of the conversation) lets each turn
    // read everything before it from the cache. One-shot requests skip it:
    // their tail is never sent again, so a write there is pure surcharge.
    params.cache_control = CACHE;
  }
  if (ADAPTIVE_MODEL.test(model)) {
    const level = CLAUDE_EFFORTS.includes(effort) ? effort : effort === 'minimal' ? 'low' : null;
    params.output_config = { effort: level || 'low' };
    // A readable summary keeps the "Thinking" indicator fed while it works.
    if (level) params.thinking = { type: 'adaptive', display: 'summarized' };
  }
  if (typeof body.temperature === 'number' && !NO_SAMPLING_MODEL.test(model) && !params.thinking) {
    params.temperature = body.temperature;
  }
  if (FALLBACK_MODEL.test(model)) {
    params.betas = [FALLBACK_BETA];
    params.fallbacks = 'default';
  }
  return params;
};

// One terminal line per request and per result, so a reply that produced no
// code can be traced (stop reason, which content blocks came back). Settings
// and sizes only: never the key or the conversation.
const describeParams = (params, deliverable) => [
  params.model,
  `effort=${params.output_config?.effort ?? '-'}`,
  `thinking=${params.thinking?.type ?? 'default'}`,
  `temperature=${params.temperature ?? '-'}`,
  `tools=${params.tools?.length ?? 0}`,
  `tool_choice=${params.tool_choice?.type ?? '-'}`,
  `max_tokens=${params.max_tokens}`,
  ...(deliverable ? ['deliverable=1'] : []),
].join(' ');

const describeContent = (content) => content.map((block) => {
  if (block.type === 'text') return `text(${block.text.length})`;
  if (block.type === 'thinking') return `thinking(${block.thinking.length})`;
  if (block.type === 'tool_use') return `tool_use(${block.name})`;
  return block.type;
}).join(', ') || 'none';

const logResult = (message) => {
  const line = `[anthropic] done: ${message.model} stop=${message.stop_reason} content=[${describeContent(message.content)}] in=${message.usage?.input_tokens ?? '?'} cache_read=${message.usage?.cache_read_input_tokens ?? 0} cache_write=${message.usage?.cache_creation_input_tokens ?? 0} out=${message.usage?.output_tokens ?? '?'}`;
  const textOut = message.content.some((block) => (block.type === 'text' && block.text.trim()) || block.type === 'tool_use');
  if (textOut && message.stop_reason !== 'refusal') console.info(line);
  else console.warn(`${line} (no text or tool calls in the reply)`);
};

const errorResponse = (status, message, headers = {}) => new Response(
  JSON.stringify({ error: { message } }),
  { status, headers: { 'content-type': 'application/json', ...headers } },
);

// An SDK error as the upstream response an OpenAI-compatible provider would
// have sent: same status, the provider's message, and its Retry-After.
const sdkErrorResponse = (err) => {
  console.error(`[anthropic] request failed: ${err?.status ? `HTTP ${err.status} ` : ''}${err?.error?.error?.message || err?.message || err}`);
  if (err instanceof Anthropic.APIConnectionError) return errorResponse(502, `Could not reach Anthropic: ${err.message}`);
  if (err instanceof Anthropic.APIError && err.status) {
    const retryAfter = err.headers?.get?.('retry-after');
    const message = err.error?.error?.message || err.message;
    return errorResponse(err.status, message, retryAfter ? { 'retry-after': retryAfter } : {});
  }
  return errorResponse(502, err?.message || 'The Anthropic request failed.');
};

const toolCallsOf = (content) => content
  .filter((block) => block.type === 'tool_use')
  .map((block) => ({ id: block.id, type: 'function', function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) } }));

// Claude's counts in the OpenAI shape. prompt_tokens includes the cached
// input, as on OpenAI; the cache reads and writes are reported apart (the
// field names OpenAI and OpenRouter use) for the token counter.
const usageOf = (usage) => {
  const cacheRead = usage?.cache_read_input_tokens || 0;
  const cacheWrite = usage?.cache_creation_input_tokens || 0;
  const prompt = (usage?.input_tokens || 0) + cacheRead + cacheWrite;
  const completion = usage?.output_tokens || 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: cacheRead, cache_write_tokens: cacheWrite },
  };
};

// A finished Claude message as a non-streaming chat.completion.
const toChatCompletion = (message) => {
  const refused = message.stop_reason === 'refusal';
  const text = message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
  const toolCalls = refused ? [] : toolCallsOf(message.content);
  return {
    id: message.id,
    object: 'chat.completion',
    model: message.model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: refused && !text ? REFUSAL_TEXT : text,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        reasoning_details: [{ index: 0, type: CONTENT_DETAIL, content: message.content }],
      },
      finish_reason: FINISH_REASONS[message.stop_reason] || 'stop',
    }],
    usage: usageOf(message.usage),
  };
};

// Claude's stream events as OpenAI chat.completion.chunk SSE lines. Text and
// tool-call input stream through as they arrive; the turn's full content is
// sent once at the end as reasoning_details so it can be echoed back.
const streamAsChatChunks = (stream, firstEvent) => {
  const encoder = new TextEncoder();
  const toolIndexes = new Map(); // content block index -> tool_calls index
  let model = '';
  let sentText = false;
  const chunk = (delta, extra = {}) => `data: ${JSON.stringify({ object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`;

  const translate = (event) => {
    switch (event.type) {
      case 'message_start':
        model = event.message.model;
        // The input counts are known from the start; a stream stopped before
        // the end still gets them (tokenUsage.js reportInput).
        return event.message.usage ? chunk({}, { input_usage: usageOf(event.message.usage) }) : '';
      case 'content_block_start':
        if (event.content_block.type === 'tool_use') {
          const index = toolIndexes.size;
          toolIndexes.set(event.index, index);
          return chunk({ tool_calls: [{ index, id: event.content_block.id, type: 'function', function: { name: event.content_block.name, arguments: '' } }] });
        }
        return '';
      case 'content_block_delta':
        if (event.delta.type === 'text_delta' && event.delta.text) {
          sentText = true;
          return chunk({ content: event.delta.text });
        }
        if (event.delta.type === 'input_json_delta' && event.delta.partial_json && toolIndexes.has(event.index)) {
          return chunk({ tool_calls: [{ index: toolIndexes.get(event.index), function: { arguments: event.delta.partial_json } }] });
        }
        if (event.delta.type === 'thinking_delta' && event.delta.thinking) {
          return chunk({ reasoning_content: event.delta.thinking });
        }
        return '';
      default:
        return '';
    }
  };

  let pending = firstEvent;
  return new ReadableStream({
    async pull(controller) {
      try {
        // A pull that enqueues nothing is not called again, so read on until
        // an event produces output or the stream ends.
        for (;;) {
          let event = pending;
          pending = null;
          if (!event) {
            const next = await stream.next();
            if (next.done) break;
            event = next.value;
          }
          const out = translate(event);
          if (out) {
            controller.enqueue(encoder.encode(out));
            return;
          }
        }
        const message = await stream.source.finalMessage();
        logResult(message);
        const refused = message.stop_reason === 'refusal';
        let tail = '';
        if (refused && !sentText) tail += chunk({ content: REFUSAL_TEXT });
        tail += chunk({ reasoning_details: [{ index: 0, type: CONTENT_DETAIL, content: message.content }] });
        tail += `data: ${JSON.stringify({ object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: FINISH_REASONS[message.stop_reason] || 'stop' }], usage: usageOf(message.usage) })}\n\n`;
        tail += 'data: [DONE]\n\n';
        controller.enqueue(encoder.encode(tail));
        controller.close();
      } catch (err) {
        console.error(`[anthropic] stream broke: ${err?.message || err}`);
        // A broken stream must look broken, so the renderer retries instead
        // of treating a partial reply as complete.
        controller.error(err);
      }
    },
    cancel() {
      stream.source.abort();
    },
  });
};

// Sends the OpenAI-style `body` to Claude and returns an OpenAI-compatible
// upstream Response. `fetchImpl` is a seam for tests.
// `deliverable`: the reply is one whole document (addLongDeliverableNote).
// `oneToolCall`: at most one tool call per turn (limitToOneToolCall).
export async function callAnthropic(body, provider, { fetchImpl = globalThis.fetch, deliverable = false, oneToolCall = false } = {}) {
  const client = new Anthropic({
    apiKey: provider.apiKey,
    // Only the key from Settings / .env is used; never ambient Anthropic
    // credentials (ANTHROPIC_AUTH_TOKEN, CLI profiles) from the environment.
    authToken: null,
    baseURL: provider.baseUrl,
    // The renderer owns retries (llm.js backoff), as with every provider.
    maxRetries: 0,
    fetch: fetchImpl,
    // The Android app runs this proxy inside its own WebView (src/lib/android.js),
    // where the SDK would otherwise refuse to start. The key there is the
    // user's own, held by the app; Node and Electron ignore the flag.
    dangerouslyAllowBrowser: true,
  });
  let source;
  try {
    const params = toAnthropicParams(body);
    // Messages requires max_tokens. chatProxy.js always sends one; this is
    // only a backstop for other callers.
    params.max_tokens ??= defaultBuildMaxTokens('anthropic', params.model);
    if (oneToolCall) limitToOneToolCall(params);
    const noted = (deliverable && addLongDeliverableNote(params))
      || ((oneToolCall || Boolean(params.thinking)) && addToolDeliverableNote(params));
    console.info(`[anthropic] request: ${describeParams(params, noted)}${body.stream ? ' (streaming)' : ''}`);
    source = client.beta.messages.stream(params);
    if (!body.stream) {
      const message = await source.finalMessage();
      logResult(message);
      return Response.json(toChatCompletion(message));
    }
    // Wait for the first event so an HTTP error (bad key, rate limit) becomes
    // a status code rather than a broken stream.
    const iterator = source[Symbol.asyncIterator]();
    const first = await iterator.next();
    const stream = { next: () => iterator.next(), source };
    return new Response(streamAsChatChunks(stream, first.done ? null : first.value), {
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
    });
  } catch (err) {
    source?.abort();
    return sdkErrorResponse(err);
  }
}

// Model discovery for Settings → AI.
export async function listAnthropicModels(apiKey, baseUrl, { fetchImpl = globalThis.fetch } = {}) {
  const client = new Anthropic({
    apiKey,
    authToken: null,
    baseURL: baseUrl,
    maxRetries: 0,
    timeout: 15000,
    fetch: fetchImpl,
    dangerouslyAllowBrowser: true,
  });
  const models = [];
  for await (const model of client.models.list({ limit: 100 })) {
    // capabilities lists the effort levels and thinking modes each model
    // accepts, so Settings → AI can offer exactly those.
    const reasoning = parseAnthropicCapabilities(model.capabilities);
    models.push({ id: model.id, label: model.display_name || model.id, ...(reasoning ? { reasoning } : {}) });
  }
  return models;
}

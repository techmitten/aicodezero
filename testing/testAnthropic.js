import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addLongDeliverableNote, addToolDeliverableNote, callAnthropic, longDeliverableNote, toAnthropicMessages, toAnthropicParams, limitToOneToolCall } from '../electron/server/anthropic.js';
import { applyProviderSettings, resolveUserProvider } from '../electron/server/providers.js';
import { listProviderModels } from '../electron/server/providerModels.js';

const provider = resolveUserProvider({ id: 'anthropic', apiKey: 'sk-ant-test', model: 'claude-opus-5-5' });

const sse = (events) => new Response(
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
  { headers: { 'content-type': 'text/event-stream' } },
);

const usage = { input_tokens: 10, output_tokens: 5 };
const replyEvents = [
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Plan.' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Editing.' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'edit', input: {} } },
  { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"a":' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '1}' } },
  { type: 'content_block_stop', index: 2 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
  { type: 'message_stop' },
];

test('Anthropic is a user provider whose forced tool choices become auto', () => {
  assert.equal(provider.error, undefined);
  assert.equal(provider.baseUrl, 'https://api.anthropic.com');
  const body = { model: 'claude-opus-5-5', tool_choice: 'required', temperature: 0 };
  applyProviderSettings(body, provider, { effort: 'high' });
  assert.equal(body.reasoning_effort, 'high');
  assert.equal(body.tool_choice, 'auto');
  assert.equal(body.temperature, undefined);
});

test('requests translate to Messages API params', () => {
  const params = toAnthropicParams({
    model: 'claude-opus-5-5',
    reasoning_effort: 'high',
    tool_choice: 'auto',
    tools: [{ type: 'function', function: { name: 'edit', description: 'Edit', parameters: { type: 'object', properties: {} } } }],
    messages: [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
    ],
  });
  // Prompt caching: a breakpoint on the system prompt, plus automatic caching
  // of the conversation for tool loops, which resend it every turn.
  assert.deepEqual(params.system, [{ type: 'text', text: 'Be brief.', cache_control: { type: 'ephemeral' } }]);
  assert.deepEqual(params.cache_control, { type: 'ephemeral' });
  assert.equal(params.max_tokens, undefined);
  assert.equal(toAnthropicParams({ model: 'claude-opus-5-5', max_tokens: 12000 }).max_tokens, 12000);
  assert.deepEqual(params.thinking, { type: 'adaptive', display: 'summarized' });
  assert.deepEqual(params.output_config, { effort: 'high' });
  assert.deepEqual(params.tool_choice, { type: 'auto' });
  assert.equal(params.tools[0].input_schema.type, 'object');
  assert.deepEqual(params.messages[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
  assert.equal(params.fallbacks, 'default');
  // Reasoning off: lowest effort, no thinking config, no sampling on new models.
  const off = toAnthropicParams({ model: 'claude-opus-5-5', temperature: 0, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(off.thinking, undefined);
  assert.deepEqual(off.output_config, { effort: 'low' });
  assert.equal(off.temperature, undefined);
  // One-shot requests (no tools) never resend their tail, so no automatic cache.
  assert.equal(off.cache_control, undefined);
  assert.equal(off.system, undefined);
  // Every level goes to Claude as its own effort, with adaptive thinking on.
  for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
    const params = toAnthropicParams({ model: 'claude-opus-5-5', reasoning_effort: level, messages: [{ role: 'user', content: 'hi' }] });
    assert.deepEqual(params.thinking, { type: 'adaptive', display: 'summarized' });
    assert.deepEqual(params.output_config, { effort: level });
  }
  // Minimal isn't a Claude level: it becomes low.
  assert.deepEqual(toAnthropicParams({ model: 'claude-opus-5-5', reasoning_effort: 'minimal' }).output_config, { effort: 'low' });
  // Older models get neither effort nor fallbacks, but keep temperature.
  const haiku = toAnthropicParams({ model: 'claude-haiku-4-5', temperature: 0, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(haiku.output_config, undefined);
  assert.equal(haiku.fallbacks, undefined);
  assert.equal(haiku.temperature, 0);
});

test('tool turns echo Claude content verbatim and group tool results', () => {
  const original = [
    { type: 'thinking', thinking: 'Plan.', signature: 'sig' },
    { type: 'tool_use', id: 'toolu_1', name: 'edit', input: { a: 1 } },
    { type: 'tool_use', id: 'toolu_2', name: 'edit', input: { a: 2 } },
  ];
  const calls = ['toolu_1', 'toolu_2'].map((id) => ({ id, type: 'function', function: { name: 'edit', arguments: '{}' } }));
  const { messages } = toAnthropicMessages([
    { role: 'user', content: 'go' },
    { role: 'assistant', content: null, reasoning_details: [{ index: 0, type: 'anthropic.content', content: original }], tool_calls: calls },
    { role: 'tool', tool_call_id: 'toolu_1', content: '{"ok":true}' },
    { role: 'tool', tool_call_id: 'toolu_2', content: '{"ok":true}' },
  ]);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages[1].content, original);
  assert.deepEqual(messages[2].content.map((block) => block.tool_use_id), ['toolu_1', 'toolu_2']);
  // When the calls no longer match, the turn is rebuilt without thinking.
  const rebuilt = toAnthropicMessages([
    { role: 'user', content: 'go' },
    { role: 'assistant', content: 'Hi', reasoning_details: [{ type: 'anthropic.content', content: original }], tool_calls: calls.slice(0, 1) },
  ]).messages[1].content;
  assert.deepEqual(rebuilt.map((block) => block.type), ['text', 'tool_use']);
});

test('a streamed reply becomes OpenAI chunks through the SDK', async () => {
  let sent;
  const response = await callAnthropic({ model: 'claude-opus-5-5', stream: true, messages: [{ role: 'user', content: 'hi' }] }, provider, {
    fetchImpl: async (url, init) => {
      sent = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) };
      return sse(replyEvents);
    },
  });
  assert.equal(response.status, 200);
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages?beta=true');
  assert.equal(sent.headers.get('x-api-key'), 'sk-ant-test');
  assert.match(sent.headers.get('anthropic-beta'), /server-side-fallback-2026-07-01/);
  assert.equal(sent.body.stream, true);
  assert.equal(sent.body.max_tokens, 128000);
  const chunks = (await response.text()).split('\n\n').filter(Boolean).map((line) => line.slice(6));
  assert.equal(chunks.at(-1), '[DONE]');
  // The input counts come first, from message_start, so a stream stopped
  // part-way still has them (the token counter, tokenUsage.js reportInput).
  assert.deepEqual(JSON.parse(chunks[0]).input_usage, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } });
  const deltas = chunks.slice(0, -1).map((data) => JSON.parse(data).choices[0]);
  assert.equal(deltas.map((c) => c.delta.content).filter(Boolean).join(''), 'Editing.');
  assert.equal(deltas.map((c) => c.delta.reasoning_content).filter(Boolean).join(''), 'Plan.');
  const toolDeltas = deltas.flatMap((c) => c.delta.tool_calls || []);
  assert.equal(toolDeltas[0].id, 'toolu_1');
  assert.equal(toolDeltas.map((t) => t.function.arguments).join(''), '{"a":1}');
  const echoed = deltas.find((c) => c.delta.reasoning_details).delta.reasoning_details[0];
  assert.deepEqual(echoed.content.map((block) => block.type), ['thinking', 'text', 'tool_use']);
  assert.equal(echoed.content[0].signature, 'sig');
  assert.equal(deltas.at(-1).finish_reason, 'tool_calls');
});

test('non-streamed replies and errors keep the OpenAI-compatible shape', async () => {
  const reply = await callAnthropic({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }] }, provider, { fetchImpl: async () => sse(replyEvents) });
  const message = (await reply.json()).choices[0].message;
  assert.equal(message.content, 'Editing.');
  assert.deepEqual(message.tool_calls, [{ id: 'toolu_1', type: 'function', function: { name: 'edit', arguments: '{"a":1}' } }]);

  const rejected = await callAnthropic({ model: 'claude-opus-5-5', stream: true, messages: [] }, provider, {
    fetchImpl: async () => Response.json({ type: 'error', error: { type: 'rate_limit_error', message: 'Slow down' } }, { status: 429, headers: { 'retry-after': '7' } }),
  });
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers.get('retry-after'), '7');
  assert.equal((await rejected.json()).error.message, 'Slow down');
});

test('Anthropic sends the given limit, or the app default without one', async () => {
  // Models with a 128K output limit get all of it, so thinking can't use up
  // the whole reply before any code is written.
  for (const [model, max_tokens, expected] of [['claude-test', undefined, 64000], ['claude-test', 4000, 4000], ['claude-opus-5-5', undefined, 128000]]) {
    let requests = 0;
    const response = await callAnthropic({ model, max_tokens, messages: [{ role: 'user', content: 'hi' }] }, provider, {
      fetchImpl: async (url, init) => {
        requests++;
        assert.equal(init.method, 'POST');
        assert.equal(JSON.parse(init.body).max_tokens, expected);
        return sse(replyEvents);
      },
    });
    assert.equal(response.status, 200);
    assert.equal(requests, 1);
  }
});

test('Anthropic models load through the SDK', async () => {
  const models = await listProviderModels({ id: 'anthropic', apiKey: 'sk-ant-test' }, {
    fetchImpl: async (url, init) => {
      assert.match(String(url), /^https:\/\/api\.anthropic\.com\/v1\/models/);
      assert.equal(new Headers(init.headers).get('x-api-key'), 'sk-ant-test');
      return Response.json({ data: [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }], has_more: false });
    },
  });
  assert.deepEqual(models.map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5']);
  await assert.rejects(
    listProviderModels({ id: 'anthropic', apiKey: 'bad' }, { fetchImpl: async () => Response.json({ type: 'error', error: { type: 'authentication_error', message: 'x' } }, { status: 401 }) }),
    /rejected the API key/,
  );
});

test('the chat proxy routes Anthropic through the SDK and reports a bad key', async () => {
  const { handleChatProxy } = await import('../electron/server/chatProxy.js');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, { status: 401 });
  try {
    const response = await handleChatProxy(new Request('http://localhost/api/chat', {
      method: 'POST',
      body: JSON.stringify({ user_provider: { id: 'anthropic', apiKey: 'bad', model: 'claude-opus-5-5' }, messages: [{ role: 'user', content: 'hi' }], stream: true }),
    }), {});
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Anthropic rejected the API key/);
  } finally { globalThis.fetch = originalFetch; }
});

test('a cache point marked on a text part reaches Claude; other providers get the plain string', () => {
  const content = [
    { type: 'text', text: 'Shared landing page. ', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: 'Write about.html now.' },
  ];
  const messages = () => [{ role: 'system', content: 'sys' }, { role: 'user', content }];

  const claude = { model: 'claude-opus-5-5', messages: messages(), max_tokens: 10 };
  applyProviderSettings(claude, provider, { effort: 'none' });
  const params = toAnthropicParams(claude);
  assert.deepEqual(params.messages[0].content, [
    { type: 'text', text: 'Shared landing page. ', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: 'Write about.html now.' },
  ]);

  for (const id of ['deepseek', 'openai', 'gemini', 'xai', 'openrouter']) {
    const body = { model: 'm', messages: messages() };
    applyProviderSettings(body, { id, model: 'm' }, { effort: 'none' });
    assert.equal(body.messages[1].content, 'Shared landing page. Write about.html now.', id);
  }
});

test('OpenRouter Claude keeps cache points and is pinned to one backend; OpenAI gets a cache key', () => {
  const content = [
    { type: 'text', text: 'Shared. ', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: 'Write about.html now.' },
  ];
  const messages = () => [{ role: 'system', content: 'sys' }, { role: 'user', content }];
  const tools = [{ type: 'function', function: { name: 'view_code', parameters: { type: 'object', properties: {} } } }];

  const claude = { model: 'anthropic/claude-sonnet-5-5', messages: messages() };
  applyProviderSettings(claude, { id: 'openrouter', model: 'x' }, { effort: 'none', cacheKey: 'abc123' });
  assert.deepEqual(claude.messages[0].content, [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }]);
  assert.deepEqual(claude.messages[1].content, content);
  assert.equal(claude.session_id, 'abc123');
  assert.equal(claude.cache_control, undefined, 'one-shot requests get no end-of-conversation cache point');

  const loop = { model: 'anthropic/claude-sonnet-5-5', messages: messages(), tools };
  applyProviderSettings(loop, { id: 'openrouter', model: 'x' }, { effort: 'none' });
  assert.deepEqual(loop.cache_control, { type: 'ephemeral' });
  assert.equal(loop.session_id, undefined);

  const other = { model: 'deepseek/deepseek-v4', messages: messages() };
  applyProviderSettings(other, { id: 'openrouter', model: 'x' }, { effort: 'none', cacheKey: 'abc123' });
  assert.equal(other.messages[0].content, 'sys');
  assert.equal(other.messages[1].content, 'Shared. Write about.html now.');
  assert.equal(other.session_id, 'abc123');

  const openai = { model: 'gpt-5.5', messages: messages() };
  applyProviderSettings(openai, resolveUserProvider({ id: 'openai', apiKey: 'sk-test', model: 'gpt-5.5' }), { effort: 'none', cacheKey: 'abc123' });
  assert.equal(openai.prompt_cache_key, 'abc123');
  assert.equal(openai.messages[1].content, 'Shared. Write about.html now.');

  for (const id of ['deepseek', 'gemini', 'xai']) {
    const body = { model: 'm', messages: messages() };
    applyProviderSettings(body, { id, model: 'm' }, { effort: 'none', cacheKey: 'abc123' });
    assert.equal(body.prompt_cache_key, undefined, id);
    assert.equal(body.session_id, undefined, id);
  }
});

test('whole-document requests tell Claude to plan in thinking and write the document in the reply', async () => {
  const cached = { type: 'text', text: 'Shared page rules', cache_control: { type: 'ephemeral' } };
  const build = (extra = {}) => ({
    ...toAnthropicParams({
      model: 'claude-sonnet-5-5',
      reasoning_effort: 'medium',
      messages: [
        { role: 'system', content: 'Build games.' },
        { role: 'user', content: [cached, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }, { type: 'text', text: 'Make a breakout game' }] },
      ],
      ...extra,
    }),
    max_tokens: 128000,
  });
  const params = build();
  assert.equal(addLongDeliverableNote(params), true);
  const content = params.messages.at(-1).content;
  // The note comes last; the cache-marked part and the image keep their place.
  assert.deepEqual(content.map((block) => block.type), ['text', 'image', 'text', 'text']);
  assert.deepEqual(content[0], cached);
  assert.equal(content.at(-1).text, longDeliverableNote(128000));
  assert.match(content.at(-1).text, /about 128,000 tokens/);
  // Not for tool loops or models without adaptive thinking.
  const withTools = build({ tools: [{ type: 'function', function: { name: 'edit', parameters: { type: 'object', properties: {} } } }] });
  assert.equal(addLongDeliverableNote(withTools), false);
  assert.equal(withTools.messages.at(-1).content.length, 3);
  const old = { ...toAnthropicParams({ model: 'claude-haiku-4-5', messages: [{ role: 'user', content: 'Build it' }] }), max_tokens: 64000 };
  assert.equal(addLongDeliverableNote(old), false);

  // callAnthropic adds it only when asked, naming the limit actually sent.
  for (const deliverable of [false, true]) {
    let sent;
    await callAnthropic({ model: 'claude-sonnet-5-5', reasoning_effort: 'medium', messages: [{ role: 'user', content: 'Build it' }] }, provider, {
      deliverable,
      fetchImpl: async (_url, init) => {
        sent = JSON.parse(init.body);
        return sse(replyEvents);
      },
    });
    const texts = sent.messages.at(-1).content.map((block) => block.text);
    assert.deepEqual(texts, deliverable ? ['Build it', longDeliverableNote(sent.max_tokens)] : ['Build it']);
  }
});

test('a new game build allows one tool call per turn', () => {
  const tools = [{ type: 'function', function: { name: 'create_file', parameters: { type: 'object', properties: {} } } }];
  const params = toAnthropicParams({ model: 'claude-sonnet-5-5', reasoning_effort: 'medium', tools, tool_choice: 'auto', messages: [{ role: 'user', content: 'Build it' }] });
  assert.equal(limitToOneToolCall(params), true);
  assert.deepEqual(params.tool_choice, { type: 'auto', disable_parallel_tool_use: true });
  // Thinking stays as the user set it.
  assert.deepEqual(params.thinking, { type: 'adaptive', display: 'summarized' });
  // Nothing to limit without tools, or when tools are switched off.
  const noTools = toAnthropicParams({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(limitToOneToolCall(noTools), false);
  assert.equal(noTools.tool_choice, undefined);
  const none = toAnthropicParams({ model: 'claude-sonnet-5-5', tools, tool_choice: 'none', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(limitToOneToolCall(none), false);
});

test('a new game build adds the long-deliverable note to the initial user prompt consistently across turns', async () => {
  const tools = [{ type: 'function', function: { name: 'create_file', parameters: { type: 'object', properties: {} } } }];
  const turn1 = {
    ...toAnthropicParams({
      model: 'claude-sonnet-5-5',
      reasoning_effort: 'medium',
      tools,
      tool_choice: 'auto',
      messages: [
        { role: 'system', content: 'Build games.' },
        { role: 'user', content: 'Make a breakout game' },
      ],
    }),
    max_tokens: 128000,
  };
  assert.equal(addToolDeliverableNote(turn1), true);
  assert.equal(turn1.messages[0].content.length, 2);
  assert.ok(turn1.messages[0].content[1].text.includes(longDeliverableNote(128000)));
  assert.match(turn1.messages[0].content[1].text, /never draft or write file contents inside reasoning/i);

  // On later turns (even after a repair user message), the note still lands on
  // the exact same initial user message so prompt caching and thinking stay intact.
  const turn2 = {
    ...toAnthropicParams({
      model: 'claude-sonnet-5-5',
      reasoning_effort: 'medium',
      tools,
      tool_choice: 'auto',
      messages: [
        { role: 'system', content: 'Build games.' },
        { role: 'user', content: 'Make a breakout game' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'create_file', arguments: '{"name":"index.html","content":"<html/>"}' } }] },
        { role: 'tool', tool_call_id: 'toolu_1', content: '{"success":true}' },
        { role: 'user', content: 'Fix syntax error' },
      ],
    }),
    max_tokens: 128000,
  };
  assert.equal(addToolDeliverableNote(turn2), true);
  assert.deepEqual(turn2.messages[0].content, turn1.messages[0].content);
  assert.equal(turn2.messages.at(-1).content.length, 2); // tool_result + repair text, no note

  // Skipped without tools or on non-adaptive models.
  const noTools = { ...toAnthropicParams({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'hi' }] }), max_tokens: 128000 };
  assert.equal(addToolDeliverableNote(noTools), false);
  const old = { ...toAnthropicParams({ model: 'claude-haiku-4-5', tools, messages: [{ role: 'user', content: 'hi' }] }), max_tokens: 64000 };
  assert.equal(addToolDeliverableNote(old), false);

  // callAnthropic attaches it to the initial user prompt when oneToolCall is true.
  let sent;
  await callAnthropic({
    model: 'claude-sonnet-5-5',
    reasoning_effort: 'medium',
    tools,
    tool_choice: 'auto',
    messages: [
      { role: 'system', content: 'Build games.' },
      { role: 'user', content: 'Make a breakout game' },
    ],
  }, provider, {
    oneToolCall: true,
    fetchImpl: async (_url, init) => {
      sent = JSON.parse(init.body);
      return sse(replyEvents);
    },
  });
  assert.ok(sent.messages[0].content.at(-1).text.includes(longDeliverableNote(sent.max_tokens)));
});

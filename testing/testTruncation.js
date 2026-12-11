// Run: node testing/testTruncation.js
// Providers stop at their output limit with finish_reason 'length'. A page cut
// off there must be continued, not handed to search/replace repairs.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

// The step limit (Settings → AI) is read from localStorage.
const stored = new Map();
globalThis.localStorage = {
  getItem: (key) => (stored.has(key) ? stored.get(key) : null),
  setItem: (key, value) => stored.set(key, String(value)),
  removeItem: (key) => stored.delete(key),
  get length() { return stored.size; },
};
const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom' });
const savedFetch = globalThis.fetch;
try {
  const { requestFullText, generateAppCode, executeRefinementTool, CONTINUE_INSTRUCTION, MAX_CONTINUATIONS, REDUCED_EFFORT } = await server.ssrLoadModule('/src/lib/llm.js');
  const { sanitizeHtmlResponse, extractLeadingReply } = await server.ssrLoadModule('/src/lib/edits.js');
  const { checkSyntax } = await server.ssrLoadModule('/src/lib/syntaxCheck.js');

  let responses = [];
  let requests = [];
  const sse = (parts, finishReason) => new Response([
    ...parts.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`),
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join(''), { headers: { 'content-type': 'text/event-stream' } });
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    const next = responses.shift();
    assert.ok(next, 'unexpected API request');
    if (body.stream) return sse(next.parts, next.finish);
    return Response.json({ choices: [{ message: next.message, finish_reason: next.finish }] });
  };

  // Streaming: the cut-off page is continued, a reopened fence is dropped, and
  // the live view receives one seamless document.
  const head = '```html\n<!DOCTYPE html><html><body><script>const total = ';
  const tail = '1 + 2;</script></body></html>\n```';
  responses = [
    { parts: ['Here you go.\n', head], finish: 'length' },
    { parts: ['```html\n', tail], finish: 'stop' },
  ];
  requests = [];
  let streamed = '';
  const statuses = [];
  const reply = await requestFullText({
    messages: [{ role: 'user', content: 'Build it' }],
    onChunk: (chunk, kind) => { if (kind === 'content') streamed += chunk; if (kind === 'status') statuses.push(chunk); },
    retry: false,
  });
  assert.equal(reply.content, `Here you go.\n${head}${tail}`);
  assert.equal(streamed, reply.content, 'the live view sees exactly the joined text');
  assert.equal(reply.truncated, undefined);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].messages.slice(-2), [
    { role: 'assistant', content: `Here you go.\n${head}` },
    { role: 'user', content: CONTINUE_INSTRUCTION },
  ]);
  assert.ok(statuses.some((s) => /length limit/.test(s)));
  // Whole-document requests, continuations included, are marked for Claude.
  assert.deepEqual(requests.map((body) => body.deliverable), [true, true]);
  const html = sanitizeHtmlResponse(reply.content);
  assert.equal(checkSyntax(html).errors.length, 0, 'the joined page parses');

  // Continuations are bounded and the result is marked as still cut off.
  responses = Array.from({ length: MAX_CONTINUATIONS + 1 }, () => ({ parts: ['x'], finish: 'length' }));
  requests = [];
  const capped = await requestFullText({ messages: [{ role: 'user', content: 'Build it' }], onChunk: () => {}, retry: false });
  assert.equal(requests.length, MAX_CONTINUATIONS + 1);
  assert.equal(capped.content, 'x'.repeat(MAX_CONTINUATIONS + 1));
  assert.equal(capped.truncated, true);

  // A reply that spent the whole limit on reasoning (no text, no tool calls)
  // is asked again with less reasoning, not repeated as it was.
  responses = [
    { parts: [], finish: 'length' },
    { parts: ['<!DOCTYPE html><html><body>ok</body></html>'], finish: 'stop' },
  ];
  requests = [];
  statuses.length = 0;
  const rethought = await requestFullText({
    messages: [{ role: 'user', content: 'Build it' }],
    onChunk: (chunk, kind) => { if (kind === 'status') statuses.push(chunk); },
    reasoningEffort: 'high',
    retry: false,
  });
  assert.equal(rethought.content, '<!DOCTYPE html><html><body>ok</body></html>');
  assert.deepEqual(requests.map((body) => body.reasoning_effort), ['high', REDUCED_EFFORT]);
  assert.deepEqual(requests.map((body) => body.deliverable), [true, true]);
  assert.ok(statuses.some((s) => /less reasoning/.test(s)));
  // Already at the reduced effort: nothing to lower, so no extra request.
  responses = [{ parts: [], finish: 'length' }];
  requests = [];
  const atLow = await requestFullText({ messages: [{ role: 'user', content: 'Build it' }], onChunk: () => {}, reasoningEffort: REDUCED_EFFORT, retry: false });
  assert.equal(requests.length, 1);
  assert.equal(atLow.content, '');

  // Full generation (non-streamed): the build comes back whole, with no
  // syntax errors and no repair round.
  const generate = () => generateAppCode('Build it', null, [], null, 'both', null, false, false, null, false, { build: 'none' }, 'app', null, '', false);
  responses = [
    { message: { content: head }, finish: 'length' },
    { message: { content: tail }, finish: 'stop' },
    { message: { content: 'Built your app.' }, finish: 'stop' },
  ];
  requests = [];
  let result = await generate();
  assert.equal(result.syntaxErrors, undefined);
  assert.equal(result.syntaxAutoFixAttempted, false);
  assert.equal(result.outputTruncated, undefined);
  assert.ok(!requests.some((req) => req.tools), 'no surgical repair was needed');
  // The closing summary is not a whole document.
  assert.equal(requests.at(-1).deliverable, undefined);
  assert.equal(checkSyntax(result.code).errors.length, 0);

  // Still cut off after every continuation: the reply says why. (No script,
  // so the syntax gate has nothing to repair.)
  responses = [
    ...Array.from({ length: MAX_CONTINUATIONS + 1 }, (_, i) => ({ message: { content: i ? '<p>more' : '<!DOCTYPE html><html><body><p>Hi' }, finish: 'length' })),
    { message: { content: 'Built your app.' }, finish: 'stop' },
  ];
  result = await generate();
  assert.equal(responses.length, 0);
  assert.equal(result.outputTruncated, true);
  assert.match(result.reply, /reached its output limit/);

  // A new game is written through the edit loop, one file per turn with
  // create_file, never as one reply holding every file.
  const { NEW_GAME_MISSING_INDEX_INSTRUCTION } = await server.ssrLoadModule('/src/lib/prompts.js');
  const gameIndex = '<!DOCTYPE html><html><head><title>Shooter</title></head><body><canvas></canvas><script src="main.js"></script></body></html>';
  const gameMain = 'window.Game = window.Game || {};\n';
  const createFile = (name, content) => ({ message: { content: '', tool_calls: [{ id: `call_${name}`, type: 'function', function: { name: 'create_file', arguments: JSON.stringify({ name, content }) } }] }, finish: 'tool_calls' });
  const buildGame = (files = null) => generateAppCode('Build a space shooter', null, [], null, 'both', null, false, false, null, false, { build: 'medium' }, 'game', files, '', false);
  responses = [
    createFile('index.html', gameIndex),
    createFile('main.js', gameMain),
    { message: { content: '' }, finish: 'stop' },
    { message: { content: 'Built your game.' }, finish: 'stop' },
  ];
  requests = [];
  result = await buildGame();
  assert.equal(responses.length, 0);
  assert.equal(result.editMode, 'full-generation');
  assert.deepEqual(Object.keys(result.files).sort(), ['index.html', 'main.js']);
  assert.match(result.code, /<canvas>/);
  const firstTurn = requests[0];
  assert.equal(firstTurn.one_tool_call, true);
  assert.equal(firstTurn.deliverable, undefined);
  assert.equal(firstTurn.reasoning_effort, 'medium');
  assert.ok(firstTurn.tools.some((tool) => tool.function.name === 'create_file'));
  assert.ok(!firstTurn.tools.some((tool) => tool.function.name === 'ask_clarifying_questions'), 'questions were asked before the build');
  // After a clarifying question the project can hold an empty index.html:
  // the game still creates it.
  responses = [
    createFile('index.html', gameIndex),
    createFile('main.js', gameMain),
    { message: { content: '' }, finish: 'stop' },
    { message: { content: 'Built your game.' }, finish: 'stop' },
  ];
  requests = [];
  result = await buildGame({ 'index.html': '' });
  assert.equal(responses.length, 0);
  assert.match(result.code, /<canvas>/);
  // No step limit by default: a build that takes many steps still finishes
  // (the old fixed limit was 14).
  const { saveBuildStepLimit } = await server.ssrLoadModule('/src/lib/config.js');
  const { stepLimitMessage } = await server.ssrLoadModule('/src/lib/llm.js');
  const listFiles = { message: { content: '', tool_calls: [{ id: 'call_list', type: 'function', function: { name: 'list_files', arguments: '{}' } }] }, finish: 'tool_calls' };
  responses = [
    ...Array.from({ length: 20 }, () => listFiles),
    createFile('index.html', gameIndex),
    createFile('main.js', gameMain),
    { message: { content: '' }, finish: 'stop' },
    { message: { content: 'Built your game.' }, finish: 'stop' },
  ];
  result = await buildGame();
  assert.equal(responses.length, 0);
  assert.match(result.code, /<canvas>/);
  // A limit set in Settings stops the build there, and says why.
  saveBuildStepLimit(1);
  responses = [createFile('main.js', gameMain)];
  await assert.rejects(buildGame(), (err) => err.message.includes(stepLimitMessage(1)) && /Missing required pages \(index\.html\)/.test(err.message));
  responses = [createFile('index.html', gameIndex)];
  await assert.rejects(buildGame(), /Missing scripts or stylesheets \(index\.html → main\.js\).*No build was saved/);
  saveBuildStepLimit(null);

  // A game that stops without its index.html is asked to create it.
  responses = [
    createFile('main.js', gameMain),
    { message: { content: '' }, finish: 'stop' },
    createFile('index.html', gameIndex),
    { message: { content: '' }, finish: 'stop' },
    { message: { content: 'Built your game.' }, finish: 'stop' },
  ];
  requests = [];
  result = await buildGame();
  assert.equal(responses.length, 0);
  assert.equal(requests[2].messages.at(-1).content, NEW_GAME_MISSING_INDEX_INSTRUCTION);
  assert.deepEqual(Object.keys(result.files).sort(), ['index.html', 'main.js']);

  // A new game turn that burns its entire output limit on reasoning retries at
  // reduced effort instead of nudging at the same high effort.
  responses = [
    { message: { content: '' }, finish: 'length' },
    createFile('index.html', gameIndex),
    createFile('main.js', gameMain),
    { message: { content: '' }, finish: 'stop' },
    { message: { content: 'Built your game.' }, finish: 'stop' },
  ];
  requests = [];
  result = await buildGame();
  assert.equal(responses.length, 0);
  assert.equal(requests[0].reasoning_effort, 'medium');
  assert.equal(requests[1].reasoning_effort, 'low');
  assert.deepEqual(Object.keys(result.files).sort(), ['index.html', 'main.js']);

  // Every generated page must pass validation, including those written after
  // the home page. Failed generation gets a repair chance before promotion.
  const replyText = (content = '') => ({ message: { content }, finish: 'stop' });
  const callTool = (name, args) => ({ message: { content: '', tool_calls: [{ id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish: 'tool_calls' });
  const editCode = (file, search, replace) => callTool('apply_surgical_edits', { file, edits: [{ search, replace }] });
  const home = '<!DOCTYPE html><html><body><a href="contact.html">Contact</a></body></html>';
  const contact = '<!DOCTYPE html><html><body><script>const value = 1;</script></body></html>';
  const buildWebsite = (current = null) => generateAppCode('Build a contact page', current?.['index.html'], [], null, 'both', null, false, false, null, false, { build: 'none' }, 'website', current, '', false, false);

  const buildSingleFile = (studio) => generateAppCode('Build it', null, [], null, 'both', null, false, false, null, false, { build: 'none' }, studio, null, '', false, false, '', false, null, '', true);
  const section = '<a href="#contact">Contact</a><section id="contact">Email us</section>';
  responses = [
    replyText(home),
    callTool('create_page', { name: 'contact.html', html: contact }),
    editCode('index.html', '<a href="contact.html">Contact</a>', section),
    replyText('Built your site.'),
  ];
  requests = [];
  result = await buildSingleFile('website');
  assert.deepEqual(result.files, { 'index.html': home.replace('<a href="contact.html">Contact</a>', section) });
  assert.match(requests[1].messages.at(-1).content, /#section anchors/);
  assert.ok(!requests[1].tools.some((tool) => tool.function.name === 'create_page'));
  assert.match(requests[2].messages.find((message) => message.role === 'tool').content, /uses one HTML file/);
  assert.equal(responses.length, 0);

  const inlineGame = gameIndex.replace('<script src="main.js"></script>', `<script>${gameMain}</script>`);
  responses = [replyText(inlineGame), replyText('Built your game.')];
  requests = [];
  result = await buildSingleFile('game');
  assert.deepEqual(result.files, { 'index.html': inlineGame });
  assert.match(requests[0].messages[0].content, /For a new game, output the complete HTML/);
  assert.ok(!requests[0].tools);
  assert.equal(responses.length, 0);

  responses = [replyText(home), replyText(''), replyText(''), callTool('create_page', { name: 'contact.html', html: contact }), replyText('Built your site.')];
  requests = [];
  result = await buildWebsite();
  assert.equal(result.files['contact.html'], contact);
  assert.match(requests[3].messages.at(-1).content, /finish the required pages: contact\.html/);
  assert.equal(responses.length, 0);

  responses = [replyText(home), replyText(contact.replace('= 1', '= ')), editCode('contact.html', 'const value = ;', 'const value = 1;'), replyText('Built your site.')];
  requests = [];
  result = await buildWebsite();
  assert.equal(result.files['contact.html'], contact);
  assert.match(requests[2].messages.at(-1).content, /\[contact\.html\]/);
  assert.equal(responses.length, 0);

  responses = [replyText(home), replyText(''), replyText(''), editCode('index.html', 'href="contact.html"', 'href="#"'), replyText()];
  await assert.rejects(buildWebsite(), /Missing required pages \(contact\.html\).*No build was saved/);
  assert.equal(responses.length, 0);

  const previousSite = { 'index.html': home, 'contact.html': contact };
  responses = [callTool('delete_page', { name: 'contact.html' }), replyText(), replyText(), replyText()];
  await assert.rejects(buildWebsite(previousSite), /Broken internal links \(index\.html → contact\.html\).*previous version is still active/);
  assert.deepEqual(previousSite, { 'index.html': home, 'contact.html': contact });
  assert.equal(responses.length, 0);

  const previousApp = '<!DOCTYPE html><html><body><script>const value = 1;</script></body></html>';
  responses = [editCode('index.html', 'const value = 1;', 'const value = ;'), replyText(), replyText()];
  await assert.rejects(generateAppCode('Change the value', previousApp, [], null, 'both', null, false, false), /Syntax errors.*previous version is still active/);
  assert.equal(responses.length, 0);

  // Non-string inputs to HTML/reply extractors never throw (e.g. `.indexOf is not a function`).
  for (const bad of [null, undefined, {}, { content: '' }, 42]) {
    assert.equal(sanitizeHtmlResponse(bad), null);
    assert.equal(extractLeadingReply(bad), '');
  }

  // Empty model content (e.g. reasoning-only or early stream close) triggers
  // the empty-generation retry loop instead of crashing on message.indexOf.
  responses = [
    { message: { content: '' }, finish: 'length' },
    { message: { content: '<!DOCTYPE html><html><body><p>Recovered</p></body></html>' }, finish: 'stop' },
    { message: { content: 'Built your app.' }, finish: 'stop' },
  ];
  requests = [];
  result = await generate();
  assert.equal(responses.length, 0);
  assert.match(result.code, /Recovered/);

  // Ask mode with empty content returns '' rather than '[object Object]'.
  responses = [{ message: { content: '' }, finish: 'stop' }];
  result = await generateAppCode('What does this do?', '<html></html>', [], null, 'both', null, true, false, null, false, { build: 'none' }, 'app', null, '', false);
  assert.equal(result.reply, '');

  // A tool call cut off mid-arguments tells the model how to recover.
  const cutOff = executeRefinementTool('<html></html>', { id: 'c1', type: 'function', function: { name: 'apply_surgical_edits', arguments: '{"edits":[{"search":"<ht' } });
  assert.equal(cutOff.applied, false);
  assert.match(cutOff.result.error, /cut off by the output limit/);
  assert.match(cutOff.result.error, /smaller tool calls/);

  console.log('Truncation: continuation, fence handling, bounds, full-generation, reply note and cut-off tool calls passed.');
} finally {
  globalThis.fetch = savedFetch;
  await server.close();
}

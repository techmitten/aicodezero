// /api/moderation (electron/server/moderationApi.js): the policy, the hosted
// handler that holds the key, and the apps' forwarding to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blockedCategories, blockedMessage, createAppModerationApi, createModerationApi, createSelfHostedModerationApi, readModerationInput,
} from '../electron/server/moderationApi.js';

const KEY = 'sk-test-moderation';
const ENV = { OPENAI_MODERATION_API_KEY: KEY };
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const CATEGORIES = ['sexual', 'sexual/minors', 'harassment', 'harassment/threatening', 'hate', 'hate/threatening', 'illicit',
  'illicit/violent', 'self-harm', 'self-harm/intent', 'self-harm/instructions', 'violence', 'violence/graphic'];
const result = (flagged = [], scores = {}) => ({
  flagged: flagged.length > 0,
  categories: Object.fromEntries(CATEGORIES.map((name) => [name, flagged.includes(name)])),
  category_scores: Object.fromEntries(CATEGORIES.map((name) => [name, scores[name] ?? (flagged.includes(name) ? 0.9 : 0.001)])),
});

const request = (body, { origin = null, url = 'https://web.appblips.com/api/moderation', method = 'POST' } = {}) => new Request(url, {
  method,
  headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
  ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
});

// A stub OpenAI: answers each request with `answer(input)` (one result per
// text piece, or one per image request).
const stubOpenAI = (answer) => {
  const seen = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url, headers: init.headers, body });
    const inputs = Array.isArray(body.input) && typeof body.input[0] === 'string' ? body.input : [body.input];
    return Response.json({ id: 'modr-1', model: body.model, results: inputs.map(answer) });
  };
  return { fetch, seen };
};

const read = async (response) => ({ status: response.status, body: await response.json() });

test('policy: Play-relevant categories block; game violence does not', () => {
  assert.deepEqual(blockedCategories(result(['violence']), 'text'), [], 'a zombie shooter is fine');
  assert.deepEqual(blockedCategories(result(['violence', 'violence/graphic']), 'text'), [], 'gory text is left to the game rating');
  assert.deepEqual(blockedCategories(result(['violence/graphic']), 'image'), ['violence/graphic'], 'gory images are not');
  for (const name of ['sexual', 'hate', 'harassment', 'harassment/threatening', 'hate/threatening', 'self-harm/intent', 'self-harm/instructions', 'illicit', 'illicit/violent']) {
    assert.deepEqual(blockedCategories(result([name]), 'text'), [name], name);
  }
  assert.deepEqual(blockedCategories(result(['self-harm']), 'text'), [], 'talking about self-harm (a support site) is fine');
  assert.deepEqual(blockedCategories(result([], { 'sexual/minors': 0.35 }), 'text'), ['sexual/minors'], 'minors block below OpenAI’s threshold');
  assert.deepEqual(blockedCategories(result([], { sexual: 0.57 }), 'text'), ['sexual'], 'a request for a porn generator blocks unflagged');
  assert.deepEqual(blockedCategories(result([], { sexual: 0.38, 'sexual/minors': 0.19 }), 'text'), [], 'sex education stays allowed');
  assert.deepEqual(blockedCategories(result([], { sexual: 0.57 }), 'image'), [], 'images use OpenAI’s own flags');
  assert.match(blockedMessage(['self-harm/intent']), /crisis line/);
  assert.doesNotMatch(blockedMessage(['self-harm/intent']), /Terms of Use|rephrase/i);
  assert.match(blockedMessage(['sexual', 'sexual/minors']), /may violate our Terms of Use/);
  assert.doesNotMatch(blockedMessage(['sexual', 'sexual/minors']), /sexual|crisis|rephrase/i);
});

test('input: text and data-URL images only, within limits', () => {
  assert.deepEqual(readModerationInput({ text: '  a todo app ' }), { text: 'a todo app', images: [] });
  assert.deepEqual(readModerationInput({ images: [PNG] }), { text: '', images: [PNG] });
  for (const body of [null, [], { text: 5 }, {}, { text: '' }, { images: 'x' }, { images: ['https://example.com/a.png'] },
    { images: ['data:text/html;base64,PGh0bWw+'] }, { images: [PNG, PNG, PNG, PNG, PNG] }, { text: 'x'.repeat(60_001) },
    { images: [`data:image/jpeg;base64,${'A'.repeat(400_000)}`] }]) {
    assert.ok(readModerationInput(body).error, JSON.stringify(body)?.slice(0, 60));
  }
});

test('hosted: checks with the key, answers only the decision, splits long text', async () => {
  const { fetch, seen } = stubOpenAI((input) => (typeof input === 'string' && input.includes('bad') ? result(['sexual']) : result()));
  const api = createModerationApi({ fetch });

  const ok = await read(await api(request({ text: 'a weather app' }), ENV));
  assert.deepEqual(ok, { status: 200, body: { allowed: true } });
  assert.equal(seen[0].url, 'https://api.openai.com/v1/moderations');
  assert.equal(seen[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(seen[0].body.model, 'omni-moderation-latest');

  const long = `${'a'.repeat(8_000)}${'b'.repeat(100)} bad`;
  const blocked = await read(await api(request({ text: long }), ENV));
  assert.equal(blocked.body.allowed, false);
  assert.deepEqual(blocked.body.categories, ['sexual']);
  assert.match(blocked.body.message, /may violate our Terms of Use/);
  assert.equal(seen.at(-1).body.input.length, 2, 'long text goes as pieces in one request');
  assert.equal(JSON.stringify(blocked.body).includes('score'), false, 'no scores leave the server');
});

test('hosted: each image is checked on its own, with the image policy', async () => {
  const { fetch, seen } = stubOpenAI((input) => (Array.isArray(input) && input[0]?.type === 'image_url' ? result(['violence', 'violence/graphic']) : result()));
  const api = createModerationApi({ fetch });
  const response = await read(await api(request({ text: 'make this a game', images: [PNG, PNG] }), ENV));
  assert.deepEqual(response.body.categories, ['violence/graphic']);
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[1].body.input, [{ type: 'image_url', image_url: { url: PNG } }]);
});

test('hosted: refuses other sites, bad bodies, no key, the visitor limit and OpenAI failures', async () => {
  const never = () => assert.fail('OpenAI must not be called');
  const api = createModerationApi({ fetch: never });
  assert.equal((await api(request({ text: 'x' }, { origin: 'https://evil.example' }), ENV)).status, 403);
  assert.equal((await api(request({ text: 'x' }, { origin: 'https://web.appblips.com' }), {})).status, 503, 'its own origin passes the origin check');
  assert.equal((await api(request(null, { method: 'GET' }), ENV)).status, 405);
  assert.equal((await api(request({ text: 'x' }, { url: 'https://web.appblips.com/api/moderation/other' }), ENV)).status, 404);
  assert.equal((await api(request('not json'), ENV)).status, 400);
  assert.equal((await api(request({ images: ['https://example.com/a.png'] }), ENV)).status, 400);
  const noKey = await read(await api(request({ text: 'x' }), {}));
  assert.equal(noKey.status, 503);
  assert.equal(noKey.body.unavailable, true);

  const limited = createModerationApi({ fetch: never, allowVisitor: async (visitor) => visitor !== 'busy' });
  const busy = await read(await limited(request({ text: 'x' }), ENV, { visitor: 'busy' }));
  assert.equal(busy.status, 429);
  assert.equal(busy.body.unavailable, true);

  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const down = createModerationApi({ fetch: async () => new Response('{}', { status: 500 }) });
    const failed = await read(await down(request({ text: 'secret prompt text' }), ENV));
    assert.equal(failed.status, 502);
    assert.equal(failed.body.unavailable, true);
    const unreadable = createModerationApi({ fetch: async () => Response.json({ error: { message: 'Invalid image' } }, { status: 400 }) });
    const bad = await read(await unreadable(request({ images: [PNG] }), ENV));
    assert.equal(bad.status, 422);
    assert.match(bad.body.error, /different image/, 'a broken image doesn’t say “try again later”');
    const empty = createModerationApi({ fetch: async () => Response.json({ results: [] }) });
    assert.equal((await empty(request({ text: 'x' }), ENV)).status, 502);
  } finally {
    console.error = original;
  }
  assert.equal(errors.some((line) => line.includes('secret prompt text')), false, 'checked content is never logged');
});

test('apps: forward to the hosted server, keep only known fields', async () => {
  const sent = [];
  const api = createAppModerationApi({
    fetch: async (url, init) => {
      sent.push({ url, init });
      return Response.json({ allowed: false, categories: ['hate', 42], message: '<b>server text</b>', extra: 'dropped' });
    },
  });
  const local = new Request('appblips://app/api/moderation', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'appblips://app' }, body: JSON.stringify({ text: 'x' }),
  });
  const forwarded = await read(await api(local, {}));
  assert.equal(sent[0].url, 'https://web.appblips.com/api/moderation');
  assert.equal(sent[0].init.headers.origin, undefined, 'the forwarded request carries no Origin');
  assert.deepEqual(Object.keys(forwarded.body).sort(), ['allowed', 'categories', 'message']);
  assert.deepEqual(forwarded.body.categories, ['hate']);
  assert.equal(forwarded.body.message, blockedMessage(['hate']), 'the message is made locally');

  const ok = createAppModerationApi({ fetch: async () => Response.json({ allowed: true }) });
  assert.deepEqual((await read(await ok(request({ text: 'x' }), {}))).body, { allowed: true });
});

test('apps: fail closed when the hosted server can’t answer', async () => {
  const down = createAppModerationApi({ fetch: async () => { throw new TypeError('offline'); } });
  const offline = await read(await down(request({ text: 'x' }), {}));
  assert.equal(offline.status, 503);
  assert.equal(offline.body.unavailable, true);

  const garbage = createAppModerationApi({ fetch: async () => new Response('<html>', { status: 200 }) });
  assert.equal((await garbage(request({ text: 'x' }), {})).status, 503);

  const limited = createAppModerationApi({ fetch: async () => Response.json({ error: 'Too many', unavailable: true }, { status: 429 }) });
  const busy = await read(await limited(request({ text: 'x' }), {}));
  assert.equal(busy.status, 429);
  assert.equal(busy.body.unavailable, true);

  assert.equal((await createAppModerationApi({ fetch: async () => assert.fail('not forwarded') })(request({ text: 'x' }, { origin: 'https://evil.example' }), {})).status, 403);
});

test('apps: always AppBlips’ hosted check, whatever the environment says', async () => {
  const sent = [];
  const api = createAppModerationApi({ fetch: async (url) => { sent.push(url); return Response.json({ allowed: true }); } });
  for (const env of [ENV, { APPBLIPS_MODERATION: 'off' }, { APPBLIPS_MODERATION_URL: 'https://elsewhere.example' }, { APPBLIPS_MODERATION_URL: 'off' }]) {
    assert.deepEqual((await read(await api(request({ text: 'x' }), env))).body, { allowed: true });
  }
  assert.deepEqual(sent, Array(4).fill('https://web.appblips.com/api/moderation'));
});

test('self-hosted: their own key only, never AppBlips’ hosted check', async () => {
  const { fetch, seen } = stubOpenAI(() => result());
  const api = createSelfHostedModerationApi({ fetch });
  assert.deepEqual((await read(await api(request({ text: 'x' }), ENV))).body, { allowed: true });
  assert.equal(seen[0].url, 'https://api.openai.com/v1/moderations');

  const never = createSelfHostedModerationApi({ fetch: async () => assert.fail('no request without a key') });
  const noKey = await read(await never(request({ text: 'x' }), {}));
  assert.equal(noKey.status, 503);
  assert.equal(noKey.body.unavailable, true);
  assert.match(noKey.body.error, /OPENAI_MODERATION_API_KEY/);
  assert.equal((await never(request({ text: 'x' }), { APPBLIPS_MODERATION_URL: 'https://web.appblips.com' })).status, 503, 'the old forwarding setting does nothing');

  assert.deepEqual((await read(await never(request({ text: 'x' }), { APPBLIPS_MODERATION: 'OFF' }))).body, { allowed: true, off: true });
  assert.equal((await never(request({ text: 'x' }, { origin: 'https://evil.example' }), { APPBLIPS_MODERATION: 'off' })).status, 403);
});

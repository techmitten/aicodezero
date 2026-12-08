// Run: node testing/testContact.js
// "Contact" (lib/contact.js), with a fake fetch so nothing is really sent.
import assert from 'node:assert/strict';

const {
  sendContactMessage: send,
  validateContact,
  MAX_CONTACT_NAME_LENGTH,
  MAX_CONTACT_SUBJECT_LENGTH,
  MAX_CONTACT_LENGTH,
} = await import('../src/lib/contact.js');
const { MIN_FILL_MS, COOLDOWN_MS } = await import('../src/lib/aicodezeroInbox.js');

let clock = 1_000_000;
const now = () => clock;
const sendContactMessage = (fields, options) => {
  clock += COOLDOWN_MS;
  return send({ openedAt: clock - MIN_FILL_MS, ...fields }, { now, ...options });
};

const calls = [];
const replying = (status, json) => async (url, init) => {
  calls.push({ url, init, body: JSON.parse(init.body) });
  return { ok: status < 400, json: async () => json };
};

// Validation: name, email, and message are required; email must be valid.
assert.match(validateContact({ name: '  ', email: 'a@b.co', message: 'Hi' }), /name/);
assert.match(validateContact({ name: 'Ada', email: ' ', message: 'Hi' }), /email/);
assert.match(validateContact({ name: 'Ada', email: 'nope', message: 'Hi' }), /email/);
assert.match(validateContact({ name: 'Ada', email: 'a@b.co', message: '  ' }), /message/);
assert.equal(validateContact({ name: 'Ada', email: ' ada@example.com ', message: 'Hello' }), '');

// Invalid input never reaches the network.
let result = await sendContactMessage(
  { name: 'Ada', email: 'bad', message: 'Hello' },
  { fetchImpl: replying(200, { success: true }) },
);
assert.equal(result.ok, false);
assert.equal(calls.length, 0);

// A valid submission posts to Web3Forms with the Contact pk, trimmed & clamped fields.
result = await sendContactMessage(
  {
    name: `  ${'A'.repeat(MAX_CONTACT_NAME_LENGTH + 10)} `,
    email: ' ada@example.com ',
    subject: ` ${'S'.repeat(MAX_CONTACT_SUBJECT_LENGTH + 10)} `,
    message: ` ${'M'.repeat(MAX_CONTACT_LENGTH + 50)} `,
  },
  { fetchImpl: replying(200, { success: true }) },
);
assert.deepEqual(result, { ok: true, message: 'Thanks! Your message was sent.' });
assert.equal(calls[0].url, 'https://api.web3forms.com/submit');
assert.equal(calls[0].init.method, 'POST');
const { body } = calls[0];
assert.equal(body.access_key, 'ee637fbd-da48-4136-9119-806d3757712b');
assert.equal(body.name.length, MAX_CONTACT_NAME_LENGTH);
assert.equal(body.email, 'ada@example.com');
assert.equal(body.subject, `AI Code Zero contact: ${'S'.repeat(MAX_CONTACT_SUBJECT_LENGTH)}`);
assert.equal(body.message.length, MAX_CONTACT_LENGTH);
assert.equal(typeof body.app_version, 'string');
assert.equal(body.botcheck, false);

// Subject defaults cleanly when omitted.
await sendContactMessage(
  { name: 'Ada', email: 'ada@example.com', subject: '   ', message: 'Hello!' },
  { fetchImpl: replying(200, { success: true }) },
);
assert.equal(calls[1].body.subject, 'AI Code Zero contact');

// Failures: Web3Forms' own message, non-JSON reply, network failure, abort.
result = await sendContactMessage(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello' },
  { fetchImpl: replying(400, { success: false, message: 'Invalid access key' }) },
);
assert.deepEqual(result, { ok: false, message: 'It wasn’t sent: Invalid access key' });

result = await sendContactMessage(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello' },
  { fetchImpl: async () => ({ ok: false, json: async () => { throw new Error('not json'); } }) },
);
assert.equal(result.ok, false);
assert.match(result.message, /try again/);

result = await sendContactMessage(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello' },
  { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } },
);
assert.match(result.message, /internet connection/);

result = await sendContactMessage(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello' },
  { fetchImpl: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); } },
);
assert.deepEqual(result, { ok: false, message: '' });

// Bot protection: ticked honeypot or send under MIN_FILL_MS looks like success but sends nothing.
let before = calls.length;
result = await sendContactMessage(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello', botcheck: true },
  { fetchImpl: replying(200, { success: true }) },
);
assert.deepEqual(result, { ok: true, message: 'Thanks! Your message was sent.' });
result = await sendContactMessage(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello', openedAt: clock + COOLDOWN_MS - MIN_FILL_MS + 1 },
  { fetchImpl: replying(200, { success: true }) },
);
assert.equal(result.ok, true);
assert.equal(calls.length, before);

// Cooldown enforcement.
clock += COOLDOWN_MS;
result = await send(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello', openedAt: 0 },
  { fetchImpl: replying(200, { success: true }), now },
);
assert.equal(result.ok, true);
before = calls.length;
clock += COOLDOWN_MS - 1;
result = await send(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello', openedAt: 0 },
  { fetchImpl: replying(200, { success: true }), now },
);
assert.equal(result.ok, false);
assert.match(result.message, /wait a minute/);
assert.equal(calls.length, before);
clock += 1;
result = await send(
  { name: 'Ada', email: 'ada@example.com', message: 'Hello', openedAt: 0 },
  { fetchImpl: replying(200, { success: true }), now },
);
assert.equal(result.ok, true);
assert.equal(calls.length, before + 1);

console.log('ok');

// electron/server/agentContext.js: keeping the Agent's conversation inside
// its size budget (compactConversation) and valid after a run was cut short
// (repairConversation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compactConversation, conversationBytes, MAX_CONTEXT_BYTES, MAX_IMAGE_CHARS, MAX_MESSAGE_IMAGES, repairConversation, sanitizeMessages,
  TARGET_CONTEXT_BYTES, withoutOldImages,
} from '../electron/server/agentContext.js';
import { cleanMessages } from '../electron/server/agentApi.js';
import { AGENT_REOPENED_NOTE, signModerationPass, verifyAgentModerationPass } from '../electron/server/moderationPass.js';

let nextId = 0;
const call = (name, args) => {
  nextId += 1;
  return { id: `c${nextId}`, type: 'function', function: { name, arguments: JSON.stringify(args) } };
};
// One step: the assistant's tool calls and their results, in order.
const step = (...pairs) => {
  const calls = pairs.map(([name, args]) => call(name, args));
  return [
    { role: 'assistant', content: '', tool_calls: calls },
    ...pairs.map(([, , output], i) => ({ role: 'tool', tool_call_id: calls[i].id, content: output })),
  ];
};
const user = (content, uid) => ({ role: 'user', content, ...(uid ? { uid } : {}) });
const answer = (content) => ({ role: 'assistant', content });

// What must hold for any conversation that is sent to the model.
const assertSendable = (messages, label = '') => {
  assert.equal(messages[0].role, 'user', `${label}: starts with a user message`);
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === 'tool') {
      // Results follow the assistant message that made their calls, one each.
      let back = i;
      while (messages[back].role === 'tool') back -= 1;
      const calls = messages[back].tool_calls || [];
      assert.equal(messages[back].role, 'assistant', `${label}: a result follows an assistant message`);
      assert.equal(m.tool_call_id, calls[i - back - 1]?.id, `${label}: result ${i} answers its call`);
    }
    if (m.role === 'assistant' && m.tool_calls?.length) {
      const results = messages.slice(i + 1, i + 1 + m.tool_calls.length);
      assert.deepEqual(results.map((r) => [r.role, r.tool_call_id]), m.tool_calls.map((c) => ['tool', c.id]), `${label}: every call has its result`);
      for (const c of m.tool_calls) assert.doesNotThrow(() => JSON.parse(c.function.arguments), `${label}: arguments stay valid JSON`);
    }
  }
};
const userTexts = (messages) => messages.filter((m) => m.role === 'user').map((m) => m.content);

test('a conversation under the budget comes back untouched', () => {
  const convo = [user('hi'), ...step(['run_command', { command: 'ls' }, 'a.txt']), answer('There is a.txt.')];
  assert.equal(compactConversation(convo), convo, 'the same list, so the request text (and the provider’s cache of it) does not change');
});

test('a long task keeps the command it just ran, and stays inside the budget', () => {
  // Three 90 KB files written in one task, then a command: the case where
  // the old trimming replaced the newest result with "[trimmed]" and still
  // sent more than the limit.
  const convo = [
    user('build the three data files and check them'),
    ...step(['write_file', { path: '/home/user/outputs/a.csv', content: 'a'.repeat(90_000) }, 'Wrote 90000 characters to /home/user/outputs/a.csv.']),
    ...step(['write_file', { path: '/home/user/outputs/b.csv', content: 'b'.repeat(90_000) }, 'Wrote 90000 characters to /home/user/outputs/b.csv.']),
    ...step(['write_file', { path: '/home/user/outputs/c.csv', content: 'c'.repeat(90_000) }, 'Wrote 90000 characters to /home/user/outputs/c.csv.']),
    ...step(['run_command', { command: 'wc -c /home/user/outputs/*.csv' }, 'exit code: 0\n--- stdout ---\n270000 total']),
  ];
  assert.ok(conversationBytes(convo) > MAX_CONTEXT_BYTES);
  const compacted = compactConversation(convo);
  assertSendable(compacted, 'three writes');
  assert.ok(conversationBytes(compacted) <= TARGET_CONTEXT_BYTES, `${conversationBytes(compacted)} bytes`);
  assert.equal(compacted.at(-1).content, 'exit code: 0\n--- stdout ---\n270000 total', 'the newest result is whole');
  const firstWrite = JSON.parse(compacted[1].tool_calls[0].function.arguments);
  assert.deepEqual(firstWrite, { path: '/home/user/outputs/a.csv', content: '[elided 90000 chars]' }, 'the path stays, the content is noted');
  assert.equal(compacted[2].content, 'Wrote 90000 characters to /home/user/outputs/a.csv.', 'short results are not worth eliding');
  assert.equal(compacted.length, convo.length, 'no step of the current task is dropped');
  assert.equal(convo[1].tool_calls[0].function.arguments.length > 90_000, true, 'the input is not changed');
});

test('big outputs of older steps are elided with a way to get them back', () => {
  const convo = [user('profile it')];
  for (let i = 0; i < 12; i += 1) convo.push(...step(['run_command', { command: `run ${i}` }, `out ${i} ${'x'.repeat(30_000)}`]));
  const compacted = compactConversation(convo);
  assertSendable(compacted, 'outputs');
  assert.ok(conversationBytes(compacted) <= TARGET_CONTEXT_BYTES);
  assert.match(compacted[2].content, /^\[output elided to save context: \d+ chars\. Run the command or read the file again if you need it\.\]$/);
  assert.match(compacted.at(-1).content, /^out 11 x+$/, 'the newest output is whole');
  assert.match(compacted.at(-3).content, /^out 10 x+$/, 'and the one before it, inside the protected part');
  assert.equal(JSON.parse(compacted[1].tool_calls[0].function.arguments).command, 'run 0', 'the commands stay readable');
});

test('earlier tasks keep what was asked and answered, and which files they made', () => {
  const convo = [
    user('make the report', 'u1'),
    ...step(['run_command', { command: 'python3 gen.py' }, 'x'.repeat(100_000)]),
    ...step(['write_file', { path: '/home/user/outputs/report.md', content: 'r'.repeat(60_000) }, 'Wrote 60000 characters.']),
    answer('I saved report.md.'),
    user('thanks, what is 2+2?', 'u2'),
    answer('4'),
    user('now chart it', 'u3'),
    ...step(['run_command', { command: 'python3 chart.py' }, 'y'.repeat(120_000)]),
    ...step(['run_command', { command: 'ls -la outputs' }, 'chart.png']),
  ];
  const compacted = compactConversation(convo);
  assertSendable(compacted, 'earlier tasks');
  assert.deepEqual(userTexts(compacted), userTexts(convo), 'every user message, in order');
  assert.deepEqual(compacted.filter((m) => m.uid).map((m) => m.uid), ['u1', 'u2', 'u3'], 'the page’s ids survive (edit-and-resend needs them)');
  assert.equal(compacted[1].content, '[The steps of this earlier task are omitted to save context. Files written: /home/user/outputs/report.md.]\n\nI saved report.md.');
  assert.deepEqual(compacted.slice(2, 4), convo.slice(6, 8), 'a task without tools is left alone');
  assert.equal(compacted.at(-1).content, 'chart.png');
});

test('compaction stops at the target, so the next steps send the same beginning', () => {
  const convo = [user('long job')];
  for (let i = 0; i < 9; i += 1) convo.push(...step(['run_command', { command: `run ${i}` }, 'z'.repeat(30_000)]));
  const once = compactConversation(convo);
  assert.notEqual(once, convo);
  assert.equal(compactConversation(once), once, 'already inside the budget: untouched');
  // The task goes on. Until the cap is reached again, nothing before the new
  // steps changes.
  const grown = [...once, ...step(['run_command', { command: 'next' }, 'n'.repeat(30_000)])];
  assert.ok(conversationBytes(grown) <= MAX_CONTEXT_BYTES);
  assert.equal(compactConversation(grown), grown);
});

test('the last user message is never changed, so its moderation pass still verifies', async () => {
  const secret = 'context-test-secret';
  const prompt = `summarise this ${'long text '.repeat(3000)}`;
  const withNote = `${AGENT_REOPENED_NOTE}\n\n${prompt}`;
  const pass = await signModerationPass({ secret, text: prompt });
  const convo = [
    user('earlier'),
    ...step(['run_command', { command: 'cat big' }, 'q'.repeat(200_000)]),
    answer('done'),
    user(withNote),
    ...step(['run_command', { command: 'cat big' }, 'w'.repeat(150_000)]),
    ...step(['run_command', { command: 'tail big' }, 'end']),
  ];
  const compacted = cleanMessages(convo);
  assert.ok(conversationBytes(compacted) < conversationBytes(convo));
  assert.equal(compacted.findLast((m) => m.role === 'user').content, withNote);
  assert.equal((await verifyAgentModerationPass(pass, compacted, { secret })).ok, true);
});

test('compaction always ends, also when it can’t reach the target', () => {
  // One enormous user message can't be shortened (it is the last one).
  const only = [user('x'.repeat(400_000))];
  assert.deepEqual(compactConversation(only), only);
  // Arguments that were cut off at the output limit are not valid JSON.
  const broken = [
    user('write it'),
    { role: 'assistant', content: '', tool_calls: [{ id: 'b1', type: 'function', function: { name: 'write_file', arguments: `{"path":"/a","content":"${'k'.repeat(260_000)}` } }] },
    { role: 'tool', tool_call_id: 'b1', content: 'Error: the tool arguments were not valid JSON.' },
    ...step(['run_command', { command: 'ls' }, 'nothing']),
  ];
  const compacted = compactConversation(broken);
  assertSendable(compacted, 'broken arguments');
  assert.deepEqual(JSON.parse(compacted[1].tool_calls[0].function.arguments), { note: '[arguments elided: 260024 chars]' });
  // Many long earlier answers, no tools at all: texts are shortened.
  const chatty = [];
  for (let i = 0; i < 40; i += 1) chatty.push(user(`question ${i}`), answer(`answer ${i} ${'t'.repeat(10_000)}`));
  chatty.push(user('last question'));
  const shortened = compactConversation(chatty);
  assert.ok(conversationBytes(shortened) <= TARGET_CONTEXT_BYTES);
  assert.match(shortened[1].content, /… \[shortened\]$/);
  assert.equal(shortened.at(-1).content, 'last question');
  assert.equal(shortened.at(-2).content.length > 10_000, true, 'the newest ones are kept whole once the target is reached');
});

test('sizes are bytes, not characters', () => {
  // 100,000 CJK characters are 300 KB on the wire.
  const convo = [user('translate'), ...step(['read_file', { path: '/a.txt' }, '漢'.repeat(100_000)]), ...step(['run_command', { command: 'wc' }, 'ok'])];
  assert.equal(conversationBytes(convo) > MAX_CONTEXT_BYTES, true);
  assert.match(compactConversation(convo)[2].content, /^\[output elided/);
});

test('old chats: the page’s former lint follow-ups are folded into their task', () => {
  const convo = [
    user('write app.js'),
    ...step(['write_file', { path: '/home/user/app.js', content: 'v'.repeat(150_000) }, 'Wrote 150000 characters.']),
    answer('Written.'),
    user('[Auto-lint] Linting `/home/user/app.js` found issues:\nUnexpected token\n\nFix these lint or syntax errors and verify before finishing.'),
    ...step(['edit_file', { path: '/home/user/app.js', old_text: 'a', new_text: 'b' }, 'Edited.']),
    answer('Fixed.'),
    user('now add tests'),
    ...step(['run_command', { command: 'cat app.js' }, 's'.repeat(120_000)]),
    ...step(['run_command', { command: 'npm test' }, 'ok']),
  ];
  const compacted = compactConversation(convo);
  assertSendable(compacted, 'auto-lint');
  assert.deepEqual(userTexts(compacted), ['write app.js', 'now add tests'], 'the follow-up was never the user’s message');
  assert.match(compacted[1].content, /Files written: \/home\/user\/app\.js\.\]\n\nFixed\.$/);
});

test('only plain chat turns reach the model', () => {
  assert.equal(sanitizeMessages('nope'), null);
  assert.equal(sanitizeMessages([{ role: 'system', content: 'x' }]), null);
  assert.equal(sanitizeMessages([{ role: 'user', content: { text: 'x' } }]), null);
  assert.equal(sanitizeMessages([answer('no user message')]), null);
  assert.deepEqual(sanitizeMessages([answer('leading'), user('hi', 'u1'), { role: 'tool', content: 'x' }]), [
    { role: 'user', content: 'hi' },
    { role: 'tool', tool_call_id: '', content: 'x' },
  ]);
});

test('images reach the model with the message being answered, and only valid ones', () => {
  const png = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
  const jpeg = `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}`;
  const huge = `data:image/jpeg;base64,${'A'.repeat(MAX_IMAGE_CHARS)}`;
  const clean = sanitizeMessages([
    { role: 'user', content: 'first', images: [png] },
    answer('saw it'),
    { role: 'user', content: 'second', images: [jpeg, 'https://evil.example/x.png', 'data:text/html;base64,PGI+', huge, png, png, png, png] },
  ]);
  assert.deepEqual(clean[0], { role: 'user', content: 'first' }, 'an earlier message’s images are not sent again');
  assert.deepEqual(clean[2].images, [jpeg, png, png, png].slice(0, MAX_MESSAGE_IMAGES));
  assert.deepEqual(sanitizeMessages([{ role: 'user', content: 'x', images: 'nope' }]), [{ role: 'user', content: 'x' }]);

  const convo = [{ role: 'user', content: 'a', images: [png], uid: 'u1' }, answer('ok'), { role: 'user', content: 'b', images: [jpeg], uid: 'u2' }];
  assert.deepEqual(withoutOldImages(convo).map((m) => m.images), [undefined, undefined, [jpeg]]);
  assert.deepEqual(withoutOldImages(convo, { keepLast: false }).map((m) => m.images), [undefined, undefined, undefined]);
  const once = withoutOldImages(convo);
  assert.equal(withoutOldImages(once), once, 'nothing to drop: the same list');
  const plain = [user('a', 'u1')];
  assert.equal(withoutOldImages(plain), plain);
});

test('a stopped run keeps its work and can be continued', () => {
  const [assistant, firstResult] = step(['run_command', { command: 'make' }, 'built'], ['run_command', { command: 'make test' }, ''], ['write_file', { path: '/a', content: 'x' }, '']);
  // Stopped while the second of three calls was running.
  const stopped = [user('build and test', 'u1'), ...step(['run_command', { command: 'ls' }, 'Makefile']), assistant, firstResult];
  const { messages, dropped } = repairConversation(stopped);
  assert.equal(dropped, null);
  assertSendable(messages, 'stopped mid-step');
  assert.equal(messages.length, stopped.length + 2);
  assert.equal(messages.at(-3).content, 'built', 'results that came back are kept');
  assert.match(messages.at(-2).content, /^\[Interrupted: [^]*may or may not have run/);
  assert.match(messages.at(-1).content, /^\[Not run: /);
  // "continue" then goes after it.
  assertSendable([...messages, user('continue')], 'continued');
  assert.equal(repairConversation(messages).messages, messages, 'a valid conversation is returned as it is');
});

test('a message that never got a reply is taken back out', () => {
  const answered = [user('one', 'u1'), answer('reply one')];
  // The first model call failed: nothing to continue from.
  const failed = repairConversation([...answered, user('two', 'u2')]);
  assert.deepEqual(failed.messages, answered);
  assert.deepEqual(failed.dropped, user('two', 'u2'), 'handed back, so its "reopened" note can go with the next message');
  // The very first message of a chat.
  assert.deepEqual(repairConversation([user('hello')]), { messages: [], dropped: user('hello') });
  // Stopped during the model's first reply of a task that already ran tools: kept.
  const working = [...answered, user('two', 'u2'), ...step(['run_command', { command: 'ls' }, 'x'])];
  assert.equal(repairConversation(working).messages, working);
  assert.equal(repairConversation(working).dropped, null);
});

test('results without their call are dropped', () => {
  const orphan = [user('hi'), { role: 'tool', tool_call_id: 'gone', content: 'x' }, answer('ok')];
  assert.deepEqual(repairConversation(orphan).messages, [user('hi'), answer('ok')]);
  assert.deepEqual(repairConversation(null), { messages: [], dropped: null });
  // More results than calls: the extra one is an orphan too.
  const [assistant, result] = step(['run_command', { command: 'ls' }, 'x']);
  const extra = [user('hi'), assistant, result, { role: 'tool', tool_call_id: 'zz', content: 'y' }, answer('ok')];
  assert.deepEqual(repairConversation(extra).messages, [user('hi'), assistant, result, answer('ok')]);
});

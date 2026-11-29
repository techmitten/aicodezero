// AppBlips' content policy (prompts.js): the check before every request and
// the backstop in each build prompt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTENT_POLICY, GAME_HTML_SYSTEM_PROMPT, HTML_SYSTEM_PROMPT, POLICY_CHECK_SYSTEM_PROMPT, WEBSITE_HTML_SYSTEM_PROMPT, parsePolicyCheck,
} from '../src/lib/prompts.js';
import { CODEBASE_SYSTEM_PROMPT } from '../src/lib/codebase/prompts.js';

test('the policy check reply: refuse shows a fixed message per category, anything else allows', () => {
  assert.deepEqual(parsePolicyCheck('allow'), { allowed: true });
  assert.deepEqual(parsePolicyCheck('Allow.'), { allowed: true });
  assert.deepEqual(parsePolicyCheck(''), { allowed: true }, 'an empty reply leaves it to the build prompt’s backstop');
  assert.match(parsePolicyCheck('refuse documents').reason, /prescriptions, IDs or other official or financial documents/);
  assert.match(parsePolicyCheck('REFUSE: fraud').reason, /scams, phishing/);
  assert.match(parsePolicyCheck('refuse self-harm').reason, /crisis line/);
  assert.match(parsePolicyCheck('refuse').reason, /content policy/, 'no category: the general message');
  assert.match(parsePolicyCheck('refuse something-else').reason, /content policy/);
});

test('the model’s own wording never reaches the user', () => {
  // The reply from the screenshot: a refusal that offered a way around it.
  const reply = 'refuse documents\nAppBlips can’t build tools that generate realistic prescriptions, but a training version that is clearly marked "SPECIMEN - NOT VALID" would be possible.';
  const { allowed, reason } = parsePolicyCheck(reply);
  assert.equal(allowed, false);
  assert.doesNotMatch(reason, /SPECIMEN|training|would be possible|but/i);
  assert.doesNotMatch(parsePolicyCheck('refuse: but you could try a demo version instead').reason, /demo|try/i);
});

test('the policy has no training or specimen exception for documents', () => {
  assert.doesNotMatch(CONTENT_POLICY, /SPECIMEN - NOT VALID|allowed only when they could never pass as real/);
  assert.match(CONTENT_POLICY, /whatever the stated purpose or label: practice, training, classroom, demo, sample, specimen/);
});

test('every build prompt carries the policy, and the check uses the same text', () => {
  for (const [name, prompt] of Object.entries({ HTML_SYSTEM_PROMPT, WEBSITE_HTML_SYSTEM_PROMPT, GAME_HTML_SYSTEM_PROMPT, CODEBASE_SYSTEM_PROMPT, POLICY_CHECK_SYSTEM_PROMPT })) {
    assert.ok(prompt.includes(CONTENT_POLICY), name);
  }
  assert.match(CONTENT_POLICY, /prescriptions/);
});

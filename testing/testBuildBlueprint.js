// Run: node --test testing/testBuildBlueprint.js
// Tests BuildBlueprint stage progression so pre-build checks don't jump to "Checking for errors".
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_FIX_FAILURE,
  AUTO_FIX_PROMPT,
  AUTO_FIX_REPLY,
  automaticRepairStatus,
  buildBlueprintStage,
  displayBuildPrompt,
  displayBuildReply,
} from '../src/lib/buildMessages.js';

test('buildBlueprintStage keeps pre-build checks before "Checking for errors"', () => {
  // Pre-build moderation / policy check must stay on "Understanding your idea" (0)
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Checking your request...', hasCode: false, canSeeCode: true }), 0);
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Checking your request...', hasCode: false, canSeeCode: false }), 0);
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Checking which of your images you mean…', hasCode: false, canSeeCode: true }), 0);
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Analyzing requirements...', hasCode: false, canSeeCode: true }), 0);
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Choosing the best studio...', hasCode: false, canSeeCode: false }), 0);
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Naming your project...', hasCode: false, canSeeCode: false }), 0);

  // Reasoning still advances to step 1 during pre-build if thinking
  assert.equal(buildBlueprintStage({ isThinking: true, status: 'Analyzing requirements...', hasCode: false, canSeeCode: true }), 1);

  // Code streaming advances to "Writing the code" (2)
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Synthesizing your app from your prompt.', hasCode: true, canSeeCode: true }), 2);

  // Actual post-code error checks / repairs advance to "Checking for errors" (3)
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Syntax errors found — fixing…', hasCode: true, canSeeCode: true }), 3);
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Checking that the project still builds…', hasCode: false, canSeeCode: false }), 3);
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Fixing links between pages…', hasCode: true, canSeeCode: true }), 3);

  // Summary advances to "Finishing up" (4)
  assert.equal(buildBlueprintStage({ isThinking: false, status: 'Writing a summary of the changes…', hasCode: true, canSeeCode: true }), 4);
});

test('auto-fix messages clearly state that an error was found and is being fixed', () => {
  assert.match(AUTO_FIX_PROMPT, /error.*found/i);
  assert.match(AUTO_FIX_PROMPT, /fix/i);
  assert.match(AUTO_FIX_REPLY, /error.*found/i);
  assert.match(AUTO_FIX_REPLY, /fixed/i);
  assert.match(AUTO_FIX_FAILURE, /error.*found/i);

  assert.match(automaticRepairStatus(), /error/i);
  assert.match(automaticRepairStatus(), /fix/i);
  assert.match(automaticRepairStatus('Reading index.html'), /error/i);
  assert.match(automaticRepairStatus('Reading index.html'), /fix/i);

  const repairEntry = { isAutoFix: true, prompt: 'Fix this runtime error:\n<error>boom</error>', reply: 'raw reply' };
  assert.equal(displayBuildPrompt(repairEntry), AUTO_FIX_PROMPT);
  assert.equal(displayBuildReply(repairEntry), AUTO_FIX_REPLY);
});

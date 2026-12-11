// The Agent workspace in a real browser, with Pollinations and the content
// check faked at the network (no sign-in, nothing is spent): Stop keeps the
// work done and "continue" carries on from it, edit-and-resend cuts at the
// right message, a deleted computer is the agent's to recover from,
// reopening a chat with a running computer settles instead of looping, a
// link in a reply to a saved file downloads it, and files of any kind can be
// attached, several at once, in the chat and on the home page.
//
// Run against a running app (the Vite dev server, or `npm start`):
//   AGENT_UI_URL=http://127.0.0.1:5175 node testing/testAgentWorkspace.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const url = process.env.AGENT_UI_URL || 'http://127.0.0.1:5175';
const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
let callId = 0;
const calls = (...commands) => ({
  role: 'assistant',
  content: '',
  tool_calls: commands.map((command) => ({ id: `call_${callId += 1}`, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command }) } })),
});
const says = (content) => ({ role: 'assistant', content });

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    if (window !== window.top || localStorage.getItem('agent-ui-test')) return;
    localStorage.setItem('agent-ui-test', '1');
    localStorage.setItem('appblips-tour-v2', 'dismissed');
    localStorage.setItem('appblips-tour-home-v1', 'dismissed');
    localStorage.setItem('appblips-web-provider', JSON.stringify({ enabled: false, onboardingComplete: true }));
    localStorage.setItem('orion-legal-agreement', JSON.stringify({ terms: '2099-01-01', privacy: '2099-01-01', agreedAt: new Date().toISOString() }));
  });

  // The fake host. `model` answers each model call; `computer` each action.
  const seen = { chat: [], computer: [], held: [], moderation: [] };
  let model = () => says('ok');
  let computer = (body) => ({ sandboxId: 'sb1', started: false, exitCode: 0, stdout: `ran ${body.command}`, stderr: '' });
  let outputs = [];
  let sandboxRunning = true;
  await page.route('**/api/pollinations/agent', (route) => route.fulfill(json({ signedIn: true, username: 'tester', machines: true })));
  await page.route('**/api/moderation', (route) => {
    seen.moderation.push(route.request().postDataJSON());
    return route.fulfill(json({ allowed: true }));
  });
  await page.route('**/api/pollinations/agent/chat', (route) => {
    const body = route.request().postDataJSON();
    seen.chat.push(body);
    const message = model(body, seen.chat.length);
    return route.fulfill(json({ message, finishReason: message.tool_calls ? 'tool_calls' : 'stop', usage: { promptTokens: 1500, cachedTokens: 1200, completionTokens: 60, reasoningTokens: 0 }, ms: 5 }));
  });
  await page.route('**/api/pollinations/agent/computer', (route) => {
    const body = route.request().postDataJSON();
    seen.computer.push(body);
    if (body.action === 'list') return route.fulfill(json({ running: sandboxRunning, files: sandboxRunning ? outputs : [] }));
    if (body.action === 'download') return route.fulfill(json({ name: body.path, base64: Buffer.from('hello').toString('base64') }));
    if (body.action === 'end') return route.fulfill(json({ ended: true }));
    const answer = computer(body, route);
    // `null` holds the request open, as a command that is still running.
    if (answer === null) {
      seen.held.push(route);
      return undefined;
    }
    return route.fulfill(answer.status ? answer : json(answer));
  });

  const stopButton = page.getByRole('button', { name: 'Stop', exact: true });
  const sendButton = page.getByRole('button', { name: 'Send', exact: true });
  const steps = page.locator('[data-agent-step] > button[aria-expanded]');
  const stepGroups = page.locator('[data-agent-steps] > button[aria-expanded]');
  const bubbles = page.locator('div.ml-auto.group span.whitespace-pre-wrap');
  const answers = page.locator('[data-agent-answer]');
  const cooledDown = () => page.waitForFunction(() => !document.body.innerText.includes('before sending another message'), null, { timeout: 20_000 });
  const send = async (text) => {
    await cooledDown();
    await page.locator('#prompt').fill(text);
    await page.locator('#prompt').press('Enter');
  };
  const finished = async () => {
    await sendButton.waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForTimeout(150);
  };
  const lastChat = () => seen.chat.at(-1).messages.map((m) => (m.role === 'tool' ? `tool:${m.content.split('\n')[0].slice(0, 28)}` : m.role === 'user' ? `user:${m.content}` : m.tool_calls ? `assistant:${m.tool_calls.length} calls` : `assistant:${m.content}`));

  await page.goto(url);
  // Every launch opens on the welcome screen; returning users go straight home from it.
  await page.getByRole('button', { name: 'Let’s Go', exact: true }).click();
  await page.getByRole('button', { name: 'Agent (its own computer)', exact: true }).click();

  // 1. A run is stopped while its second command is still going.
  model = (body, n) => (n === 1 ? calls('step one', 'slow step', 'never reached') : says('All three are done now.'));
  computer = (body) => (body.command === 'slow step' ? null : { sandboxId: 'sb1', started: body.command === 'step one', exitCode: 0, stdout: `ran ${body.command}`, stderr: '' });
  await page.locator('#prompt').fill('do three things');
  await page.locator('#prompt').press('Enter');
  await page.getByText('Running', { exact: true }).waitFor({ timeout: 20_000 });
  await assert.doesNotReject(page.getByText('Computer running').waitFor({ timeout: 5000 }));
  assert.equal(await steps.count(), 0, 'steps are not stacked in the chat while the Agent works');
  assert.match(await page.locator('[data-agent-current-step]').innerText(), /^Running\s+slow step\s+· step 2$/, 'one line shows the step the Agent is on');
  await stopButton.click();
  await finished();
  await page.getByText('Stopped. Say “continue” to carry on from here.').waitFor();
  assert.equal(await page.locator('[data-agent-steps] .animate-spin').count(), 0, 'no step is left spinning');
  assert.equal(await steps.count(), 0, 'finished steps fold into one line');
  assert.match(await stepGroups.first().innerText(), /^Ran 2 commands/);
  await stepGroups.first().click();
  assert.match(await steps.nth(1).innerText(), /^Ran\s+slow step/, 'the interrupted step is settled');
  assert.match(await page.locator('p[title^="What this message used"]').innerText(), /^1 step · \d+s · 1\.5k tokens in \(80% cached\) · 60 out$/);
  for (const route of seen.held.splice(0)) await route.abort().catch(() => {});

  // 2. "continue": the model gets everything the stopped run did.
  await send('continue');
  await finished();
  assert.deepEqual(lastChat(), [
    'user:do three things',
    'assistant:3 calls',
    'tool:exit code: 0',
    'tool:[Interrupted: the run stoppe',
    'tool:[Not run: the run stopped be',
    'user:continue',
  ]);
  assert.equal(await answers.last().innerText(), 'All three are done now.');
  assert.ok(seen.chat.at(-1).messages.every((m) => !('uid' in m) || typeof m.uid === 'string'));

  // 3. The computer is deleted under the agent: it is told, and carries on
  // with a new one. The chat shows no error.
  let deleted = false;
  model = (body, n) => (n <= 4 ? calls('ls outputs') : says('Your earlier files were lost with the old computer.'));
  computer = () => {
    if (!deleted) {
      deleted = true;
      return json({ error: 'This chat’s computer is no longer available.', ended: true }, 410);
    }
    return { sandboxId: 'sb2', started: true, exitCode: 0, stdout: '', stderr: '' };
  };
  await send('what did you save?');
  await finished();
  assert.match(seen.chat.at(-1).messages.at(-3).content, /^Error: Your computer was deleted[^]*A new, empty computer starts/);
  assert.match(seen.chat.at(-1).messages.at(-1).content, /^exit code: 0/);
  assert.equal(seen.computer.findLast((c) => c.action === 'run').sandboxId, undefined, 'the dead computer’s id is not sent again');
  assert.equal(await page.locator('[role="alert"]').count(), 0);
  await page.getByText('Computer running').waitFor({ timeout: 5000 });
  assert.equal(await answers.last().innerText(), 'Your earlier files were lost with the old computer.');

  // 4. Reopening the chat (a reload) settles: one look at the files, not a
  // refresh after every save.
  await page.waitForTimeout(1200);
  await page.reload();
  await bubbles.first().waitFor({ timeout: 20_000 });
  const before = seen.computer.length;
  await page.waitForTimeout(3000);
  const listed = seen.computer.slice(before).filter((c) => c.action === 'list').length;
  assert.ok(seen.computer.length - before <= 2, `${seen.computer.length - before} computer requests after reopening (${listed} lists)`);
  assert.equal(await page.locator('[aria-label="Loading AppBlips"]').count(), 0, 'the splash is gone');
  assert.deepEqual(await bubbles.allInnerTexts(), ['do three things', 'continue', 'what did you save?']);
  await page.getByText('Computer running').waitFor({ timeout: 5000 });

  // 5. Edit the second message and resend: everything from it on is cut, in
  // the chat and in what the model gets.
  model = () => says('Edited answer.');
  computer = (body) => ({ sandboxId: 'sb2', started: false, exitCode: 0, stdout: `ran ${body.command}`, stderr: '' });
  await page.locator('button[aria-label="Edit message"]').nth(1).click();
  await page.locator('textarea[aria-label="Edit message"]').fill('carry on, but differently');
  await cooledDown();
  await page.getByRole('button', { name: 'Resend' }).click();
  await finished();
  assert.deepEqual(lastChat(), [
    'user:do three things',
    'assistant:3 calls',
    'tool:exit code: 0',
    'tool:[Interrupted: the run stoppe',
    'tool:[Not run: the run stopped be',
    'user:carry on, but differently',
  ]);
  assert.deepEqual(await bubbles.allInnerTexts(), ['do three things', 'carry on, but differently']);
  assert.equal(await answers.last().innerText(), 'Edited answer.');

  // 6. The model is unreachable: the message is taken back out, so the next
  // one is not answered as if it were the second of two.
  await page.unroute('**/api/pollinations/agent/chat');
  let down = true;
  await page.route('**/api/pollinations/agent/chat', (route) => {
    const body = route.request().postDataJSON();
    seen.chat.push(body);
    if (down) return route.fulfill(json({ error: 'The Agent is unavailable right now. Please try again later.' }, 502));
    return route.fulfill(json({ message: says('Back again.'), finishReason: 'stop', usage: null, ms: 1 }));
  });
  await send('are you there?');
  await finished();
  assert.equal(await page.locator('[role="alert"]').last().innerText(), 'The Agent is unavailable right now. Please try again later.');
  down = false;
  await send('hello again');
  await finished();
  assert.deepEqual(lastChat().slice(-3), ['user:carry on, but differently', 'assistant:Edited answer.', 'user:hello again']);
  assert.equal(await answers.last().innerText(), 'Back again.');

  // 7. New chat during a run: the old run's late answer stays out of it.
  await page.unroute('**/api/pollinations/agent/chat');
  const late = [];
  await page.route('**/api/pollinations/agent/chat', (route) => { late.push(route); });
  await send('a slow one');
  await stopButton.waitFor({ timeout: 10_000 });
  await page.getByRole('button', { name: 'New chat' }).first().click();
  await page.getByRole('button', { name: 'New chat' }).last().click();
  for (const route of late) await route.fulfill(json({ message: says('LATE ANSWER'), finishReason: 'stop', usage: null, ms: 1 })).catch(() => {});
  await page.waitForTimeout(800);
  assert.equal(await page.getByText('LATE ANSWER').count(), 0);
  assert.equal(await stopButton.count(), 0, 'the new chat is not “working”');
  assert.ok(seen.computer.some((c) => c.action === 'end' && c.sandboxId === 'sb2'), 'the old chat’s computer was ended');

  // 8. The agent links to the files it saved: a link to a file in the Files
  // panel downloads it, and a link to anything else stays plain text.
  await page.unroute('**/api/pollinations/agent/chat');
  let asked = 0;
  await page.route('**/api/pollinations/agent/chat', (route) => {
    asked += 1;
    const message = asked === 1
      ? calls('write the report')
      : says('Done: [Download report.md](sandbox:/home/user/outputs/report.md), and [my notes](sandbox:/home/user/outputs/missing.txt).');
    return route.fulfill(json({ message, finishReason: message.tool_calls ? 'tool_calls' : 'stop', usage: null, ms: 1 }));
  });
  outputs = [{ path: 'report.md', size: 5, modified: 1 }];
  computer = () => ({ sandboxId: 'sb3', started: true, exitCode: 0, stdout: '', stderr: '' });
  await send('write a report');
  await finished();
  const fileLink = answers.last().getByRole('button', { name: 'Download report.md', exact: true });
  await fileLink.waitFor({ timeout: 10_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), fileLink.click()]);
  assert.equal(download.suggestedFilename(), 'report.md');
  assert.equal(await answers.last().getByRole('button').count(), 1, 'a link to a file that is not there is not clickable');
  assert.match(await answers.last().innerText(), /my notes/);

  // 9. Several files of any kind in one message: each arrives on the
  // computer byte for byte, the model is told where, and sees the image.
  await page.unroute('**/api/pollinations/agent/chat');
  await page.route('**/api/pollinations/agent/chat', (route) => {
    seen.chat.push(route.request().postDataJSON());
    return route.fulfill(json({ message: says('Read them all.'), finishReason: 'stop', usage: null, ms: 1 }));
  });
  // The computer keeps what is written, and runs an upload's join and decode.
  const disk = new Map();
  computer = (body) => {
    if (body.action === 'write') disk.set(body.path, body.content);
    if (body.action === 'run') {
      const decode = /base64 -d '([^']+)' > '([^']+)'/.exec(body.command);
      if (decode) disk.set(`/home/user/uploads/${decode[2]}`, Buffer.from(disk.get(`/home/user/uploads/${decode[1]}`), 'base64'));
    }
    return { sandboxId: 'sb3', started: false, exitCode: 0, stdout: '', stderr: '' };
  };
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from([0, 1, 2, 0xe2, 0xff, 0xfe]), Buffer.from('\n%%EOF')]);
  const picked = [
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('meeting at 10 — café') },
    { name: 'report (1).pdf', mimeType: 'application/pdf', buffer: PDF },
    { name: 'photo.png', mimeType: 'image/png', buffer: PNG },
  ];
  await cooledDown();
  await page.locator('input[type="file"][multiple]').setInputFiles(picked);
  const chips = page.locator('button[aria-label^="Remove "]');
  await chips.nth(2).waitFor({ timeout: 10_000 });
  assert.deepEqual(await chips.evaluateAll((list) => list.map((b) => b.getAttribute('aria-label'))), ['Remove notes.txt', 'Remove report (1).pdf', 'Remove photo.png']);
  const checksBefore = seen.moderation.length;
  await send('summarise these');
  await finished();
  assert.equal(disk.get('/home/user/uploads/notes.txt'), 'meeting at 10 — café');
  assert.equal(Buffer.compare(disk.get('/home/user/uploads/report__1_.pdf'), PDF), 0, 'the PDF arrives byte for byte');
  assert.equal(Buffer.compare(disk.get('/home/user/uploads/photo.png'), PNG), 0, 'the image arrives byte for byte');
  const sentMessage = seen.chat.at(-1).messages.at(-1);
  assert.match(sentMessage.content, /^summarise these\n\nAttached file saved on your computer at `\/home\/user\/uploads\/notes\.txt` \(notes\.txt, 2\d B\)\./);
  assert.match(sentMessage.content, /`\/home\/user\/uploads\/report__1_\.pdf` \(report \(1\)\.pdf, \d+ B\)/);
  assert.match(sentMessage.content, /`\/home\/user\/uploads\/photo\.png` \(photo\.png, \d+ B\)\. Use `read_file` or `run_command` to inspect it\.$/);
  assert.equal(sentMessage.images?.length, 1, 'the model sees the image');
  assert.match(sentMessage.images[0], /^data:image\/jpeg;base64,/);
  const checks = seen.moderation.slice(checksBefore);
  assert.match(checks[0].text, /^summarise these\n\nnotes\.txt\nmeeting at 10 — café\n\nreport \(1\)\.pdf\n\nphoto\.png$/);
  assert.equal(checks[0].splitAt, 'summarise these'.length);
  assert.equal(checks[1].images.length, 1, 'the image is checked too');
  assert.equal((await bubbles.allInnerTexts()).at(-1), 'summarise these\n\n[Attached: notes.txt, report (1).pdf, photo.png]');
  assert.equal(await chips.count(), 0, 'the files went with the message');

  // The next message does not send the image again.
  await send('thanks');
  await finished();
  assert.equal(seen.chat.at(-1).messages.some((m) => m.images), false);

  // 10. When an active computer is deleted while idle, the status updates
  // without a page refresh.
  await page.getByText('Computer running').waitFor({ timeout: 5000 });
  sandboxRunning = false;
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByText('Computer deleted').waitFor({ timeout: 5000 });
  sandboxRunning = true;

  // 11. On the home page, with the Agent selected, files of any kind can be
  // attached too, and go with the first message.
  await page.getByRole('button', { name: 'New chat' }).first().click();
  await page.getByRole('button', { name: 'New chat' }).last().click();
  await page.waitForTimeout(500);
  if (await page.getByRole('button', { name: 'Agent (its own computer)', exact: true }).count() === 0) {
    await page.goto(url);
  }
  await page.getByRole('button', { name: 'Agent (its own computer)', exact: true }).click();
  await page.locator('.hero-composer input[type="file"]').setInputFiles([picked[1], picked[2]]);
  await page.locator('.hero-composer button[aria-label="Remove photo.png"]').waitFor({ timeout: 10_000 });
  disk.clear();
  await page.locator('#prompt').fill('what are these?');
  await page.locator('#prompt').press('Enter');
  await finished();
  assert.equal(Buffer.compare(disk.get('/home/user/uploads/report__1_.pdf'), PDF), 0);
  assert.equal(Buffer.compare(disk.get('/home/user/uploads/photo.png'), PNG), 0);
  const first = seen.chat.at(-1).messages;
  assert.equal(first.length, 1, 'a new chat');
  assert.match(first[0].content, /^what are these\?\n\nAttached file saved[^]*report__1_\.pdf[^]*photo\.png/);
  assert.equal(first[0].images?.length, 1);
  assert.equal((await bubbles.allInnerTexts()).at(-1), 'what are these?\n\n[Attached: report (1).pdf, photo.png]');

  console.log('Agent workspace UI: all checks passed.');
} finally {
  await browser.close();
}

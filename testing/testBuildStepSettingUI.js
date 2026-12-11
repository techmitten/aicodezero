// Run against Vite: STEP_TEST_URL=http://127.0.0.1:5183 node testing/testBuildStepSettingUI.js
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const KEY = 'orion-build-step-limit';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('appblips-web-provider', JSON.stringify({ enabled: false, onboardingComplete: true }));
    localStorage.setItem('appblips-tour-home-v1', 'dismissed');
    localStorage.setItem('orion-legal-agreement', JSON.stringify({ terms: '2099-01-01', privacy: '2099-01-01', agreedAt: new Date().toISOString() }));
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(process.env.STEP_TEST_URL || 'http://127.0.0.1:5183');
  // Every launch opens on the welcome screen; returning users go straight home from it.
  await page.getByRole('button', { name: 'Let’s Go', exact: true }).click();
  const openAISettings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'AI', exact: true }).click();
  };
  const saved = () => page.evaluate((key) => localStorage.getItem(key), KEY);
  const loaded = () => page.evaluate(async () => (await import('/src/lib/config.js')).loadBuildStepLimit());
  const noLimit = page.getByRole('button', { name: 'No limit', exact: true });

  await openAISettings();
  const steps = page.getByRole('spinbutton', { name: 'AI steps per build', exact: true });
  // No limit by default.
  assert.equal(await steps.inputValue(), '');
  assert.equal(await steps.getAttribute('placeholder'), 'No limit');
  assert.equal(await noLimit.count(), 0);
  assert.equal(await loaded(), null);

  await steps.fill('12');
  assert.equal(await saved(), '12');
  assert.equal(await loaded(), 12);
  await noLimit.waitFor();

  // Invalid values are refused and keep the last saved limit.
  for (const bad of ['0', '-3', '2.5']) {
    await steps.fill(bad);
    assert.equal(await steps.getAttribute('aria-invalid'), 'true', bad);
    await page.getByRole('alert').filter({ hasText: 'Not saved.' }).waitFor();
    assert.equal(await saved(), '12', bad);
  }
  await steps.fill('30');
  assert.equal(await steps.getAttribute('aria-invalid'), 'false');
  assert.equal(await page.getByRole('alert').filter({ hasText: 'Not saved.' }).count(), 0);

  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await openAISettings();
  assert.equal(await steps.inputValue(), '30');
  assert.equal(await loaded(), 30);

  // "No limit" clears the field and the saved value.
  await noLimit.click();
  assert.equal(await steps.inputValue(), '');
  assert.equal(await saved(), null);
  assert.equal(await noLimit.count(), 0);

  // Emptying the field by hand also means no limit.
  await steps.fill('5');
  await steps.fill('');
  assert.equal(await saved(), null);

  await page.reload();
  await openAISettings();
  assert.equal(await steps.inputValue(), '');
  assert.equal(await loaded(), null);
  assert.deepEqual(errors, []);
  console.log('AI steps per build: no limit by default, saving, validation, persistence, and clearing passed.');
} finally {
  await browser.close();
}

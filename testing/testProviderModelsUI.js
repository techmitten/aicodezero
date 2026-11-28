// Run against Vite: MODEL_TEST_URL=http://127.0.0.1:5182 node testing/testProviderModelsUI.js
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('appblips-web-provider', JSON.stringify({ enabled: false, onboardingComplete: true }));
    localStorage.setItem('appblips-tour-home-v1', 'dismissed');
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let failure = false;
  // Models are listed by AppBlips' server (it holds the saved key), so its
  // answer is what's faked here.
  await page.route(/\/api\/provider\/models$/, async (route) => {
    await route.fulfill(failure
      ? { status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'The provider could not load models (HTTP 503).' }) }
      : { status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 'test-coder', label: 'Test Coding Model' }]) });
  });
  await page.goto(process.env.MODEL_TEST_URL || 'http://127.0.0.1:5182');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'API', exact: true }).click();
  const provider = page.locator('select:has(option[value="openrouter"])');
  for (const id of ['openrouter', 'anthropic', 'openai', 'gemini', 'deepseek']) {
    await provider.selectOption(id);
    if (['openai', 'gemini', 'deepseek'].includes(id)) {
      await page.getByText('Enter your API key to load models, or enter a model ID manually.', { exact: true }).waitFor();
      await page.locator('input[type="password"]').fill('test-key');
    }
    await page.getByRole('button', { name: 'Refresh models', exact: true }).waitFor();
    await page.waitForFunction(() => ![...document.querySelectorAll('button')].find((button) => button.textContent === 'Refresh models')?.disabled);
    await page.getByRole('combobox').filter({ hasNot: page.locator('option') }).click();
    await page.getByRole('option', { name: /Test Coding Model/ }).click();
    assert.equal(await page.locator('.model-combobox input').inputValue(), 'Test Coding Model');
  }
  failure = true;
  await page.getByRole('button', { name: 'Refresh models', exact: true }).click();
  await page.getByText(/HTTP 503/).waitFor();
  await page.locator('.model-combobox input').fill('custom-coder');
  await page.locator('.model-combobox input').press('Enter');
  assert.equal(await page.locator('.model-combobox input').inputValue(), 'custom-coder');
  assert.deepEqual(errors, []);
  const onboarding = await browser.newPage();
  await onboarding.route(/\/api\/provider\/models$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 'onboarding-coder', label: 'Onboarding Model' }]) }));
  await onboarding.goto(process.env.MODEL_TEST_URL || 'http://127.0.0.1:5182');
  await onboarding.getByRole('textbox', { name: 'Your name' }).fill('Tester');
  // Name slide, then avatar slide; the AI setup slide comes next.
  for (let step = 0; step < 2; step++) await onboarding.getByRole('button', { name: 'Continue', exact: true }).click();
  await onboarding.getByRole('combobox', { name: 'AI provider' }).click();
  await onboarding.getByRole('option', { name: 'Gemini' }).click();
  await onboarding.locator('input[type="password"]').fill('test-key');
  await onboarding.locator('.model-combobox input').click();
  await onboarding.getByRole('option', { name: /Onboarding Model/ }).click();
  await onboarding.getByRole('button', { name: 'Start building', exact: true }).click();
  await onboarding.locator('.desktop-onboarding').waitFor({ state: 'detached' });
  const saved = await onboarding.evaluate(() => JSON.parse(localStorage.getItem('appblips-web-provider')));
  assert.equal(saved.id, 'gemini');
  assert.equal(saved.model, 'onboarding-coder');
  // The key went to the server, not into the browser's storage.
  assert.equal(saved.apiKey, undefined);
  assert.equal((await onboarding.evaluate(() => fetch('/api/provider').then((r) => r.json()))).hasKey, true);
  console.log('All six provider pickers, manual fallback, and onboarding selection passed.');
} finally { await browser.close(); }

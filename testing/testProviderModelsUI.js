// Run against Vite: MODEL_TEST_URL=http://127.0.0.1:5182 node testing/testProviderModelsUI.js
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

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
  let failure = false;
  // The browser version lists models inside the page, straight from each
  // provider's own /models endpoint (lib/browserDirect.js), so those
  // endpoints are what's faked here. Anthropic's SDK reads display_name;
  // the OpenAI-compatible catalogs read name.
  const fakeModels = (models) => async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const anthropic = new URL(route.request().url()).hostname === 'api.anthropic.com';
    await route.fulfill(failure
      ? { status: 503, headers: cors, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Service unavailable' } }) }
      : { status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({
        data: models.map(({ id, label }) => (anthropic ? { type: 'model', id, display_name: label } : { id, name: label })),
        ...(anthropic ? { has_more: false, first_id: models[0].id, last_id: models.at(-1).id } : {}),
      }) });
  };
  const PROVIDER_MODELS = /^https:\/\/(openrouter\.ai\/api\/v1|api\.anthropic\.com\/v1|api\.openai\.com\/v1|generativelanguage\.googleapis\.com\/v1beta\/openai|api\.x\.ai\/v1|api\.deepseek\.com)\/models(\?.*)?$/;
  await page.route(PROVIDER_MODELS, fakeModels([{ id: 'test-coder', label: 'Test Coding Model' }]));
  await page.goto(process.env.MODEL_TEST_URL || 'http://127.0.0.1:5182');
  // Every launch opens on the welcome screen; returning users go straight home from it.
  await page.getByRole('button', { name: 'Get started', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  // The provider panel is at the top of Settings → AI (API tab merged in 4ab2a4e).
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  const modelInput = page.locator('.model-combobox input');
  for (const id of ['OpenRouter', 'Anthropic', 'OpenAI', 'Gemini', 'xAI', 'DeepSeek']) {
    await page.getByRole('combobox', { name: 'Provider', exact: true }).click();
    await page.getByRole('listbox', { name: 'Provider' }).getByRole('option', { name: id }).click();
    // Only OpenRouter has a public catalog; the others need a key first.
    if (id !== 'OpenRouter') {
      await page.getByText('Enter your API key to load models, or enter a model ID manually.', { exact: true }).waitFor();
      await page.locator('input[type="password"]').fill('test-key');
    }
    await page.getByRole('button', { name: 'Refresh models', exact: true }).waitFor();
    await page.waitForFunction(() => ![...document.querySelectorAll('button')].find((button) => button.textContent === 'Refresh models')?.disabled);
    await modelInput.click();
    await page.getByRole('option', { name: /Test Coding Model/ }).click();
    assert.equal(await modelInput.inputValue(), 'Test Coding Model');
  }
  failure = true;
  await page.getByRole('button', { name: 'Refresh models', exact: true }).click();
  await page.getByText(/HTTP 503/).waitFor();
  await page.locator('.model-combobox input').fill('custom-coder');
  await page.locator('.model-combobox input').press('Enter');
  assert.equal(await page.locator('.model-combobox input').inputValue(), 'custom-coder');
  assert.deepEqual(errors, []);
  failure = false;
  const onboarding = await browser.newPage();
  await onboarding.route(PROVIDER_MODELS, fakeModels([{ id: 'onboarding-coder', label: 'Onboarding Model' }]));
  await onboarding.goto(process.env.MODEL_TEST_URL || 'http://127.0.0.1:5182');
  // Welcome and Terms slides (232b0ae, 9c4d837), then name and avatar, then
  // the browser storage slide (web only, 9c4d837); the AI setup slide comes next.
  await onboarding.getByRole('button', { name: 'Get started', exact: true }).click();
  await onboarding.getByRole('button', { name: 'I agree', exact: true }).click();
  await onboarding.getByRole('textbox', { name: 'Your name' }).fill('Tester');
  for (let step = 0; step < 2; step++) await onboarding.getByRole('button', { name: 'Continue', exact: true }).click();
  await onboarding.getByRole('button', { name: 'I understand', exact: true }).click();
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
  // The key is kept apart by /api/provider (answered inside the page by
  // browserKeys.js), never in the provider settings record.
  assert.equal(saved.apiKey, undefined);
  assert.equal((await onboarding.evaluate(() => fetch('/api/provider').then((r) => r.json()))).hasKey, true);
  console.log('All six provider pickers, manual fallback, and onboarding selection passed.');
} finally { await browser.close(); }

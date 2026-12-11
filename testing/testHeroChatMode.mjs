// Run against Vite: HERO_TEST_URL=http://127.0.0.1:5189 node testing/testHeroChatMode.mjs
import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch();
try {
  for (const width of [1440, 414, 320]) {
    const mobile = width < 1024;
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: mobile });
    await page.addInitScript(() => {
      if (window !== window.top) return;
      localStorage.setItem('appblips-web-provider', JSON.stringify({ enabled: false, onboardingComplete: true }));
      localStorage.setItem('appblips-tour-home-v1', 'dismissed');
      localStorage.setItem('appblips-tour-v2', 'dismissed');
      localStorage.setItem('orion-splash-screen', 'false');
      localStorage.setItem('orion-build-pane-collapsed', 'true');
      localStorage.setItem('orion-legal-agreement', JSON.stringify({ terms: '2099-01-01', privacy: '2099-01-01', agreedAt: new Date().toISOString() }));
    });
    await page.route('**/api/moderation', (route) => route.fulfill({ json: { allowed: true } }));
    await page.route('**/api/web/status', (route) => route.fulfill({ json: { available: true, provider: 'deepseek' } }));
    const question = 'What belongs on a homepage?';
    const answer = 'Start with a clear headline.';
    const askRequests = [];
    await page.route('**/api/chat', (route) => {
      const { ask, messages, stream } = route.request().postDataJSON();
      const system = messages[0].content;
      let content;
      if (system.startsWith('You check requests sent to AppBlips')) content = 'ALLOW';
      else if (system.startsWith('You choose the best studio')) content = 'website';
      else if (ask) {
        askRequests.push(messages.at(-1).content);
        content = answer;
      } else return route.fulfill({ status: 400 });
      return stream
        ? route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n` })
        : route.fulfill({ json: { choices: [{ message: { content } }] } });
    });

    await page.goto(process.env.HERO_TEST_URL || 'http://127.0.0.1:5189');
    await page.getByRole('button', { name: 'Let’s Go', exact: true }).click();
    const hero = page.locator('.hero-composer');
    const prompt = hero.locator('#prompt');
    const build = hero.getByRole('radio', { name: 'Build' });
    const ask = hero.getByRole('radio', { name: 'Ask' });
    await expect(build).toBeChecked();
    if (mobile) {
      await expect(hero.locator('.prompt-web-search')).toBeVisible();
      const toolbarButtons = [
        hero.getByRole('button', { name: 'Attach an image from your device' }),
        hero.locator('.prompt-web-search'),
        hero.locator('.hero-studio-cycle'),
        hero.getByRole('button', { name: 'Start voice input' }),
        hero.locator('.prompt-input-send'),
      ];
      const bounds = await Promise.all(toolbarButtons.map((button) => button.boundingBox()));
      const footer = await hero.locator('.prompt-input-footer').boundingBox();
      const mode = await hero.getByRole('radiogroup', { name: 'Message mode' }).boundingBox();
      expect(mode.y + mode.height).toBeLessThan(bounds[0].y);
      for (let i = 0; i < bounds.length; i++) {
        const button = bounds[i];
        expect(button.width).toBeGreaterThanOrEqual(44);
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(button.y + button.height / 2).toBeCloseTo(bounds[0].y + bounds[0].height / 2, 0);
        expect(button.x).toBeGreaterThanOrEqual(i === 0 ? footer.x : bounds[i - 1].x + bounds[i - 1].width);
        expect(button.x + button.width).toBeLessThanOrEqual(footer.x + footer.width);
      }
    }
    await prompt.fill(question);
    await ask.click();
    await expect(page.getByRole('heading', { name: 'Ask anything' })).toBeVisible();
    await ask.press('ArrowLeft');
    await expect(build).toBeFocused();
    await expect(hero.getByRole('button', { name: 'Build Project', exact: true })).toBeEnabled();
    await build.press('ArrowRight');
    await expect(ask).toBeChecked();
    if (!mobile) await hero.getByRole('button', { name: 'Website studio', exact: true }).click();
    await expect(prompt).toHaveValue(question);
    await expect(prompt).toHaveAttribute('placeholder', 'Ask a question…');
    await expect(ask).toBeInViewport({ ratio: 1 });
    if (mobile) await hero.getByRole('button', { name: 'Send', exact: true }).tap();
    else await prompt.press('Enter');
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    expect(askRequests).toEqual([question]);
    await expect(page.locator('.build-panel').getByRole('radio', { name: 'Ask' })).toBeChecked();
    await page.close();
  }
  console.log('Hero Build/Ask switching and first Ask replies passed on desktop and mobile.');
} finally {
  await browser.close();
}

// Start Vite with GOOGLE_CLIENT_ID=onboarding-test.apps.googleusercontent.com npm run dev
// Run with node testing/driveOnboarding.mjs (override the dev URL with DRIVE_TEST_URL).
import { chromium, expect } from '@playwright/test';

const url = process.env.DRIVE_TEST_URL || 'http://127.0.0.1:5175';
const browser = await chromium.launch();

try {
  for (const fromWarning of [true, false]) {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    let releaseSync;
    const holdSync = new Promise((resolve) => { releaseSync = resolve; });

    try {
      await page.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({
        contentType: 'application/javascript',
        body: `window.google = { accounts: { oauth2: {
          initTokenClient: () => ({
            requestAccessToken() {
              queueMicrotask(() => this.callback({ access_token: 'test-token', expires_in: 3600 }));
            },
          }),
          hasGrantedAllScopes: () => true,
          revoke: (_token, callback) => queueMicrotask(callback),
        } } };`,
      }));
      await page.route('https://www.googleapis.com/drive/v3/**', async (route) => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.pathname.endsWith('/about')) {
          await route.fulfill({ json: { user: { emailAddress: 'onboarding@example.com' } } });
          return;
        }
        await holdSync;
        const query = requestUrl.searchParams.get('q') || '';
        const files = query.includes("value='root'") ? [{ id: 'root' }]
          : query.includes("value='blobs'") ? [{ id: 'blobs' }] : [];
        await route.fulfill({ json: { files } });
      });

      await page.goto(url);
      await page.getByRole('button', { name: 'Get started', exact: true }).click();
      await page.getByRole('button', { name: 'I agree', exact: true }).click();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      const driveDialog = page.getByRole('dialog', { name: 'Back up projects to Google Drive' });
      const warning = page.getByRole('alertdialog', { name: 'Continue without Google Drive?' });
      if (fromWarning) await driveDialog.getByRole('button', { name: 'Not now', exact: true }).click();

      await Promise.all([
        page.waitForRequest('https://www.googleapis.com/drive/v3/files?**', { timeout: 10000 }),
        (fromWarning ? warning : driveDialog).getByRole('button', { name: 'Connect Google Drive', exact: true }).click({ timeout: 10000 }),
      ]);
      await expect(page.getByRole('heading', { name: 'Choose the AI that builds with you.' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Continue without Google Drive?' })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Google Drive is connected' })).toHaveCount(0);

      releaseSync();
      await expect.poll(() => page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('aicodezero-drive-sync') || 'null');
        return Boolean(state?.enabled && state.lastSyncedAt);
      })).toBe(true);

      await page.getByRole('button', { name: 'Back', exact: true }).click();
      const connectedDialog = page.getByRole('dialog', { name: 'Google Drive is connected' });
      await connectedDialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
      await expect(driveDialog.getByRole('button', { name: 'Connect Google Drive', exact: true })).toBeEnabled();
      await expect.poll(() => page.evaluate(() => (
        localStorage.getItem('aicodezero-drive-sync') === null && localStorage.getItem('aicodezero-drive-token') === null
      ))).toBe(true);
      await driveDialog.getByRole('button', { name: 'Not now', exact: true }).click();
      await warning.getByRole('button', { name: 'Continue without', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Choose the AI that builds with you.' })).toBeVisible();
    } finally {
      releaseSync();
      await page.close();
    }
  }
  console.log('Both onboarding paths advance during the first sync and allow disconnecting.');
} finally {
  await browser.close();
}

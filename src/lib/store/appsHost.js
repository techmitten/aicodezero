// The apps domain the page uses. `npm run dev` serves the App Store's apps on
// this computer (scripts/storePreview.js, started by vite.config.js), pending
// ones included, so the store works before anything is deployed. Every build
// uses the real apps Worker.
import { APPS_DOMAIN, PREVIEW_APPS_DOMAIN, appUrl, catalogUrl, mediaUrl } from './catalog.js';

export const PAGE_APPS_DOMAIN = import.meta.env.DEV ? PREVIEW_APPS_DOMAIN : APPS_DOMAIN;

export const storeAppUrl = (slug) => appUrl(slug, PAGE_APPS_DOMAIN);
export const storeMediaUrl = (slug, file) => mediaUrl(slug, file, PAGE_APPS_DOMAIN);
export const STORE_CATALOG_URL = catalogUrl(PAGE_APPS_DOMAIN);

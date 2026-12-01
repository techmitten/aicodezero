// "Install" in the App Store. Each app lives on its own origin as a PWA
// (apps-worker/index.js), and a page can't install another site's app
// itself, so Install opens the app's website with ?install=1. There, the
// app's install dialog appears and its Install button asks the browser to
// install it natively. The desktop and Android apps hand new windows to the
// system browser.
import { storeAppUrl } from './appsHost.js';

export const installPageUrl = (slug) => `${storeAppUrl(slug)}?install=1`;

// -> 'opened'
export async function installApp(entry) {
  window.open(installPageUrl(entry.slug), '_blank', 'noopener,noreferrer');
  return 'opened';
}

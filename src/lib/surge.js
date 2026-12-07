// Publish to Surge (PublishDialog): the page side of /api/surge
// (electron/server/surgeApi.js). The same fetch works in every host: the
// desktop app answers it in-process, server.js and the Vite dev server over
// HTTP. The Surge token never reaches the page; only the account email does.
import { safeStorage } from './config.js';
import { slugifyName } from './helpers.js';

export { MAX_HOST_LENGTH, SURGE_A_RECORD, SURGE_CNAME_TARGET, SURGE_SUFFIX, dnsRecordFor, dnsRecordsFor, isCustomHost, latestPreviewUrl, normalizeSiteHost, siteHost, siteUrl } from './siteAddress.js';
const DOMAINS_KEY = 'orion-surge-domains';

async function call(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return { error: 'Couldn’t reach AI Code Zero’s publishing service. Try again.' };
  }
  try {
    return await response.json();
  } catch {
    return { error: `Publishing failed (error ${response.status}).` };
  }
}

export const surgeStatus = () => call('/api/surge');
export const surgeLogin = (email, password) => call('/api/surge/login', { method: 'POST', body: { email, password } });
export const surgeSignOut = () => call('/api/surge', { method: 'DELETE' });
export const surgePublish = (domain, files, images, extras, password, assets) => call('/api/surge/publish', {
  method: 'POST',
  body: {
    domain,
    files,
    ...(images ? { images } : {}),
    ...(extras ? { extras } : {}),
    ...(password ? { password } : {}),
    ...(assets ? { assets } : {}),
  },
});
export const surgeUnpublish = (domain) => call('/api/surge/unpublish', { method: 'POST', body: { domain } });
// Where a custom domain stands: its DNS, Surge's own state, its certificate
// and whether it answers over HTTPS (see domainStatus in surgeApi.js).
// Read-only, so CustomDomainStatus polls it.
export const surgeDomainStatus = (domain) => call('/api/surge/domain', { method: 'POST', body: { domain } });
// Asks Surge for the custom domain's HTTPS certificate (see encrypt in
// surgeApi.js). Surge gets one by itself; this is the nudge for when it's
// stuck, rationed by loadCertState / saveCertState below.
export const surgeEncrypt = (domain) => call('/api/surge/encrypt', { method: 'POST', body: { domain } });
// Resends the Surge account's email verification link (see verify in
// surgeApi.js). A new account's domains are held until it's verified.
export const surgeVerifyEmail = () => call('/api/surge/verify', { method: 'POST', body: {} });

// "My Bakery Site" -> "my-bakery-site-x7k2": a random tail makes it unlikely
// that someone else on Surge already has the address.
export function suggestSurgeName(projectName) {
  const base = (slugifyName(projectName) || 'my-site').slice(0, 30).replace(/-+$/, '');
  const tail = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `${base}-${tail}`;
}

// The address each project was last published to, so publishing again
// updates the same site: a surge.sh name without .surge.sh, or a custom
// domain in full (see siteHost in siteAddress.js).
const loadDomains = () => {
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(DOMAINS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const loadPublishedName = (projectId) => {
  const name = projectId ? loadDomains()[projectId] : '';
  return typeof name === 'string' ? name : '';
};

// An empty name forgets the address (after Unpublish).
export const savePublishedName = (projectId, name) => {
  if (!projectId) return;
  const domains = { ...loadDomains(), [projectId]: name };
  if (!name) delete domains[projectId];
  try {
    safeStorage('local')?.setItem(DOMAINS_KEY, JSON.stringify(domains));
  } catch { /* storage blocked: the next publish suggests a name again */ }
};

// The site icon chosen for each project (a small PNG data URL, see
// favicon.js), so Update site keeps it.
const FAVICONS_KEY = 'orion-surge-favicons';

const loadFavicons = () => {
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(FAVICONS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const loadFavicon = (projectId) => {
  const icon = projectId ? loadFavicons()[projectId] : '';
  return typeof icon === 'string' ? icon : '';
};

// An empty icon forgets it. Returns false when storage refused it (full or
// blocked), so the dialog can say the icon won't be remembered.
export const saveFavicon = (projectId, icon) => {
  if (!projectId) return true;
  const icons = { ...loadFavicons(), [projectId]: icon };
  if (!icon) delete icons[projectId];
  try {
    safeStorage('local')?.setItem(FAVICONS_KEY, JSON.stringify(icons));
    return true;
  } catch {
    return false;
  }
};

// Whether search engines may list a project's published site. On by default.
// Both choices are stored. A site published while the box was off by default
// has nothing stored and stays unlisted, so updating it doesn't start crawling.
const SEARCHABLE_KEY = 'orion-surge-searchable';

const loadSearchableMap = () => {
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(SEARCHABLE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const loadSearchable = (projectId) => {
  if (!projectId) return true;
  const stored = loadSearchableMap()[projectId];
  return typeof stored === 'boolean' ? stored : !loadPublishedName(projectId);
};

export const saveSearchable = (projectId, allowed) => {
  if (!projectId) return;
  const map = { ...loadSearchableMap(), [projectId]: allowed === true };
  try {
    safeStorage('local')?.setItem(SEARCHABLE_KEY, JSON.stringify(map));
  } catch { /* not remembered: the box starts at its default next time */ }
};

// Whether a project's published site is password protected (see
// passwordGate.js). Only that fact is remembered, never the password: Update
// site asks for it again.
const PROTECTED_KEY = 'orion-surge-protected';

const loadProtectedMap = () => {
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(PROTECTED_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const loadProtected = (projectId) => (projectId ? loadProtectedMap()[projectId] === true : false);

export const saveProtected = (projectId, on) => {
  if (!projectId) return;
  const map = { ...loadProtectedMap(), [projectId]: on };
  if (!on) delete map[projectId];
  try {
    safeStorage('local')?.setItem(PROTECTED_KEY, JSON.stringify(map));
  } catch { /* not remembered: the box starts unticked next time */ }
};

// Whether a project's published site prompts visitors to install as a PWA.
const PWA_KEY = 'orion-surge-pwa';

const loadPwaMap = () => {
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(PWA_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const loadPwa = (projectId) => (projectId ? loadPwaMap()[projectId] === true : false);

export const savePwa = (projectId, enabled) => {
  if (!projectId) return;
  const map = { ...loadPwaMap(), [projectId]: enabled };
  if (!enabled) delete map[projectId];
  try {
    safeStorage('local')?.setItem(PWA_KEY, JSON.stringify(map));
  } catch { /* not remembered */ }
};

// Whether a project's published site includes the "Remix on AI Code Zero"
// widget and remix manifest. Enabled by default.
const REMIX_KEY = 'orion-surge-remix';

const loadRemixMap = () => {
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(REMIX_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const loadRemix = (projectId) => {
  if (!projectId) return true;
  const stored = loadRemixMap()[projectId];
  return typeof stored === 'boolean' ? stored : true;
};

export const saveRemix = (projectId, enabled) => {
  if (!projectId) return;
  const map = { ...loadRemixMap(), [projectId]: enabled === true };
  try {
    safeStorage('local')?.setItem(REMIX_KEY, JSON.stringify(map));
  } catch { /* not remembered: defaults to on next time */ }
};

// Per custom domain, what the Publish window remembers about getting its
// certificate, so closing and reopening it doesn't start over:
//   connectedAt    when its DNS was first seen pointing at Surge
//   lastRequestAt  when AI Code Zero last asked Surge for a certificate
//   retryAt        until when Let's Encrypt refuses (its rate limits)
const CERT_KEY = 'orion-surge-cert';

const loadCertMap = () => {
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(CERT_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const loadCertState = (host) => {
  const entry = host ? loadCertMap()[host] : null;
  const number = (value) => (Number.isFinite(value) ? value : 0);
  return {
    connectedAt: number(entry?.connectedAt),
    lastRequestAt: number(entry?.lastRequestAt),
    retryAt: number(entry?.retryAt),
  };
};

// Merges `patch` in; `null` forgets the domain (once it's live).
export const saveCertState = (host, patch) => {
  if (!host) return;
  const map = loadCertMap();
  if (patch === null) delete map[host];
  else map[host] = { ...loadCertState(host), ...patch };
  try {
    safeStorage('local')?.setItem(CERT_KEY, JSON.stringify(map));
  } catch { /* not remembered: the window starts the wait over */ }
};

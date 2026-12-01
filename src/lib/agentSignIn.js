// Sign-in for the Agent studio (electron/server/agentAuth.js). The Agent runs
// on the hosted server's Pollinations key, so the server only answers
// signed-in users. Clerk and its sign-in screens (@clerk/clerk-js and
// @clerk/ui, in their own chunks) load only when someone uses the Agent.
// Sign-in is Google or GitHub only (set in the Clerk dashboard), in a popup,
// so the page and the prompt being typed stay as they are.
import { isDesktop } from './desktop.js';
import { logError } from './errorLog.js';

let configPromise = null;
let clerkPromise = null;
const listeners = new Set();

const LOAD_TIMEOUT_MS = 20_000;
export const SIGN_IN_UNAVAILABLE = 'The sign-in couldn’t load. Check your internet connection (or anything that blocks sign-in pages), then reload the page.';
const SIGNED_IN_HINT_KEY = 'aicodezero-agent-signed-in';

const setSignedInHint = (signedIn) => {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_HINT_KEY, '1');
    else localStorage.removeItem(SIGNED_IN_HINT_KEY);
  } catch { /* storage blocked */ }
};

const hasSignedInHint = () => {
  try {
    if (localStorage.getItem(SIGNED_IN_HINT_KEY) === '1') return true;
  } catch { /* storage blocked */ }
  try {
    return /(?:^|;\s*)__client_uat=[1-9]\d*/.test(document.cookie || '');
  } catch {
    return false;
  }
};

const notify = () => {
  for (const listener of listeners) listener();
};

export const onAgentSignInChange = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// { enabled, publishableKey } from the server, asked once per page load.
// Hosts without the Agent (desktop, Android, self-hosted servers) answer
// disabled, or not at all.
export const agentConfig = () => {
  if (isDesktop || (typeof window !== 'undefined' && window.Capacitor?.getPlatform?.() === 'android')) {
    return Promise.resolve({ enabled: false });
  }
  configPromise ??= fetch('/api/agent', { headers: { accept: 'application/json' } })
    .then((res) => (res.ok ? res.json() : { enabled: false }))
    .then((body) => (body?.enabled && body.publishableKey ? body : { enabled: false }))
    .catch(() => ({ enabled: false }));
  return configPromise;
};

// Centre Clerk's modal like the app's own dialogs.
const APPEARANCE = {
  elements: {
    modalBackdrop: { width: '100%', alignItems: 'center' },
    modalContent: { margin: 'auto' },
  },
};

const signInOptions = () => ({
  oauthFlow: 'popup',
  oidcPrompt: 'select_account',
  fallbackRedirectUrl: window.location.href,
  signInFallbackRedirectUrl: window.location.href,
  signUpFallbackRedirectUrl: window.location.href,
});

// The loaded Clerk instance. Rejects with SIGN_IN_UNAVAILABLE if it can't load.
const loadClerk = async () => {
  const config = await agentConfig();
  if (!config.enabled) throw new Error('The Agent is not available here.');
  clerkPromise ??= (async () => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Clerk did not load in time')), LOAD_TIMEOUT_MS);
    });
    try {
      const clerk = await Promise.race([timeout, (async () => {
        const [{ Clerk }, { ui }] = await Promise.all([import('@clerk/clerk-js'), import('@clerk/ui')]);
        const instance = new Clerk(config.publishableKey);
        // Without a router, Clerk's after-sign-in "navigation" would reload
        // the page and lose the chat; only follow OAuth callback routes.
        const navigate = (to, { windowNavigate } = {}) => {
          try {
            const target = new URL(to, window.location.href);
            if (target.origin !== window.location.origin || /__clerk_|sso-callback/.test(target.href)) {
              windowNavigate?.(to);
              return;
            }
          } catch { /* ignore */ }
          if (instance.isSignedIn) instance.closeSignIn?.();
        };
        await instance.load({
          ui,
          routerPush: navigate,
          routerReplace: navigate,
          appearance: APPEARANCE,
          localization: {
            signIn: { start: { subtitle: 'Sign in with Google or GitHub to use the Agent.' } },
            signUp: { start: { subtitle: 'Sign in with Google or GitHub to use the Agent.' } },
          },
        });
        return instance;
      })()]);
      clerk.addListener(({ session }) => {
        setSignedInHint(Boolean(session));
        if (session) clerk.closeSignIn?.();
        notify();
      });
      notify();
      return clerk;
    } catch (err) {
      clerkPromise = null;
      logError('Could not load the Agent sign-in', err);
      throw new Error(SIGN_IN_UNAVAILABLE);
    } finally {
      clearTimeout(timer);
    }
  })();
  return clerkPromise;
};

// { signedIn, name, imageUrl } without loading Clerk for visitors who never
// signed in.
export const agentSignInState = async () => {
  const config = await agentConfig();
  if (!config.enabled || (!clerkPromise && !hasSignedInHint())) return { signedIn: false, name: '', imageUrl: '' };
  const clerk = await loadClerk();
  const user = clerk.user;
  const signedIn = Boolean(clerk.isSignedIn && user);
  setSignedInHint(signedIn);
  return {
    signedIn,
    name: user ? (user.fullName || user.username || user.primaryEmailAddress?.emailAddress || '') : '',
    imageUrl: user?.imageUrl || '',
  };
};

// True when signed in; otherwise opens the sign-in and returns false.
export const ensureAgentSignIn = async () => {
  const clerk = await loadClerk();
  if (clerk.isSignedIn && clerk.session) return true;
  // A sign-in made in the popup (or another tab) can be on the client
  // without being the active session yet; opening the sign-in then would
  // only bounce. Refresh and use it.
  try {
    await clerk.client?.reload?.();
    const active = clerk.client?.signedInSessions?.find?.((s) => s.status === 'active');
    if (active && clerk.session?.id !== active.id) await clerk.setActive({ session: active });
  } catch { /* fall through to the sign-in */ }
  if (clerk.isSignedIn && clerk.session) {
    setSignedInHint(true);
    notify();
    return true;
  }
  clerk.openSignIn(signInOptions());
  return false;
};

export const signOutOfAgent = async () => {
  if (!clerkPromise) return;
  const clerk = await clerkPromise;
  await clerk.signOut();
  setSignedInHint(false);
  notify();
};

// The Authorization header for /api/agent requests, or {}.
export const agentAuthHeaders = async () => {
  try {
    const clerk = await loadClerk();
    const token = clerk.session ? await clerk.session.getToken() : null;
    return token ? { authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
};

// Google Drive sign-in (auth.js) opens Google's consent page in a popup that
// comes back to the app's root, with ?code=…&state=… (or ?error=…). That
// popup is cut off from the page that opened it (Google's pages set
// Cross-Origin-Opener-Policy), so it hands the answer over a same-origin
// BroadcastChannel and closes, without starting the app.
// No imports: main.jsx calls this before anything else runs.

export const AUTH_RETURN_CHANNEL = 'aicodezero-google-auth';
export const AUTH_STATE_PREFIX = 'aczdrive.';

/** True when this page is that popup (the caller then starts nothing). */
export function handleGoogleAuthReturn() {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const state = params.get('state') || '';
  if (!state.startsWith(AUTH_STATE_PREFIX) || !(params.has('code') || params.has('error'))) return false;
  const channel = new BroadcastChannel(AUTH_RETURN_CHANNEL);
  channel.postMessage({
    state,
    code: params.get('code') || '',
    error: params.get('error') || '',
    scope: params.get('scope') || '',
  });
  channel.close();
  // Keep the code out of history in case the window can't close itself.
  window.history.replaceState(null, '', '/');
  document.body.textContent = 'Signed in to Google. You can close this window.';
  window.close();
  return true;
}

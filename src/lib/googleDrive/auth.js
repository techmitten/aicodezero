import { safeStorage } from '../config.js';
import { logWarn } from '../errorLog.js';
import { DRIVE_CLIENT_ID } from './config.js';
import { DriveAuthRequired } from './errors.js';
import { AUTH_RETURN_CHANNEL, AUTH_STATE_PREFIX } from './authReturn.js';

// Google sign-in for Drive sync, with Google Identity Services. drive.file
// only reaches files AppBlips created, not the rest of the user's Drive.
//
// Where the server has the OAuth client's secret (GOOGLE_CLIENT_SECRET,
// electron/server/googleTokenApi.js), sign-in uses the authorization-code
// flow: a popup on Google's consent page (access_type=offline,
// prompt=consent, so every browser gets its own refresh token) comes back to
// the app's root with a code (authReturn.js), /api/google/token swaps it for
// an access token and a refresh token, and the refresh token (kept in this browser's
// localStorage) gets new access tokens without a popup. Sync then stays
// connected across restarts until the user disconnects or revokes access.
//
// Without the secret (a self-hosted server that didn't set it) it falls back
// to the token flow: an access token for about an hour and no refresh token.
// A new one needs a popup, which browsers only allow from a click, so an
// expired token pauses sync (DriveAuthRequired) until the user clicks
// Reconnect. Either way the access token is kept until it expires so a
// reload doesn't ask again.

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const TOKEN_KEY = 'aicodezero-drive-token';
const REFRESH_KEY = 'aicodezero-drive-refresh';
const TOKEN_API = '/api/google/token';
// Treat a token as expired a little early so a long upload doesn't outlive it.
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

let gisPromise = null;
let tokenClient = null;
let pendingRequest = null;
let pendingRefresh = null;
let refreshSupport = null;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve(window.google);
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = GIS_SRC;
      script.async = true;
      script.onload = () => (window.google?.accounts?.oauth2 ? resolve(window.google) : reject(new Error('Google sign-in did not load.')));
      script.onerror = () => {
        gisPromise = null;
        script.remove();
        reject(new Error('Could not load Google sign-in. Check your connection or any content blocker, then try again.'));
      };
      document.head.appendChild(script);
    });
  }
  return gisPromise;
}

const readToken = () => {
  try {
    const saved = JSON.parse(safeStorage('local')?.getItem(TOKEN_KEY) || 'null');
    if (saved && typeof saved.value === 'string' && Number(saved.expiresAt) > Date.now() + EXPIRY_MARGIN_MS) return saved;
  } catch { /* not JSON: treat as signed out */ }
  return null;
};

const writeKey = (key, value) => {
  try {
    if (value) safeStorage('local')?.setItem(key, value);
    else safeStorage('local')?.removeItem(key);
  } catch (err) {
    logWarn('Could not keep the Google Drive sign-in', err);
  }
};

const writeToken = (token) => writeKey(TOKEN_KEY, token ? JSON.stringify(token) : null);

const readRefreshToken = () => {
  try { return safeStorage('local')?.getItem(REFRESH_KEY) || ''; } catch { return ''; }
};

const writeRefreshToken = (value) => writeKey(REFRESH_KEY, value || null);

const saveAccessToken = (accessToken, expiresIn, source) => {
  const token = { value: accessToken, expiresAt: Date.now() + Number(expiresIn || 3600) * 1000, source };
  writeToken(token);
  return token.value;
};

async function postTokenApi(body) {
  const response = await fetch(TOKEN_API, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await response.json(); } catch { /* not JSON */ }
  if (!response.ok || typeof data?.accessToken !== 'string') {
    const err = new Error(data?.error || `Google sign-in failed (HTTP ${response.status}).`);
    err.reauth = Boolean(data?.reauth);
    throw err;
  }
  return data;
}

/**
 * Whether this server can keep the sign-in (has GOOGLE_CLIENT_SECRET).
 * Asked once per page load; driveSync.start (on app load) asks early so the
 * answer is ready before a click has to open the popup.
 */
export function driveRefreshSupported() {
  if (!refreshSupport) {
    refreshSupport = fetch(TOKEN_API, { headers: { accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => data?.refresh === true)
      .catch(() => {
        refreshSupport = null; // offline: ask again next time
        return false;
      });
  }
  return refreshSupport;
}

// A new access token from the saved refresh token, no popup. One at a time.
function refreshAccessToken(refreshToken) {
  pendingRefresh ||= postTokenApi({ refreshToken })
    .then((data) => saveAccessToken(data.accessToken, data.expiresIn, 'refresh'))
    .catch((err) => {
      if (!err.reauth) throw err; // Google or the network had a problem: try again later
      // Revoked or expired: only a new sign-in helps.
      if (readRefreshToken() === refreshToken) writeRefreshToken(null);
      throw new DriveAuthRequired();
    })
    .finally(() => { pendingRefresh = null; });
  return pendingRefresh;
}

/** The current access token, or DriveAuthRequired when the user must sign in again. */
export async function getDriveToken() {
  const token = readToken();
  if (token) return token.value;
  const refreshToken = readRefreshToken();
  if (refreshToken) return refreshAccessToken(refreshToken);
  throw new DriveAuthRequired();
}

/**
 * Forgets an access token Google rejected, so the next call gets a new one
 * (from the refresh token, or by asking the user to sign in).
 */
export const forgetDriveToken = () => writeToken(null);

const popupError = (err) => new Error(
  err?.type === 'popup_closed' ? 'The Google sign-in window was closed.'
    : err?.type === 'popup_failed_to_open' ? 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.'
      : 'Google sign-in failed.',
);

const scopeError = () => new Error('AppBlips needs permission to see and change the files it creates in your Drive. Tick that box in Google\'s window to sync.');

const deniedError = (error) => new Error(error === 'access_denied' ? 'Google Drive access was not allowed.' : `Google sign-in failed (${error}).`);

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
// The popup's opener link is cut once it reaches Google, so `popup.closed`
// can't tell "closed" from "still signing in". The user closing it brings
// focus back here: give a late answer this long to arrive first.
const CLOSED_GRACE_MS = 1500;
const POPUP_TIMEOUT_MS = 10 * 60 * 1000;

// Must match the client's registered redirect URI and what the server sends
// with the code.
const redirectUri = () => `${window.location.origin}/`;

function randomState() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return AUTH_STATE_PREFIX + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Opens Google's consent page and waits for the code from the popup.
function requestCode(hint) {
  if (typeof BroadcastChannel === 'undefined') return Promise.reject(new Error('This browser is too old for Google sign-in.'));
  const state = randomState();
  const params = new URLSearchParams({
    client_id: DRIVE_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: DRIVE_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  if (hint) params.set('login_hint', hint);
  const width = 500;
  const height = 640;
  const left = Math.max(0, (window.screenX || 0) + ((window.outerWidth || width) - width) / 2);
  const top = Math.max(0, (window.screenY || 0) + ((window.outerHeight || height) - height) / 2);
  const popup = window.open(`${AUTH_URL}?${params}`, 'aicodezero-google-auth', `popup,width=${width},height=${height},left=${left},top=${top}`);
  if (!popup) return Promise.reject(popupError({ type: 'popup_failed_to_open' }));

  return new Promise((resolve, reject) => {
    const channel = new BroadcastChannel(AUTH_RETURN_CHANNEL);
    let closedTimer = null;
    const finish = (fn, value) => {
      channel.close();
      clearInterval(poll);
      clearTimeout(timeout);
      clearTimeout(closedTimer);
      window.removeEventListener('focus', onFocus);
      fn(value);
    };
    channel.onmessage = ({ data }) => {
      if (data?.state !== state) return;
      if (data.error) finish(reject, deniedError(data.error));
      else if (!String(data.scope).split(' ').includes(DRIVE_SCOPE)) finish(reject, scopeError());
      else if (!data.code) finish(reject, new Error('Google sign-in failed.'));
      else finish(resolve, data.code);
    };
    const checkClosed = () => {
      if (closedTimer || !popup.closed || !document.hasFocus()) return;
      closedTimer = setTimeout(() => finish(reject, popupError({ type: 'popup_closed' })), CLOSED_GRACE_MS);
    };
    const onFocus = () => checkClosed();
    window.addEventListener('focus', onFocus);
    const poll = setInterval(checkClosed, 500);
    const timeout = setTimeout(() => finish(reject, new Error('Google sign-in took too long. Try again.')), POPUP_TIMEOUT_MS);
  });
}

// Code flow: a code from Google's consent page, swapped by the server for tokens.
async function requestWithCode(hint) {
  const code = await requestCode(hint);
  const data = await postTokenApi({ code, redirectUri: redirectUri() });
  if (data.refreshToken) writeRefreshToken(data.refreshToken);
  else logWarn('Google sign-in gave no refresh token; Drive sync will ask again when this one expires');
  return saveAccessToken(data.accessToken, data.expiresIn, 'code');
}

// Token flow: an access token for about an hour, nothing to refresh it with.
function requestWithToken(google, hint) {
  return new Promise((resolve, reject) => {
    tokenClient ||= google.accounts.oauth2.initTokenClient({ client_id: DRIVE_CLIENT_ID, scope: DRIVE_SCOPE, callback: () => {} });
    tokenClient.callback = (response) => {
      if (response?.error) reject(deniedError(response.error));
      else if (!google.accounts.oauth2.hasGrantedAllScopes(response, DRIVE_SCOPE)) reject(scopeError());
      else resolve(saveAccessToken(response.access_token, response.expires_in, 'popup'));
    };
    tokenClient.error_callback = (err) => reject(popupError(err));
    tokenClient.requestAccessToken({ prompt: '', ...(hint ? { login_hint: hint } : {}) });
  });
}

/**
 * Opens Google's sign-in popup. Must be called from a click. `hint` is the
 * email address the sync is connected to, so Google can preselect it.
 */
export async function requestDriveToken({ hint } = {}) {
  if (!DRIVE_CLIENT_ID) throw new Error('Google Drive is not set up on this server.');
  // A second click while the popup is open waits for the same answer.
  if (pendingRequest) return pendingRequest;
  pendingRequest = (async () => {
    if (await driveRefreshSupported()) return requestWithCode(hint);
    return requestWithToken(await loadGis(), hint);
  })().finally(() => { pendingRequest = null; });
  return pendingRequest;
}

/** Revokes the sign-in with Google (best effort) and forgets it. */
export async function revokeDriveToken() {
  const token = readToken();
  const refreshToken = readRefreshToken();
  writeToken(null);
  writeRefreshToken(null);
  // Revoking the refresh token withdraws the whole grant, access tokens included.
  const revocable = refreshToken || token?.value;
  if (!revocable) return;
  try {
    const google = await loadGis();
    await new Promise((resolve) => google.accounts.oauth2.revoke(revocable, resolve));
  } catch (err) {
    logWarn('Could not revoke the Google Drive sign-in', err);
  }
}

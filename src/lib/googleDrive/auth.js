import { safeStorage } from '../config.js';
import { logWarn } from '../errorLog.js';
import { DRIVE_CLIENT_ID } from './config.js';
import { DriveAuthRequired } from './errors.js';

// Google sign-in for Drive sync, entirely in the page with Google Identity
// Services' token model: no client secret, no server route, and the token
// never leaves this browser. drive.file only reaches files AI Code Zero
// created, not the rest of the user's Drive.
//
// GIS hands out access tokens for about an hour and no refresh token. A new
// one needs a popup, which browsers only allow from a click, so an expired
// token pauses sync (DriveAuthRequired) until the user clicks Reconnect.
// The token is kept in localStorage until it expires so a reload within the
// hour doesn't ask again.
//
// A visitor signed in to their AI Code Zero account with Google needs no
// popup at all: that one sign-in already allowed drive.file, and the server
// (/api/drive/token, electron/server/driveTokenApi.js) hands back a fresh
// Google token from Clerk whenever the old one runs out.

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const TOKEN_KEY = 'aicodezero-drive-token';
// Treat a token as expired a little early so a long upload doesn't outlive it.
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

let gisPromise = null;
let tokenClient = null;
let pendingRequest = null;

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

const writeToken = (token) => {
  try {
    if (token) safeStorage('local')?.setItem(TOKEN_KEY, JSON.stringify(token));
    else safeStorage('local')?.removeItem(TOKEN_KEY);
  } catch (err) {
    logWarn('Could not keep the Google Drive sign-in', err);
  }
};

// The account's session token getter (Clerk's getToken), set while the
// visitor is signed in with a Google sign-in that allowed drive.file
// (lib/store/auth.jsx). Only then is the server asked: the popup below must
// open straight from the click, so it can't wait on a request that fails.
let accountTokenGetter = null;
export const setDriveAccountTokenGetter = (getter) => {
  accountTokenGetter = typeof getter === 'function' ? getter : null;
};
export const hasDriveAccount = () => Boolean(accountTokenGetter);

/** Why the account couldn't give a Drive token: `code` is the server's. */
export class DriveAccountTokenError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'DriveAccountTokenError';
    this.code = code || '';
  }
}

/**
 * A Drive token from the signed-in account's Google sign-in, without a popup.
 * Throws DriveAccountTokenError (code `signed_out`, `no_google`,
 * `no_drive_scope`, `unconfigured`, …) when the account can't give one.
 */
export async function requestAccountDriveToken() {
  if (!accountTokenGetter) throw new DriveAccountTokenError('Not signed in to an AI Code Zero account.', 'signed_out');
  let session = '';
  try { session = await accountTokenGetter(); } catch { /* treated as signed out below */ }
  if (!session) throw new DriveAccountTokenError('Not signed in to an AI Code Zero account.', 'signed_out');
  let res;
  try {
    res = await fetch('/api/drive/token', { headers: { authorization: `Bearer ${session}` }, cache: 'no-store' });
  } catch {
    throw new DriveAccountTokenError('Could not reach the server. Check your connection and try again.', 'network');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body?.token !== 'string') {
    throw new DriveAccountTokenError(body?.error || `Could not get Google Drive access (${res.status}).`, body?.code || (res.status === 404 ? 'unconfigured' : ''));
  }
  const token = { value: body.token, expiresAt: Number(body.expiresAt) || Date.now() + 55 * 60 * 1000, source: 'account' };
  writeToken(token);
  return token.value;
}

/** The current access token, or DriveAuthRequired when the user must sign in again. */
export async function getDriveToken() {
  const token = readToken();
  if (token) return token.value;
  // Signed in with Google: a fresh token needs no click.
  if (accountTokenGetter) {
    try {
      return await requestAccountDriveToken();
    } catch (err) {
      logWarn('Could not renew Google Drive access through the account', err);
    }
  }
  throw new DriveAuthRequired();
}

/** Forgets a token Google rejected, so the next call asks for a new one. */
export const forgetDriveToken = () => writeToken(null);

/**
 * Opens Google's sign-in popup. Must be called from a click. `hint` is the
 * email address the sync is connected to, so Google can preselect it.
 */
export async function requestDriveToken({ hint } = {}) {
  // The account's Google sign-in first: no second Google window.
  if (accountTokenGetter) {
    try {
      return await requestAccountDriveToken();
    } catch (err) {
      if (!(err instanceof DriveAccountTokenError)) throw err;
    }
  }
  if (!DRIVE_CLIENT_ID) throw new Error('Google Drive is not set up on this server.');
  // A second click while the popup is open waits for the same answer.
  if (pendingRequest) return pendingRequest;
  pendingRequest = (async () => {
    const google = await loadGis();
    return new Promise((resolve, reject) => {
      const handle = (response) => {
        if (response?.error) {
          reject(new Error(response.error === 'access_denied' ? 'Google Drive access was not allowed.' : `Google sign-in failed (${response.error}).`));
          return;
        }
        if (!google.accounts.oauth2.hasGrantedAllScopes(response, DRIVE_SCOPE)) {
          reject(new Error('AI Code Zero needs permission to see and change the files it creates in your Drive. Tick that box in Google\'s window to sync.'));
          return;
        }
        const token = { value: response.access_token, expiresAt: Date.now() + Number(response.expires_in || 3600) * 1000, source: 'popup' };
        writeToken(token);
        resolve(token.value);
      };
      tokenClient ||= google.accounts.oauth2.initTokenClient({ client_id: DRIVE_CLIENT_ID, scope: DRIVE_SCOPE, callback: () => {} });
      tokenClient.callback = handle;
      tokenClient.error_callback = (err) => reject(new Error(
        err?.type === 'popup_closed' ? 'The Google sign-in window was closed.'
          : err?.type === 'popup_failed_to_open' ? 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.'
            : 'Google sign-in failed.',
      ));
      tokenClient.requestAccessToken({ prompt: '', ...(hint ? { login_hint: hint } : {}) });
    });
  })().finally(() => { pendingRequest = null; });
  return pendingRequest;
}

/** Revokes the token with Google (best effort) and forgets it. */
export async function revokeDriveToken() {
  const token = readToken();
  writeToken(null);
  // An account token belongs to the AI Code Zero sign-in; revoking it would
  // undo that sign-in's Google grant too.
  if (!token || token.source === 'account') return;
  try {
    const google = await loadGis();
    await new Promise((resolve) => google.accounts.oauth2.revoke(token.value, resolve));
  } catch (err) {
    logWarn('Could not revoke the Google Drive sign-in', err);
  }
}

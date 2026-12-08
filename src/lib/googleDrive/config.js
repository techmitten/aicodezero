/* global __GOOGLE_CLIENT_ID__ */
import { isDesktop, isAndroid, usesProjectStore } from '../desktop.js';

// Google Drive sync is a browser-version feature: the build needs an OAuth
// client ID (GOOGLE_CLIENT_ID, vite.config.js) whose "Authorized JavaScript
// origins" include the page's origin. The desktop and Android apps keep their
// projects on the device and never offer it.
export const DRIVE_CLIENT_ID = (typeof __GOOGLE_CLIENT_ID__ !== 'undefined' && __GOOGLE_CLIENT_ID__) || '';

export const driveSyncAvailable = () => Boolean(DRIVE_CLIENT_ID)
  && !isDesktop
  && !isAndroid
  && !(typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.())
  // It mirrors the IndexedDB project store; a browser that fell back to
  // localStorage has nothing for it to watch.
  && usesProjectStore();

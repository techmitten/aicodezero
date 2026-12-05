// Per-visitor hourly limits for the Cloudflare Worker: Unsplash searches paid
// with the server's key (unsplashApi.js) and moderation checks
// (moderationApi.js), each in its own Durable Object. A Worker's memory isn't shared
// between requests and doesn't last, so the counts live in one Durable Object
// (worker/unsplashLimitsObject.js), which keeps them in memory and saves each
// change to its storage, so a restart of the object doesn't reset them.
//
// Plain JavaScript over a storage object with the Durable Object storage API's
// list / put / delete, so testing/testWorkerUnsplashLimits.js can run it in Node.
import { DEFAULT_SEARCHES_PER_VISITOR_HOUR } from '../electron/server/unsplashApi.js';

const UNSPLASH = 'u:';
const HOUR_MS = 3_600_000;
const DELETE_BATCH = 128; // the most keys one storage.delete() takes

export function createUnsplashLimitsStore(storage, {
  now = Date.now,
  perHour = DEFAULT_SEARCHES_PER_VISITOR_HOUR,
  minIntervalMs = 0,
  prefix = UNSPLASH,
} = {}) {
  const counts = new Map(); // visitor -> { start, count, lastAt? }

  // Saved counts, read once per start of the object. Entries whose hour is
  // over are deleted.
  let loading = null;
  const load = () => {
    loading ??= (async () => {
      const saved = await storage.list();
      const stale = [];
      for (const [key, value] of saved) {
        if (!key.startsWith(prefix) || now() - Number(value?.start) >= HOUR_MS) stale.push(key);
        else counts.set(key.slice(prefix.length), value);
      }
      for (let i = 0; i < stale.length; i += DELETE_BATCH) await storage.delete(stale.slice(i, i + DELETE_BATCH));
    })().catch((err) => {
      loading = null;
      throw err;
    });
    return loading;
  };

  const check = async (visitor) => {
    if (!perHour && !minIntervalMs) return { allowed: true };
    await load();
    const id = visitor || 'unknown';
    const current = now();
    let entry = counts.get(id);
    if (!entry || current - entry.start >= HOUR_MS) entry = { start: current, count: 0, lastAt: 0 };
    if (minIntervalMs && entry.lastAt && current - entry.lastAt < minIntervalMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((minIntervalMs - (current - entry.lastAt)) / 1000));
      return { allowed: false, reason: 'cooldown', retryAfterSeconds };
    }
    if (perHour && entry.count >= perHour) {
      const retryAfterSeconds = Math.max(1, Math.ceil((HOUR_MS - (current - entry.start)) / 1000));
      return { allowed: false, reason: 'hourly', retryAfterSeconds };
    }
    entry.count += 1;
    entry.lastAt = current;
    counts.set(id, entry);
    await storage.put(`${prefix}${id}`, entry);
    return { allowed: true };
  };

  return {
    check,
    // Whether `visitor` may make another request this hour.
    async allow(visitor) {
      return (await check(visitor)).allowed;
    },
  };
}

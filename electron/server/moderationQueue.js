// Shared lightweight concurrency semaphore + RPM/TPM token bucket for OpenAI
// moderation calls. Keeps concurrent calls bounded (5–10 range, default 8) and
// paces requests at 85% of the configured RPM and TPM quotas. Runs inside the
// Cloudflare Durable Object (worker/moderationLimitsObject.js) across the whole
// site and in memory on Node servers (server.js, vite.config.js).

export const DEFAULT_MODERATION_CONCURRENCY = 8;
export const DEFAULT_MODERATION_RPM = 500;
export const DEFAULT_MODERATION_TPM = 20_000;
export const DEFAULT_MODERATION_CAPACITY_RATIO = 0.85;
export const DEFAULT_MODERATION_QUEUE_WAIT_MS = 15_000;
export const DEFAULT_MODERATION_LEASE_MS = 20_000;
const EST_TOKENS_PER_IMAGE = 1000;

export function getModerationQueueConfig(env = {}) {
  const positive = (raw, fallback) => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    maxConcurrent: Math.max(1, Math.min(20, Math.floor(positive(env?.OPENAI_MODERATION_CONCURRENCY, DEFAULT_MODERATION_CONCURRENCY)))),
    rpm: positive(env?.OPENAI_MODERATION_RPM, DEFAULT_MODERATION_RPM),
    tpm: positive(env?.OPENAI_MODERATION_TPM, DEFAULT_MODERATION_TPM),
  };
}

// Conservative OpenAI token estimate for an omni-moderation-latest `input`
// payload (strings, or multimodal `{ type: 'text' | 'image_url' }` items).
export function estimateModerationTokens(input) {
  const list = Array.isArray(input) ? input : [input];
  let total = 0;
  for (const item of list) {
    if (typeof item === 'string') {
      total += Math.ceil(item.length / 4);
    } else if (item && typeof item === 'object') {
      if (item.type === 'text' && typeof item.text === 'string') total += Math.ceil(item.text.length / 4);
      else if (item.type === 'image_url') total += EST_TOKENS_PER_IMAGE;
    }
  }
  return Math.max(1, total);
}

const abortError = (signal) => signal?.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' });

export function createModerationQueue({
  maxConcurrent = DEFAULT_MODERATION_CONCURRENCY,
  rpm = DEFAULT_MODERATION_RPM,
  tpm = DEFAULT_MODERATION_TPM,
  ratio = DEFAULT_MODERATION_CAPACITY_RATIO,
  maxWaitMs = DEFAULT_MODERATION_QUEUE_WAIT_MS,
  leaseMs = DEFAULT_MODERATION_LEASE_MS,
  now = Date.now,
} = {}) {
  const safeRatio = Math.min(1, Math.max(0.1, Number(ratio) || DEFAULT_MODERATION_CAPACITY_RATIO));
  const rpmCap = Math.max(1, Math.floor((Number(rpm) || DEFAULT_MODERATION_RPM) * safeRatio));
  const tpmCap = Math.max(1, Math.floor((Number(tpm) || DEFAULT_MODERATION_TPM) * safeRatio));
  const rpmBurst = Math.max(1, Math.min(rpmCap, Math.max(maxConcurrent, Math.ceil(rpmCap / 6))));
  const tpmBurst = Math.max(1, tpmCap);

  let rpmTokens = rpmBurst;
  let tpmTokens = tpmBurst;
  let lastRefill = now();
  let seq = 0;
  const leases = new Map(); // leaseId -> expiresAt
  const waiters = []; // FIFO { neededTokens, resolve, reject, timer, cleanup }
  let sweepTimer = null;

  const refill = (current) => {
    const elapsed = Math.max(0, current - lastRefill);
    if (elapsed > 0) {
      rpmTokens = Math.min(rpmBurst, rpmTokens + (elapsed * rpmCap) / 60_000);
      tpmTokens = Math.min(tpmBurst, tpmTokens + (elapsed * tpmCap) / 60_000);
      lastRefill = current;
    }
    for (const [id, expiresAt] of leases) {
      if (expiresAt <= current) leases.delete(id);
    }
  };

  const canGrant = (neededTokens) => (
    leases.size < maxConcurrent && rpmTokens >= 1 && tpmTokens >= neededTokens
  );

  const msUntilReady = (current, neededTokens) => {
    refill(current);
    const rpmWait = rpmTokens >= 1 ? 0 : Math.ceil(((1 - rpmTokens) * 60_000) / rpmCap);
    const tpmWait = tpmTokens >= neededTokens ? 0 : Math.ceil(((neededTokens - tpmTokens) * 60_000) / tpmCap);
    let slotWait = 0;
    if (leases.size >= maxConcurrent) {
      let earliest = Infinity;
      for (const exp of leases.values()) earliest = Math.min(earliest, exp);
      slotWait = Math.max(10, earliest - current);
    }
    return Math.max(10, rpmWait, tpmWait, slotWait);
  };

  const grant = (current, neededTokens) => {
    rpmTokens -= 1;
    tpmTokens -= neededTokens;
    seq += 1;
    const leaseId = `l${seq}`;
    leases.set(leaseId, current + leaseMs);
    return leaseId;
  };

  const schedulePump = () => {
    if (sweepTimer) {
      clearTimeout(sweepTimer);
      sweepTimer = null;
    }
    if (!waiters.length) return;
    const waitMs = msUntilReady(now(), waiters[0].neededTokens);
    sweepTimer = setTimeout(() => {
      sweepTimer = null;
      pump();
    }, waitMs);
  };

  const pump = () => {
    const current = now();
    refill(current);
    while (waiters.length && canGrant(waiters[0].neededTokens)) {
      const next = waiters.shift();
      next.cleanup();
      next.resolve({ allowed: true, leaseId: grant(current, next.neededTokens) });
    }
    schedulePump();
  };

  const acquire = ({ tokens = 1, signal = null } = {}) => {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    const neededTokens = Math.min(tpmBurst, Math.max(1, Math.ceil(Number(tokens) || 1)));
    const current = now();
    refill(current);
    if (!waiters.length && canGrant(neededTokens)) {
      return Promise.resolve({ allowed: true, leaseId: grant(current, neededTokens) });
    }
    if (maxWaitMs <= 0) {
      const waitMs = msUntilReady(current, neededTokens);
      return Promise.resolve({ allowed: false, reason: 'queue', retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) });
    }
    return new Promise((resolve, reject) => {
      const entry = {
        neededTokens,
        resolve,
        reject,
        timer: null,
        cleanup: () => {},
      };
      const removeWaiter = () => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        entry.cleanup();
        schedulePump();
      };
      const onAbort = () => {
        removeWaiter();
        reject(abortError(signal));
      };
      entry.timer = setTimeout(() => {
        const waitMs = msUntilReady(now(), neededTokens);
        removeWaiter();
        resolve({ allowed: false, reason: 'queue', retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) });
      }, maxWaitMs);
      entry.cleanup = () => {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        signal?.removeEventListener('abort', onAbort);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      waiters.push(entry);
      schedulePump();
    });
  };

  const release = (leaseId) => {
    if (!leaseId) return;
    leases.delete(leaseId);
    pump();
  };

  return {
    acquire,
    release,
    stats: () => ({ inflight: leases.size, queued: waiters.length, rpmCap, tpmCap }),
  };
}

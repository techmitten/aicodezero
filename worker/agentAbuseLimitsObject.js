// The one Durable Object that enforces the Live Agent's per-visitor cooldown,
// hourly abuse cap, and concurrent E2B sandbox limits across Cloudflare
// Workers instances (worker/unsplashLimitsStore.js).
import { DurableObject } from 'cloudflare:workers';
import { createUnsplashLimitsStore } from './unsplashLimitsStore.js';
import { DEFAULT_AGENT_COOLDOWN_MS, DEFAULT_AGENT_RUNS_PER_VISITOR_HOUR } from '../electron/server/agentApi.js';
import {
  DEFAULT_E2B_LEASE_SECONDS,
  DEFAULT_MAX_GLOBAL_SANDBOXES,
  DEFAULT_MAX_SANDBOXES_PER_VISITOR,
} from '../electron/server/e2bSandbox.js';

const SANDBOXES_KEY = 's:active';

export class AgentAbuseLimits extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.env = env;
    this.store = createUnsplashLimitsStore(ctx.storage, {
      prefix: 'a:',
      perHour: DEFAULT_AGENT_RUNS_PER_VISITOR_HOUR,
      minIntervalMs: DEFAULT_AGENT_COOLDOWN_MS,
    });
  }

  check(visitor) {
    return this.store.check(String(visitor || ''));
  }

  async _loadActive() {
    const now = Date.now();
    const raw = (await this.storage.get(SANDBOXES_KEY)) || {};
    const pruned = {};
    let changed = false;
    for (const [id, entry] of Object.entries(raw)) {
      if (entry && entry.expiresAt > now) pruned[id] = entry;
      else changed = true;
    }
    if (changed) await this.storage.put(SANDBOXES_KEY, pruned);
    return pruned;
  }

  async acquireSandbox(visitor, sandboxId, { maxPerVisitor, maxGlobal, ttlMs } = {}) {
    const active = await this._loadActive();
    const who = String(visitor || 'unknown');
    const globalCap = Number(maxGlobal ?? this.env?.E2B_MAX_SANDBOXES) || DEFAULT_MAX_GLOBAL_SANDBOXES;
    const visitorCap = Number(maxPerVisitor ?? this.env?.E2B_MAX_SANDBOXES_PER_VISITOR) || DEFAULT_MAX_SANDBOXES_PER_VISITOR;
    const leaseMs = Number(ttlMs) || DEFAULT_E2B_LEASE_SECONDS * 1000;

    if (globalCap > 0 && Object.keys(active).length >= globalCap) {
      return { allowed: false, reason: 'global' };
    }
    if (visitorCap > 0) {
      let count = 0;
      for (const entry of Object.values(active)) {
        if (entry.visitor === who) count += 1;
      }
      if (count >= visitorCap) return { allowed: false, reason: 'visitor' };
    }
    active[String(sandboxId)] = { visitor: who, expiresAt: Date.now() + leaseMs };
    await this.storage.put(SANDBOXES_KEY, active);
    return { allowed: true };
  }

  async touchSandbox(sandboxId, ttlMs = DEFAULT_E2B_LEASE_SECONDS * 1000) {
    const active = await this._loadActive();
    const key = String(sandboxId);
    if (!active[key]) return;
    active[key].expiresAt = Date.now() + ttlMs;
    await this.storage.put(SANDBOXES_KEY, active);
  }

  async releaseSandbox(sandboxId) {
    const active = await this._loadActive();
    const key = String(sandboxId);
    if (!(key in active)) return;
    delete active[key];
    await this.storage.put(SANDBOXES_KEY, active);
  }
}

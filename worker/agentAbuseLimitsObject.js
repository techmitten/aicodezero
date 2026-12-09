// The one Durable Object that enforces the Live Agent's per-visitor cooldown
// and hourly abuse cap across Cloudflare Workers instances (worker/unsplashLimitsStore.js).
import { DurableObject } from 'cloudflare:workers';
import { createUnsplashLimitsStore } from './unsplashLimitsStore.js';
import { DEFAULT_AGENT_COOLDOWN_MS, DEFAULT_AGENT_RUNS_PER_VISITOR_HOUR } from '../electron/server/agentApi.js';

export class AgentAbuseLimits extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = createUnsplashLimitsStore(ctx.storage, {
      prefix: 'a:',
      perHour: DEFAULT_AGENT_RUNS_PER_VISITOR_HOUR,
      minIntervalMs: DEFAULT_AGENT_COOLDOWN_MS,
    });
  }

  check(visitor) {
    return this.store.check(String(visitor || ''));
  }
}

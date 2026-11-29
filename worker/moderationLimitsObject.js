// The one Durable Object that holds the per-visitor moderation check counts
// for the whole site (moderationApi.js; worker/unsplashLimitsStore.js does the
// counting). The Worker reaches it by RPC: allow() per check.
import { DurableObject } from 'cloudflare:workers';
import { createUnsplashLimitsStore } from './unsplashLimitsStore.js';
import { DEFAULT_CHECKS_PER_VISITOR_HOUR } from '../electron/server/moderationApi.js';

export class ModerationLimits extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = createUnsplashLimitsStore(ctx.storage, { prefix: 'm:', perHour: DEFAULT_CHECKS_PER_VISITOR_HOUR });
  }

  allow(visitor) {
    return this.store.allow(String(visitor || ''));
  }
}

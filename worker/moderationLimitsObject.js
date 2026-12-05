// The one Durable Object that holds the per-visitor moderation check counts
// AND the site-wide concurrency semaphore + RPM/TPM token-bucket pacing queue
// in front of OpenAI for the whole site (moderationApi.js).
import { DurableObject } from 'cloudflare:workers';
import { createUnsplashLimitsStore } from './unsplashLimitsStore.js';
import { DEFAULT_CHECKS_PER_VISITOR_HOUR } from '../electron/server/moderationApi.js';
import { createModerationQueue, getModerationQueueConfig } from '../electron/server/moderationQueue.js';

export class ModerationLimits extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = createUnsplashLimitsStore(ctx.storage, { prefix: 'm:', perHour: DEFAULT_CHECKS_PER_VISITOR_HOUR });
    this.queue = createModerationQueue(getModerationQueueConfig(env));
  }

  allow(visitor) {
    return this.store.allow(String(visitor || ''));
  }

  acquireQueue(tokens = 1) {
    return this.queue.acquire({ tokens });
  }

  releaseQueue(leaseId) {
    this.queue.release(String(leaseId || ''));
  }
}

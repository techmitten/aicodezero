// The one Durable Object that holds the Agent studio's daily spend and each
// user's sandbox for the whole site (worker/agentLimitsStore.js does the
// work). The Worker reaches it by RPC.
import { DurableObject } from 'cloudflare:workers';
import { createAgentLimitsStore } from './agentLimitsStore.js';

export class AgentLimits extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = createAgentLimitsStore(ctx.storage);
  }

  spent(user) { return this.store.spent(user); }
  charge(user, usd) { return this.store.charge(user, usd); }
  sandbox(user) { return this.store.sandbox(user); }
  setSandbox(user, record) { return this.store.setSandbox(user, record); }
  clearSandbox(user) { return this.store.clearSandbox(user); }
  sandboxes() { return this.store.sandboxes(); }
}

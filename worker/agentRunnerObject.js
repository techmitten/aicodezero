// One Durable Object per Agent run (/api/pollinations/agent/runs/*), backed
// by SQLite storage and Durable Object alarms so tasks keep advancing even
// when the user closes their browser or powers their computer off.
import { DurableObject } from 'cloudflare:workers';
import { createAgentRunStore } from '../electron/server/agentRunner.js';

export class AgentRunner extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = createAgentRunStore(ctx.storage, {
      setAlarm: (ts) => ctx.storage.setAlarm(ts),
      deleteAlarm: () => ctx.storage.deleteAlarm(),
    });
  }

  start(args) {
    return this.store.start(args);
  }

  getStatus(token, opts) {
    return this.store.getStatus(token, opts);
  }

  stop(token, opts) {
    return this.store.stop(token, opts);
  }

  downloadFile(token, path, liveKey) {
    return this.store.downloadFile(token, path, liveKey);
  }

  remove(token) {
    return this.store.remove(token);
  }

  alarm() {
    return this.store.alarm();
  }
}

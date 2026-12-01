// What the Agent studio (electron/server/agentApi.js) has to remember between
// requests on the Cloudflare Worker: each signed-in user's spend today and
// everyone's together (UTC days, in US dollars), and which sandbox each user
// has running. One Durable Object (worker/agentLimitsObject.js) holds it.
//
// Plain JavaScript over a storage object with the Durable Object storage
// API's get / put / delete / list, so testing/testAgentLimits.js can run it in
// Node. agentApi.js takes any object with these methods (`limits`).
const DAY = 'd:';
const SANDBOX = 's:';
const DELETE_BATCH = 128; // the most keys one storage.delete() takes

export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

export function createAgentLimitsStore(storage, { now = Date.now } = {}) {
  let clearedBefore = '';

  // Spend from earlier days is deleted once per day.
  const dropOldDays = async (today) => {
    if (clearedBefore === today) return;
    const saved = await storage.list({ prefix: DAY });
    const stale = [...saved.keys()].filter((key) => !key.startsWith(`${DAY}${today}:`));
    for (let i = 0; i < stale.length; i += DELETE_BATCH) await storage.delete(stale.slice(i, i + DELETE_BATCH));
    clearedBefore = today;
  };

  const userKey = (day, user) => `${DAY}${day}:u:${user}`;
  const totalKey = (day) => `${DAY}${day}:total`;

  return {
    // { user, total }: dollars spent today by `user` and by everyone.
    async spent(user) {
      const day = utcDay(now());
      const [mine, total] = await Promise.all([storage.get(userKey(day, user)), storage.get(totalKey(day))]);
      return { user: Number(mine) || 0, total: Number(total) || 0 };
    },

    // Adds `usd` to today's spend for `user` and in total.
    async charge(user, usd) {
      const amount = Number(usd);
      if (!user || !Number.isFinite(amount) || amount <= 0) return;
      const day = utcDay(now());
      await dropOldDays(day);
      const [mine, total] = await Promise.all([storage.get(userKey(day, user)), storage.get(totalKey(day))]);
      await storage.put({
        [userKey(day, user)]: (Number(mine) || 0) + amount,
        [totalKey(day)]: (Number(total) || 0) + amount,
      });
    },

    // The user's sandbox: { conversationId, sandboxId, startedAt, lastUsed }.
    async sandbox(user) {
      return (await storage.get(`${SANDBOX}${user}`)) || null;
    },

    async setSandbox(user, record) {
      await storage.put(`${SANDBOX}${user}`, record);
    },

    // Forgets the user's sandbox and returns what it was.
    async clearSandbox(user) {
      const key = `${SANDBOX}${user}`;
      const record = (await storage.get(key)) || null;
      if (record) await storage.delete(key);
      return record;
    },

    // [[user, record], ...] for the clean-up job.
    async sandboxes() {
      const saved = await storage.list({ prefix: SANDBOX });
      return [...saved].map(([key, record]) => [key.slice(SANDBOX.length), record]);
    },
  };
}

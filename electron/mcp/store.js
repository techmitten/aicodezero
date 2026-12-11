import { McpConnectionError, newMcpId } from './config.js';

// Store public settings and encrypted credentials in one write. When the host
// cannot seal a secret, keep it in memory and leave the public settings on disk.
export function createMcpStore({ load, save, seal, unseal, lock = (fn) => fn() }) {
  let pending = Promise.resolve();
  const memory = new Map();
  const persist = async (rows) => {
    try { await save(rows); } catch { throw new McpConnectionError('Could not save MCP settings on this device.', 'storage'); }
  };
  const transact = (fn) => {
    const result = pending.then(() => lock(fn));
    pending = result.catch(() => {});
    return result;
  };
  const find = async (id) => (await load()).find((row) => row.config.id === id);
  const readSecret = async (row) => {
    if (!row) return null;
    const current = memory.get(row.config.id);
    if (current?.revision === row.revision) return current.secret;
    if (!row.sealed) return null;
    try { return await unseal(row.sealed); } catch { return null; }
  };
  const writeRow = async (rows, config, revision, secret) => {
    let sealed = null;
    if (secret) {
      try { sealed = await seal(secret); } catch { /* Keep the credential for this session. */ }
    }
    const row = { config, revision, sealed };
    const next = rows.some((entry) => entry.config.id === config.id)
      ? rows.map((entry) => entry.config.id === config.id ? row : entry)
      : [...rows, row];
    await persist(next);
    if (secret && !sealed) memory.set(config.id, { revision, secret });
    else memory.delete(config.id);
    return row;
  };
  return {
    async list() {
      return (await load()).map(({ config, revision, sealed }) => {
        const credentialSessionOnly = memory.get(config.id)?.revision === revision;
        return { ...config, credentialSessionOnly, hasCredential: Boolean(sealed || credentialSessionOnly) };
      });
    },
    async get(id) {
      const row = await find(id);
      return row && { config: row.config, revision: row.revision, secret: await readSecret(row) };
    },
    put(config, secret, expectedRevision) {
      return transact(async () => {
        const rows = await load();
        const current = rows.find((row) => row.config.id === config.id);
        if (current?.revision !== expectedRevision) return false;
        await writeRow(rows, config, newMcpId(), secret);
        return true;
      });
    },
    updateSecret(id, revision, secret, previous) {
      return transact(async () => {
        const rows = await load();
        const row = rows.find((entry) => entry.config.id === id);
        if (!row || row.revision !== revision || JSON.stringify(await readSecret(row)) !== JSON.stringify(previous)) return;
        await writeRow(rows, row.config, revision, secret);
      });
    },
    setEnabled(id, enabled) {
      return transact(async () => {
        const rows = await load();
        const current = rows.find((row) => row.config.id === id);
        if (!current) return;
        const revision = newMcpId();
        const next = { ...current, revision, config: { ...current.config, enabled } };
        await persist(rows.map((row) => row === current ? next : row));
        const existing = memory.get(id);
        if (existing?.revision === current.revision) memory.set(id, { ...existing, revision });
      });
    },
    remove(id) {
      return transact(async () => {
        await persist((await load()).filter((row) => row.config.id !== id));
        memory.delete(id);
      });
    },
    clear() {
      return transact(async () => {
        await persist([]);
        memory.clear();
      });
    },
  };
}

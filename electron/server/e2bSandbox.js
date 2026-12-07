// Self-hosted E2B sandbox client + HMAC ownership binding + concurrency
// limits for the Live Agent. Uses Web Crypto and Fetch/E2B SDK so the same
// code runs in Cloudflare Workers (nodejs_compat), Node (server.js / Vite),
// and Electron.
//
// Security model:
//   - E2B_API_KEY lives only on the server / Worker as a secret.
//   - Every sandboxId returned to the browser is signed with HMAC-SHA256 bound
//     to the caller's visitor/owner key: `<rawSandboxId>.<sig>`. Any request
//     for a sandboxId whose signature does not match the caller is rejected
//     with 403, preventing cross-user sandbox takeover (IDOR).
//   - Optional Cloudflare Access Service Token headers (E2B_CF_ACCESS_CLIENT_ID
//     / E2B_CF_ACCESS_CLIENT_SECRET) are attached to all E2B API requests so
//     e2b-api can be locked behind Cloudflare Access on the edge.

import {
  CommandExitError,
  NotFoundError,
  RateLimitError,
  Sandbox,
  SandboxNotFoundError,
  SandboxNotRunningError,
  SandboxUnreachableError,
  ServiceBusyError,
  TimeoutError as E2bTimeoutError,
} from 'e2b';

export const DEFAULT_E2B_TEMPLATE = 'base';
export const DEFAULT_E2B_LEASE_SECONDS = 300;
export const DEFAULT_MAX_SANDBOXES_PER_VISITOR = 1;
export const DEFAULT_MAX_GLOBAL_SANDBOXES = 10;

const RAW_SANDBOX_ID_RE = /^[A-Za-z0-9-]{1,100}$/;
export const SIGNED_SANDBOX_ID_RE = /^[A-Za-z0-9-]{1,100}\.[A-Za-z0-9_-]{16,64}$/;

const encoder = new TextEncoder();

const toBase64Url = (bytes) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const constantTimeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

const hmacSignature = async (secret, payload) => {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)));
  return toBase64Url(sig).slice(0, 32);
};

export const ownershipSecretFor = (env = {}) => {
  const explicit = String(env.E2B_TOKEN_SECRET || '').trim();
  if (explicit) return explicit;
  const apiKey = String(env.E2B_API_KEY || '').trim();
  return apiKey ? `e2b-ownership-v1:${apiKey}` : '';
};

export const signSandboxId = async (rawSandboxId, ownerKey, secret) => {
  if (!RAW_SANDBOX_ID_RE.test(rawSandboxId) || !secret) return '';
  const sig = await hmacSignature(secret, `e2b-owner:${rawSandboxId}:${String(ownerKey || 'local')}`);
  return `${rawSandboxId}.${sig}`;
};

export const verifySandboxId = async (signedId, ownerKey, secret) => {
  if (!SIGNED_SANDBOX_ID_RE.test(String(signedId || '')) || !secret) return null;
  const dot = signedId.indexOf('.');
  const rawSandboxId = signedId.slice(0, dot);
  const sig = signedId.slice(dot + 1);
  if (!RAW_SANDBOX_ID_RE.test(rawSandboxId)) return null;
  const expected = await hmacSignature(secret, `e2b-owner:${rawSandboxId}:${String(ownerKey || 'local')}`);
  return constantTimeEqual(sig, expected) ? rawSandboxId : null;
};

export const readE2bConfig = (env = {}) => {
  const apiKey = String(env.E2B_API_KEY || '').trim();
  const apiUrl = String(env.E2B_API_URL || '').trim().replace(/\/+$/, '');
  const sandboxUrl = String(env.E2B_SANDBOX_URL || '').trim().replace(/\/+$/, '');
  const domain = String(env.E2B_SANDBOX_DOMAIN || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const template = String(env.E2B_TEMPLATE || DEFAULT_E2B_TEMPLATE).trim() || DEFAULT_E2B_TEMPLATE;
  const parsedLease = Number(env.E2B_SANDBOX_TIMEOUT_SECONDS);
  const leaseSeconds = Number.isFinite(parsedLease) && parsedLease >= 60 && parsedLease <= 3600
    ? Math.floor(parsedLease)
    : DEFAULT_E2B_LEASE_SECONDS;
  const cfAccessId = String(env.E2B_CF_ACCESS_CLIENT_ID || '').trim();
  const cfAccessSecret = String(env.E2B_CF_ACCESS_CLIENT_SECRET || '').trim();
  const headers = (cfAccessId && cfAccessSecret)
    ? { 'CF-Access-Client-Id': cfAccessId, 'CF-Access-Client-Secret': cfAccessSecret }
    : undefined;
  return {
    configured: Boolean(apiKey),
    apiKey,
    apiUrl: apiUrl || undefined,
    sandboxUrl: sandboxUrl || undefined,
    domain: domain || undefined,
    template,
    leaseSeconds,
    headers,
    ownershipSecret: ownershipSecretFor(env),
  };
};

export const isE2bConfigured = (env = {}) => readE2bConfig(env).configured;

export const isE2bGoneError = (err) => Boolean(
  err instanceof SandboxNotFoundError
  || err instanceof SandboxNotRunningError
  || err instanceof NotFoundError
  || err?.status === 404
  || /\bsandbox\b.*(?:not found|not running|does not exist)/i.test(String(err?.message || '')),
);

export const isE2bBusyError = (err) => Boolean(
  err instanceof RateLimitError
  || err instanceof ServiceBusyError
  || err?.status === 429
  || err?.status === 503
  || /concurren|max(?:imum)?\s*running|too many (?:running )?sandbox|sandbox limit/i.test(String(err?.message || '')),
);

export const isE2bTimeoutError = (err) => {
  if (err instanceof SandboxUnreachableError || err?.name === 'SandboxUnreachableError') return false;
  return Boolean(
    err instanceof E2bTimeoutError
    || err?.name === 'TimeoutError'
    || /deadline_exceeded|timed out/i.test(String(err?.message || '')),
  );
};

export function createE2bClient(env = {}, { SandboxClass = Sandbox } = {}) {
  const cfg = readE2bConfig(env);
  const baseOpts = () => ({
    apiKey: cfg.apiKey,
    ...(cfg.apiUrl ? { apiUrl: cfg.apiUrl } : {}),
    ...(cfg.sandboxUrl ? { sandboxUrl: cfg.sandboxUrl } : {}),
    ...(cfg.domain ? { domain: cfg.domain } : {}),
    ...(cfg.headers ? { headers: cfg.headers } : {}),
  });

  const connect = async (rawSandboxId, { timeoutMs } = {}) => SandboxClass.connect(rawSandboxId, {
    ...baseOpts(),
    ...(timeoutMs ? { timeoutMs } : {}),
  });

  return {
    config: cfg,
    async create({ timeoutSeconds = cfg.leaseSeconds, metadata = {} } = {}) {
      const sbx = await SandboxClass.create(cfg.template, {
        ...baseOpts(),
        timeoutMs: timeoutSeconds * 1000,
        metadata,
      });
      return { sandboxId: sbx.sandboxId, sandbox: sbx };
    },
    async renew(rawSandboxId, { timeoutSeconds = cfg.leaseSeconds } = {}) {
      const sbx = await connect(rawSandboxId, { timeoutMs: timeoutSeconds * 1000 });
      if (typeof sbx.setTimeout === 'function') {
        await sbx.setTimeout(timeoutSeconds * 1000);
      }
      return sbx;
    },
    async runCommand(rawSandboxId, { command, cwd = '/home/user', timeoutMs = 60_000 } = {}) {
      const sbx = await connect(rawSandboxId);
      try {
        const res = await sbx.commands.run(command, { cwd, timeoutMs });
        return {
          exitCode: res?.exitCode ?? 0,
          stdout: String(res?.stdout ?? ''),
          stderr: String(res?.stderr ?? ''),
        };
      } catch (err) {
        if (err instanceof CommandExitError || (err && typeof err === 'object' && typeof err.exitCode === 'number')) {
          return {
            exitCode: err.exitCode,
            stdout: String(err.stdout ?? ''),
            stderr: String(err.stderr ?? err.message ?? ''),
          };
        }
        throw err;
      }
    },
    async readFile(rawSandboxId, path) {
      const sbx = await connect(rawSandboxId);
      const content = await sbx.files.read(path);
      return typeof content === 'string' ? content : String(content ?? '');
    },
    async writeFile(rawSandboxId, path, content) {
      const sbx = await connect(rawSandboxId);
      await sbx.files.write(path, content);
    },
    async kill(rawSandboxId) {
      if (typeof SandboxClass.kill === 'function') {
        await SandboxClass.kill(rawSandboxId, baseOpts());
        return;
      }
      const sbx = await connect(rawSandboxId);
      await sbx.kill();
    },
    previewUrl(rawSandboxId, port, path = '/') {
      if (!cfg.domain) return '';
      return `https://${port}-${rawSandboxId}.${cfg.domain}${path}`;
    },
  };
}

// In-memory per-visitor + global concurrent sandbox limiter for Node hosts
// (server.js, vite.config.js) and tests. Cloudflare Workers uses the
// AgentAbuseLimits Durable Object (worker/agentAbuseLimitsObject.js).
export function createMemorySandboxLimiter({
  maxPerVisitor = DEFAULT_MAX_SANDBOXES_PER_VISITOR,
  maxGlobal = DEFAULT_MAX_GLOBAL_SANDBOXES,
  ttlMs = DEFAULT_E2B_LEASE_SECONDS * 1000,
  now = Date.now,
} = {}) {
  const active = new Map(); // sandboxId -> { visitor, expiresAt }
  const prune = (current) => {
    for (const [id, entry] of active) {
      if (entry.expiresAt <= current) active.delete(id);
    }
  };
  return {
    acquire(visitor, sandboxId) {
      const current = now();
      prune(current);
      const who = String(visitor || 'unknown');
      if (maxGlobal > 0 && active.size >= maxGlobal) {
        return { allowed: false, reason: 'global' };
      }
      if (maxPerVisitor > 0) {
        let count = 0;
        for (const entry of active.values()) {
          if (entry.visitor === who) count += 1;
        }
        if (count >= maxPerVisitor) return { allowed: false, reason: 'visitor' };
      }
      active.set(sandboxId, { visitor: who, expiresAt: current + ttlMs });
      return { allowed: true };
    },
    touch(sandboxId) {
      const entry = active.get(sandboxId);
      if (entry) entry.expiresAt = now() + ttlMs;
    },
    release(sandboxId) {
      active.delete(sandboxId);
    },
  };
}

// The browser version of AppBlips on Cloudflare Workers: the same /api/*
// handlers as server.js (the desktop app and Docker are unchanged), with the
// built client (dist/) served as static assets by Cloudflare before this runs
// (wrangler.jsonc). Settings come from the Worker's variables and secrets.
//
// Differences from server.js:
// - The visitor's address is CF-Connecting-IP, set by Cloudflare itself.
// - The per-visitor Unsplash search counts live in one Durable Object
//   (worker/unsplashLimitsObject.js), since a Worker's memory doesn't last
//   between requests; the moderation check counts in another
//   (worker/moderationLimitsObject.js).
// - It answers App Store votes from its D1 database (storeApi.js); every
//   other host forwards them here.
// - It holds AppBlips's OpenAI moderation key (the OPENAI_MODERATION_API_KEY
//   secret), and the desktop and Android apps send their checks here.
// - No Host allow-list: Cloudflare only routes this Worker's own addresses.
// - The SEO scan has no DNS check (no resolver here); its name check stays,
//   and a Worker can't reach private networks anyway.
import { handleChatProxy } from '../electron/server/chatProxy.js';
import { createBrowserKeys } from '../electron/server/browserKeys.js';
import { visitorKey } from '../electron/server/visitor.js';
import { handleProviderApi } from '../electron/server/providerApi.js';
import { handleSurgeApi } from '../electron/server/surgeApi.js';
import { handleVercelApi } from '../electron/server/vercelApi.js';
import { handlePollinationsApi } from '../electron/server/pollinationsApi.js';
import { MAX_AGENT_BODY_BYTES } from '../electron/server/agentApi.js';
import { handlePixabayApi } from '../electron/server/pixabayApi.js';
import { handleTavilyApi } from '../electron/server/tavilyApi.js';
import { handleWebToolsApi } from '../electron/server/webToolsApi.js';
import { createUnsplashApi } from '../electron/server/unsplashApi.js';
import { checkImageWithKey, createModerationApi, moderationKey } from '../electron/server/moderationApi.js';
import { passSecretFor, verifyAgentModerationPass, verifyModerationPass } from '../electron/server/moderationPass.js';
import { handleSeoScanApi } from '../electron/server/seoScanApi.js';
import { createRemixApi } from '../electron/server/remixApi.js';
const handleRemixApi = createRemixApi();
import { createStoreApi } from '../electron/server/storeApi.js';
import { appUrl, publishedEntries } from '../src/lib/store/catalog.js';
import { MAX_MCP_BODY_BYTES, createDraftLoadApi, createMcpApi } from '../electron/server/mcpApi.js';
import { DEFAULT_PREVIEW_ORIGIN, createD1DraftStore } from '../electron/server/mcpDrafts.js';
import { checkTextWithKey } from '../electron/server/moderationApi.js';
import pkg from '../package.json';
import storeCatalog from '../store/catalog.json';
import { withSavedProvider } from '../electron/server/savedProvider.js';
import { SECURITY_HEADERS } from '../electron/server/staticFiles.js';
import { MAX_CHAT_BODY_BYTES, MAX_BODY_BYTES } from '../electron/server/nodeHttp.js';

export { UnsplashLimits } from './unsplashLimitsObject.js';
export { ModerationLimits } from './moderationLimitsObject.js';
export { AgentAbuseLimits } from './agentAbuseLimitsObject.js';

const withKeys = createBrowserKeys();

const limiterStub = (env) => env.UNSPLASH_LIMITS.get(env.UNSPLASH_LIMITS.idFromName('site'));

const unsplashApis = new WeakMap();
// Searches paid with this server's Unsplash key are counted per visitor in
// the Durable Object; the search cache stays per instance (losing it is fine).
const unsplashApiFor = (env) => {
  if (!unsplashApis.has(env.UNSPLASH_LIMITS)) {
    unsplashApis.set(env.UNSPLASH_LIMITS, createUnsplashApi({
      allowVisitor: async (visitor) => {
        try {
          return await limiterStub(env).allow(visitor);
        } catch (err) {
          console.error('[unsplash-limits] the counter could not be reached:', err);
          return false;
        }
      },
    }));
  }
  return unsplashApis.get(env.UNSPLASH_LIMITS);
};

const moderationApis = new WeakMap();
const moderationQueueFor = (env) => {
  const stub = () => env.MODERATION_LIMITS.get(env.MODERATION_LIMITS.idFromName('site'));
  return {
    acquireSlot: async (tokens) => {
      try {
        return await stub().acquireQueue(tokens);
      } catch (err) {
        console.error('[moderation-limits] the queue could not be reached:', err);
        return { allowed: false, reason: 'queue', retryAfterSeconds: 5 };
      }
    },
    releaseSlot: async (leaseId) => {
      try {
        await stub().releaseQueue(leaseId);
      } catch (err) {
        console.error('[moderation-limits] could not release slot:', err);
      }
    },
  };
};

// Checks signed with the moderation key are counted per visitor and queued
// through one Durable Object. If the counter can't be reached the check is
// refused, and the app then refuses the request (it never goes unchecked).
const moderationApiFor = (env) => {
  if (!moderationApis.has(env.MODERATION_LIMITS)) {
    const stub = () => env.MODERATION_LIMITS.get(env.MODERATION_LIMITS.idFromName('site'));
    const queue = moderationQueueFor(env);
    moderationApis.set(env.MODERATION_LIMITS, createModerationApi({
      allowVisitor: async (visitor) => {
        try {
          return await stub().allow(visitor);
        } catch (err) {
          console.error('[moderation-limits] the counter could not be reached:', err);
          return false;
        }
      },
      acquireSlot: queue.acquireSlot,
      releaseSlot: queue.releaseSlot,
    }));
  }
  return moderationApis.get(env.MODERATION_LIMITS);
};

const pollinationsModerationFor = (env) => {
  const secret = passSecretFor(env);
  if (!secret) return null;
  const modKey = moderationKey(env);
  const queue = moderationQueueFor(env);
  return {
    verifyImagePrompt: (token, prompt) => verifyModerationPass(token, { secret, expectedText: prompt }),
    verifyAgentMessages: (token, messages) => verifyAgentModerationPass(token, messages, { secret }),
    checkImage: modKey
      ? (imageUrl) => checkImageWithKey(modKey, imageUrl, { env, acquireSlot: queue.acquireSlot, releaseSlot: queue.releaseSlot })
      : null,
  };
};

const agentAbuseLimiters = new WeakMap();
const agentAbuseLimiterFor = (env) => {
  if (!env.AGENT_ABUSE_LIMITS) return null;
  if (!agentAbuseLimiters.has(env.AGENT_ABUSE_LIMITS)) {
    const stub = () => env.AGENT_ABUSE_LIMITS.get(env.AGENT_ABUSE_LIMITS.idFromName('site'));
    agentAbuseLimiters.set(env.AGENT_ABUSE_LIMITS, async (visitor) => {
      try {
        return await stub().check(visitor);
      } catch (err) {
        console.error('[agent-abuse-limits] the counter could not be reached:', err);
        return { allowed: false, reason: 'cooldown', retryAfterSeconds: 10 };
      }
    });
  }
  return agentAbuseLimiters.get(env.AGENT_ABUSE_LIMITS);
};

// App Store votes in the D1 database, for the apps published in
// store/catalog.json (deployed with this Worker on every push).
const storeEntries = publishedEntries(storeCatalog);
const handleStoreApi = createStoreApi({ slugs: storeEntries.map((entry) => entry.slug) });

// The AppBlips connector for Claude (mcpApi.js): drafts in the D1
// database, checked with the moderation key (no key, no drafts), previewed
// by the apps Worker on MCP_PREVIEW_ORIGIN.
const mcpFor = (request, env) => createMcpApi({
  store: createD1DraftStore(env.DB),
  moderate: (text) => {
    const key = moderationKey(env);
    if (!key) throw new Error('OPENAI_MODERATION_API_KEY is not set');
    return checkTextWithKey(key, text);
  },
  storeEntries,
  appUrl: (slug) => appUrl(slug),
  previewOrigin: env.MCP_PREVIEW_ORIGIN || DEFAULT_PREVIEW_ORIGIN,
  editorOrigin: new URL(request.url).origin,
  version: pkg.version,
  writesPerHour: Number(env.MCP_WRITES_PER_HOUR) || undefined,
});

const WORKER_SECURITY_HEADERS = {
  ...SECURITY_HEADERS,
  'Content-Security-Policy': "frame-ancestors 'none'; base-uri about:; object-src 'none'",
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self), payment=(), usb=()',
};

const text = (status, body, headers = {}) => new Response(body, {
  status,
  headers: { ...WORKER_SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8', ...headers },
});

const withSecurityHeaders = (response) => {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(WORKER_SECURITY_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

const tooLarge = (request, limit) => Number(request.headers.get('content-length')) > limit;

const startsWithPath = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

async function handleApi(request, env, path) {
  const draft = path.match(/^\/api\/mcp\/drafts\/([^/]+)$/);
  if (draft) return createDraftLoadApi({ store: createD1DraftStore(env.DB) })(request, draft[1]);
  if (path === '/api/chat') {
    if (request.method !== 'POST') return text(405, 'Method not allowed');
    if (tooLarge(request, MAX_CHAT_BODY_BYTES)) return Response.json({ error: 'The request is too large.' }, { status: 413 });
    return withKeys('provider', request, async (keys) => handleChatProxy(await withSavedProvider(request, keys), env));
  }
  // The Agent (agentApi.js, through pollinationsApi.js) takes conversations
  // with images, attachments and whole files, so it gets its own body limit.
  const agent = startsWithPath(path, '/api/pollinations/agent');
  if (agent && tooLarge(request, MAX_AGENT_BODY_BYTES)) return Response.json({ error: 'The request is too large.' }, { status: 413 });
  if (!agent && tooLarge(request, MAX_BODY_BYTES)) return Response.json({ error: 'The request is too large.' }, { status: 413 });
  if (startsWithPath(path, '/api/provider')) return withKeys('provider', request, (keys) => handleProviderApi(request, env, keys));
  if (startsWithPath(path, '/api/surge')) return withKeys('surge', request, (keys) => handleSurgeApi(request, env, keys));
  if (startsWithPath(path, '/api/vercel')) return withKeys('vercel', request, (keys) => handleVercelApi(request, env, keys));
  if (startsWithPath(path, '/api/pollinations')) {
    const visitor = visitorKey(request.headers.get('cf-connecting-ip') || '');
    return withKeys('pollinations', request, (keys) => handlePollinationsApi(request, env, keys, {
      allowAgent: agentAbuseLimiterFor(env),
      visitor,
      moderation: pollinationsModerationFor(env),
    }));
  }
  if (startsWithPath(path, '/api/pixabay')) return withKeys('pixabay', request, (keys) => handlePixabayApi(request, env, keys));
  if (startsWithPath(path, '/api/tavily')) return withKeys('tavily', request, (keys) => handleTavilyApi(request, env, keys));
  if (path.startsWith('/api/web/')) return withKeys('provider', request, async (keys) => handleWebToolsApi(await withSavedProvider(request, keys), env));
  if (path.startsWith('/api/unsplash/')) return unsplashApiFor(env)(request, env, { visitor: visitorKey(request.headers.get('cf-connecting-ip') || '') });
  if (path === '/api/moderation') return moderationApiFor(env)(request, env, { visitor: visitorKey(request.headers.get('cf-connecting-ip') || '') });
  if (path === '/api/seo/scan') return handleSeoScanApi(request, env);
  if (path === '/api/remix') return handleRemixApi(request);
  if (startsWithPath(path, '/api/store')) return handleStoreApi(request, env, { db: env.DB, visitor: visitorKey(request.headers.get('cf-connecting-ip') || '') });
  return null;
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    try {
      if (path === '/mcp') {
        if (tooLarge(request, MAX_MCP_BODY_BYTES)) return text(413, 'The request is too large.');
        return withSecurityHeaders(await mcpFor(request, env)(request));
      }
      const response = path.startsWith('/api/') ? await handleApi(request, env, path) : null;
      if (response) return withSecurityHeaders(response);
      // A missing bundle (an old build's chunk, asked for by a tab opened
      // before a deploy) is a 404, not the app page: served as HTML it fails
      // as a module with a MIME type error and the page can't tell why.
      if (path.startsWith('/assets/')) {
        const asset = await env.ASSETS.fetch(request);
        if (asset.ok && !(asset.headers.get('content-type') || '').includes('text/html')) return withSecurityHeaders(asset);
        return withSecurityHeaders(text(404, 'Not found.'));
      }
      // Anything else (an unknown /api/ path included) is the app, as in server.js.
      return withSecurityHeaders(await env.ASSETS.fetch(request));
    } catch (err) {
      console.error('[worker] request failed:', path, err);
      return text(500, 'Internal error.');
    }
  },
};

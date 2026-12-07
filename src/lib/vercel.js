// Publish Live Agent projects to Vercel: the page side of /api/vercel
// (electron/server/vercelApi.js). Works on every host (desktop, server.js,
// Vite dev, Cloudflare Workers, Android). The Vercel token never reaches the
// page; only the account username/email does.
import { safeStorage } from './config.js';
import { slugifyName } from './helpers.js';

const PROJECTS_KEY = 'aicodezero-vercel-projects';
export const VERCEL_SUFFIX = '.vercel.app';
export const MAX_VERCEL_PROJECT_NAME = 100;
const PROJECT_NAME_RE = /^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$/;

async function call(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return { error: 'Couldn’t reach AI Code Zero’s Vercel publishing service. Try again.' };
  }
  try {
    return await response.json();
  } catch {
    return { error: `Publishing failed (error ${response.status}).` };
  }
}

export const vercelStatus = () => call('/api/vercel');
export const vercelSaveToken = (token) => call('/api/vercel/token', { method: 'POST', body: { token } });
export const vercelSignOut = () => call('/api/vercel', { method: 'DELETE' });
export const vercelPublish = (name, files, projectSettings = null) => call('/api/vercel/publish', {
  method: 'POST',
  body: {
    name,
    files,
    ...(projectSettings ? { projectSettings } : {}),
  },
});
export const vercelDeploymentStatus = (id) => call('/api/vercel/status', { method: 'POST', body: { id } });
export const vercelUnpublish = (name) => call('/api/vercel/unpublish', { method: 'POST', body: { name } });

export function normalizeVercelName(input) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\.vercel\.app\/?$/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, MAX_VERCEL_PROJECT_NAME);
}

export function isValidVercelName(name) {
  return typeof name === 'string' && PROJECT_NAME_RE.test(name) && !name.includes('---');
}

export function suggestVercelName(projectName) {
  const base = (slugifyName(projectName) || 'agent-app').slice(0, 36).replace(/-+$/, '');
  const tail = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `${base}-${tail}`;
}

export function vercelProjectUrl(name, url = '') {
  if (typeof url === 'string' && url.trim()) {
    return url.startsWith('http://') || url.startsWith('https://') ? url : `https://${url}`;
  }
  const clean = normalizeVercelName(name);
  return clean ? `https://${clean}${VERCEL_SUFFIX}` : '';
}

const loadAll = () => {
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(PROJECTS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export function loadVercelProject(projectId) {
  if (!projectId) return null;
  const entry = loadAll()[projectId];
  if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' || !entry.name) return null;
  return {
    name: entry.name,
    url: typeof entry.url === 'string' && entry.url ? entry.url : vercelProjectUrl(entry.name),
    inspectorUrl: typeof entry.inspectorUrl === 'string' ? entry.inspectorUrl : '',
  };
}

export function saveVercelProject(projectId, record) {
  if (!projectId) return;
  const all = { ...loadAll() };
  if (!record || !record.name) delete all[projectId];
  else {
    all[projectId] = {
      name: record.name,
      url: record.url || vercelProjectUrl(record.name),
      ...(record.inspectorUrl ? { inspectorUrl: record.inspectorUrl } : {}),
    };
  }
  try {
    safeStorage('local')?.setItem(PROJECTS_KEY, JSON.stringify(all));
  } catch { /* storage blocked */ }
}

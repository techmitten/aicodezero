// Builds store/dist for the apps Worker (apps-worker/index.js,
// wrangler.apps.jsonc): the approved entries of store/catalog.json as
// catalog.json, and each one's folder from store/apps. Pending, rejected or
// malformed entries are reported and left out.
//
//   node scripts/buildStore.js
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICON_FILES, checkEntry, publishedEntries } from '../src/lib/store/catalog.js';

const ROOT = fileURLToPath(new URL('../store', import.meta.url));

// -> { published: [entries], skipped: [{ slug, reason }] }. Throws when an
// approved app is missing a file, so a broken approval never deploys.
// `includePending` also builds pending entries, for store:preview only.
export function buildStore({ root = ROOT, out = join(root, 'dist'), includePending = false } = {}) {
  const listed = JSON.parse(readFileSync(join(root, 'catalog.json'), 'utf8'));
  if (!Array.isArray(listed)) throw new Error('store/catalog.json must be a list');
  const entries = includePending
    ? listed.map((entry) => (entry?.status === 'pending' ? { ...entry, status: 'approved' } : entry))
    : listed;
  const skipped = [];
  for (const entry of entries) {
    if (entry?.status !== 'approved') skipped.push({ slug: entry?.slug, reason: `status is ${entry?.status || 'missing'}` });
    else if (checkEntry(entry)) skipped.push({ slug: entry.slug, reason: checkEntry(entry) });
  }
  const published = publishedEntries(entries);
  for (const entry of published) {
    const dir = join(root, 'apps', entry.slug);
    for (const file of ['index.html', ...ICON_FILES, ...entry.screenshots]) {
      if (!existsSync(join(dir, file))) throw new Error(`store/apps/${entry.slug}/${file} is missing`);
    }
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const entry of published) cpSync(join(root, 'apps', entry.slug), join(out, entry.slug), { recursive: true });
  writeFileSync(join(out, 'catalog.json'), `${JSON.stringify({ apps: published })}\n`);
  return { published, skipped };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { published, skipped } = buildStore();
  console.log(`store/dist: ${published.length} approved app(s).`);
  for (const { slug, reason } of skipped) console.log(`  left out ${slug || '(no slug)'}: ${reason}`);
}

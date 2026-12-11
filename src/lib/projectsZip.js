// Settings → Data → "Download all projects": every saved project's current
// version as files in one .zip, one folder per project. Unlike the JSON
// backup (lib/projectBackup.js) it is for using the code outside AppBlips,
// not for importing back, so it carries no version history and includes
// imported codebases too.
//
//   aicodezero-projects-2026-11-28/
//     my-shop/index.html, about.html, images/logo.png, sitemap.xml
//     imported-site/package.json, src/App.jsx, public/hero.jpg
//
// No React and no storage access, so testing/testProjectsZip.js can run it
// in node: the caller passes in how to load blobs and transform pages.
import { zipSync } from 'fflate';
import { fileNames, isPageFile, pageNames, validateFileName, versionFiles } from './pages.js';
import { slugifyName } from './helpers.js';
import { galleryExportFiles, inlineGalleryImages, normalizeGallery } from './galleryImages.js';
import { isSeoEnabled, normalizeSeoProfile, seoExtraFiles } from './seo.js';
import { referencedTextHashes, unpackVersions } from './codebase/versions.js';

const STORED = /\.(png|jpe?g|gif|webp|avif|ico|woff2?|mp4|webm|mp3|ogg|zip|gz|pdf)$/i;
const encoder = new TextEncoder();

export const projectsZipName = (now = new Date()) => `aicodezero-projects-${now.toISOString().slice(0, 10)}`;

const currentVersion = (data) => {
  const versions = Array.isArray(data?.versions) ? data.versions : [];
  return versions[data?.currentVersionIndex] || versions[versions.length - 1] || null;
};

// Unique folder per project: names are unique, but two can slug the same.
const folderNamer = () => {
  const taken = new Set();
  return (name) => {
    const base = slugifyName(name) || 'project';
    let folder = base;
    for (let n = 2; taken.has(folder); n += 1) folder = `${base}-${n}`;
    taken.add(folder);
    return folder;
  };
};

// rows: project rows (lib/projectsStorage.js).
// loadBlobs(projectId, hashes): fills the blob cache (blobStore.ensureBlobs).
// bytesOf(hash) / textOf(hash): read the cache (blobStore.blobBytes / blobText).
// transformPage(html): the export transform (lib/exportPages.js).
// Returns { zip: Uint8Array, projects, missing: [{ project, path }] } or
// { zip: null } when no project has any files.
export async function buildProjectsZip(rows, { loadBlobs, bytesOf, textOf, transformPage = (html) => html, now = new Date() }) {
  const root = `${projectsZipName(now)}/`;
  const folderFor = folderNamer();
  const entries = {};
  const missing = [];
  let projects = 0;
  const add = (path, data) => {
    entries[path] = [typeof data === 'string' ? encoder.encode(data) : data, { level: STORED.test(path) ? 0 : 6 }];
  };

  for (const row of rows || []) {
    const data = row?.data;
    const version = currentVersion(data);
    if (!version) continue;
    const name = row.name || 'Untitled';

    if (data.studioMode === 'codebase') {
      const assets = version.assets || {};
      await loadBlobs(row.id, [...referencedTextHashes([version]), ...Object.values(assets)]);
      const { versions: [unpacked], missing: lost } = unpackVersions([version], textOf);
      const files = unpacked?.files || {};
      if (!Object.keys(files).length && !Object.keys(assets).length) continue;
      const dir = `${root}${folderFor(name)}/`;
      for (const [path, text] of Object.entries(files)) add(dir + path, text);
      for (const [path, hash] of Object.entries(assets)) {
        const bytes = bytesOf(hash);
        if (bytes) add(dir + path, bytes);
        else missing.push({ project: name, path });
      }
      if (lost.length) missing.push(...Object.entries(version.tree || {}).filter(([, hash]) => lost.includes(hash)).map(([path]) => ({ project: name, path })));
      projects += 1;
      continue;
    }

    const pages = versionFiles(version);
    const names = pageNames(pages).filter((page) => typeof pages[page] === 'string');
    if (!names.length) continue;
    const dir = `${root}${folderFor(name)}/`;
    const images = normalizeGallery(data.images);
    if (images.length) await loadBlobs(row.id, images.map((image) => image.hash));
    const uploads = galleryExportFiles(pages, images, bytesOf);
    const outputPages = data.singleFile ? inlineGalleryImages(pages, uploads) : pages;
    for (const page of names) add(dir + page, transformPage(outputPages[page]));
    // A game's stylesheets and scripts go beside its page, as they are.
    for (const file of fileNames(pages)) {
      if (!isPageFile(file) && validateFileName(file) && typeof pages[file] === 'string') add(dir + file, pages[file]);
    }
    if (!data.singleFile) {
      for (const { path, bytes } of uploads) add(dir + path, bytes);
      const seo = normalizeSeoProfile(data.seo);
      for (const { path, text } of seoExtraFiles({ enabled: isSeoEnabled(seo), form: seo?.form }, names)) add(dir + path, text);
    }
    projects += 1;
  }

  return { zip: projects ? zipSync(entries) : null, projects, missing };
}

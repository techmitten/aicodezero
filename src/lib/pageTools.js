// Tool execution and validation for multi-file projects (website pages, game
// stylesheets and scripts). Kept separate from
// llm.js (which pulls in the app's config) so it can be unit-tested with plain node.
import { applySurgicalEdits, listSections, viewCode, invalidArgumentsError } from './edits.js';
import { checkSyntax, checkScriptSyntax } from './syntaxCheck.js';
import { logWarn } from './errorLog.js';
import {
  LANDING_PAGE, MAX_PAGES, checkFilesLimits, fileNames, findBrokenLinks, findMissingAssets, isPageFile, pageNames,
  pageTitle, scriptKind, validateFileName, validatePageName,
} from './pages.js';

// A failed edit as reported to the model, without failedBlock: that is the
// model's own search text, already in the history as the call's arguments.
export const modelEditFailure = ({ failedBlock: _failedBlock, ...rest }) => rest; // eslint-disable-line no-unused-vars

const looksLikeDocument =(html) => typeof html === 'string' && /<html[\s>]|<!doctype html/i.test(html);

// Runs one tool call against the site's files. Returns the (possibly updated)
// files, whether anything changed, and the JSON-able result reported back to
// the model. Never mutates the input map.
export const executeFilesTool = (files, toolCall, singleFile = false) => {
  const name = toolCall.function?.name;
  let args;
  try {
    args = JSON.parse(toolCall.function?.arguments || '{}');
  } catch (e) {
    logWarn(`${name || 'Tool'} arguments were not valid JSON, reported back to the model. Model sent: ${String(toolCall.function?.arguments ?? '').slice(0, 300)}`, e);
    return { files, applied: false, result: { success: false, error: invalidArgumentsError(e) } };
  }
  const fail = (error) => ({ files, applied: false, result: { success: false, error } });
  if (singleFile && (name === 'create_page' || name === 'create_file')) {
    return fail('This project uses one HTML file. Add the requested content to index.html with apply_surgical_edits.');
  }
  const pages = pageNames(files);
  const all = fileNames(files);

  if (name === 'list_files') {
    return {
      files,
      applied: false,
      result: {
        success: true,
        files: all.map((f) => ({ name: f, chars: files[f].length, ...(isPageFile(f) ? { title: pageTitle(files[f]) } : {}) })),
      },
    };
  }

  if (name === 'create_file') {
    const fileName = args.name;
    if (!validateFileName(fileName)) return fail(`Invalid file name "${fileName}". Use lowercase letters, digits and hyphens ending in .html, .css or .js, with no folder.`);
    if (fileName in files) return fail(`"${fileName}" already exists. Use apply_surgical_edits with file: "${fileName}" to change it.`);
    if (typeof args.content !== 'string' || !args.content.trim()) return fail('content must be the whole file.');
    if (isPageFile(fileName) && !looksLikeDocument(args.content)) return fail('An .html file must be a complete HTML document beginning at <!DOCTYPE html>.');
    const next = { ...files, [fileName]: `${args.content.trim()}\n` };
    const limit = checkFilesLimits(next);
    if (limit) return fail(limit);
    // `files` doesn't hold it yet, so a page that already loads it shows up as missing.
    const unloaded = !isPageFile(fileName) && !findMissingAssets(files).some((m) => m.target === fileName);
    return {
      files: next,
      applied: true,
      result: {
        success: true,
        created: fileName,
        ...(unloaded ? { warning: `No page loads ${fileName} yet: add its <script src> or <link rel="stylesheet"> tag to index.html.` } : {}),
      },
    };
  }

  if (name === 'delete_file') {
    const fileName = args.name;
    if (fileName === LANDING_PAGE) return fail('index.html cannot be deleted.');
    if (!(fileName in files)) return fail(`No file named "${fileName}". Existing files: ${all.join(', ')}.`);
    const next = { ...files };
    delete next[fileName];
    const loadedFrom = findMissingAssets(next).filter((m) => m.target === fileName).map((m) => m.page);
    const linkedFrom = findBrokenLinks(next).filter((b) => b.target === fileName).map((b) => b.page);
    const refs = [...new Set([...loadedFrom, ...linkedFrom])];
    return {
      files: next,
      applied: true,
      result: {
        success: true,
        deleted: fileName,
        ...(refs.length ? { warning: `These pages still refer to ${fileName}; remove or change those tags: ${refs.join(', ')}.` } : {}),
      },
    };
  }

  if (name === 'list_pages') {
    return {
      files,
      applied: false,
      result: {
        success: true,
        pages: pages.map((p) => ({ name: p, title: pageTitle(files[p]), chars: files[p].length, landing: p === LANDING_PAGE })),
      },
    };
  }

  if (name === 'create_page') {
    const pageName = args.name;
    if (!validatePageName(pageName)) return fail(`Invalid page name "${pageName}". Use lowercase letters, digits and hyphens ending in .html.`);
    if (pageName === LANDING_PAGE || pageName in files) return fail(`Page "${pageName}" already exists. Use apply_surgical_edits with file: "${pageName}" to change it.`);
    if (pages.length >= MAX_PAGES) return fail(`A site can have at most ${MAX_PAGES} pages.`);
    if (!looksLikeDocument(args.html)) return fail('html must be a complete HTML document beginning at <!DOCTYPE html>.');
    const next = { ...files, [pageName]: args.html.trim() };
    const limit = checkFilesLimits(next);
    if (limit) return fail(limit);
    return { files: next, applied: true, result: { success: true, created: pageName } };
  }

  if (name === 'delete_page') {
    const pageName = args.name;
    if (pageName === LANDING_PAGE) return fail('The landing page (index.html) cannot be deleted.');
    if (!(pageName in files)) return fail(`No page named "${pageName}". Existing pages: ${pages.join(', ')}.`);
    const next = { ...files };
    delete next[pageName];
    const linkedFrom = findBrokenLinks(next).filter((b) => b.target === pageName).map((b) => b.page);
    return {
      files: next,
      applied: true,
      result: {
        success: true,
        deleted: pageName,
        ...(linkedFrom.length ? { warning: `These pages still link to ${pageName}; remove or retarget the links: ${[...new Set(linkedFrom)].join(', ')}.` } : {}),
      },
    };
  }

  if (name === 'list_sections' || name === 'view_code' || name === 'apply_surgical_edits') {
    const file = args.file || LANDING_PAGE;
    if (!(file in files)) return fail(`No file named "${file}". Existing files: ${all.join(', ')}.`);
    const code = files[file];
    if (name === 'list_sections') return { files, applied: false, result: { success: true, file, sections: listSections(code) } };
    if (name === 'view_code') return { files, applied: false, result: { file, ...viewCode(code, args) } };
    const result = applySurgicalEdits(code, args.edits);
    if (!result.success) return { files, applied: false, result: { file, ...modelEditFailure(result) } };
    const next = { ...files, [file]: result.code };
    const limit = checkFilesLimits(next);
    if (limit) return fail(limit);
    // The model gets a short confirmation, not the whole page again: it already
    // has the page and its own edits, and every later turn resends this result.
    return { files: next, applied: true, result: { success: true, file, changed: result.code !== code } };
  }

  return fail(`Unknown tool: ${name}`);
};

// Syntax-checks every page and script (stylesheets aren't checked). Errors
// from files other than the landing page are prefixed with the filename so the
// model knows which `file` to edit.
export const checkSyntaxFiles = (files) => {
  const errors = [];
  for (const name of fileNames(files)) {
    const result = isPageFile(name)
      ? checkSyntax(files[name])
      : name.endsWith('.js') ? checkScriptSyntax(files[name], { module: scriptKind(files, name) === 'module' }) : { errors: [] };
    for (const err of result.errors) {
      errors.push(name === LANDING_PAGE ? err : { ...err, message: `[${name}] ${err.message}` });
    }
  }
  return { errors };
};

export function checkStudioBuildFiles(files, studioMode, requiredPages = []) {
  const { errors: syntaxErrors } = checkSyntaxFiles(files);
  return {
    syntaxErrors,
    brokenLinks: findBrokenLinks(files, { explicitFilesOnly: studioMode !== 'website' }),
    missingAssets: findMissingAssets(files),
    missingPages: [LANDING_PAGE, ...requiredPages].filter((name) => !files[name]?.trim()),
  };
}

export const buildBrokenLinkInstruction = (broken, studioMode = 'website', singleFile = false) => {
  if (singleFile) return `Replace these missing page links with #section anchors in index.html: ${broken.map(({ target }) => target).join(', ')}. Add any missing sections with apply_surgical_edits.`;
  const create = studioMode === 'website' ? 'create_page' : studioMode === 'game' ? 'create_file' : null;
  return `Some pages link to pages that do not exist: ${broken.map((b) => `${b.page} -> ${b.target}`).join(', ')}. ${create ? `Create the missing pages with ${create}, or ` : ''}correct any mistaken links with apply_surgical_edits (pass the file parameter).`;
};

export const buildMissingAssetsInstruction = (missing, studioMode = 'game', singleFile = false) => {
  const instructions = studioMode === 'game' && !singleFile
    ? 'Create the necessary files with create_file (use flat names), or correct the references with apply_surgical_edits.'
    : 'Inline the required script or stylesheet, or correct the reference with apply_surgical_edits.';
  return `Some pages load files that do not exist: ${missing.map((m) => `${m.page} -> ${m.target}`).join(', ')}. ${instructions}`;
};

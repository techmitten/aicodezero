// Publish-time Tailwind build. Generated pages load the Tailwind Play CDN
// (prompts.js), which compiles CSS in the visitor's browser, logs a "not for
// production" warning and fails offline (the PWA service worker only caches
// the site's own files). Before publishing, each page's CDN script is swapped
// for the CSS it would have produced, inlined in the page so it also works
// behind the password gate (protectPages) and needs no extra published file.
//
// The CSS is made by the same CDN script, so it matches the preview: a hidden
// sandboxed frame loads only the script, the page's `tailwind.config` scripts
// and `text/tailwindcss` blocks, plus one element carrying every class-shaped
// word in the page (markup and scripts), standing in for Tailwind's content
// scan so classes that scripts add later are covered too. The page's own
// scripts never run there. Any failure leaves the page on the CDN as before.

const CDN_SCRIPT_RE = /<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]*(?:cdn\.tailwindcss\.com|@tailwindcss\/browser)[^"'\s>]*)["']?[^>]*>\s*<\/script\s*>/gi;
const INLINE_SCRIPT_RE = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi;
const CONFIG_RE = /\btailwind\.config\s*=/;
const TAILWIND_STYLE_RE = /<style\b[^>]*\btype\s*=\s*["']?text\/tailwindcss["']?[^>]*>[\s\S]*?<\/style\s*>/gi;

const COMPILE_TIMEOUT_MS = 15000;
const MAX_CLASS_LENGTH = 200;

/**
 * The page's Tailwind CDN setup, or null when it doesn't load the CDN.
 * @param {string} html
 * @returns {{ src: string, configScripts: string[], styleBlocks: string[] } | null}
 */
export function findTailwind(html) {
  if (typeof html !== 'string') return null;
  const scripts = [...html.matchAll(CDN_SCRIPT_RE)];
  if (!scripts.length) return null;
  let src = scripts[0][1];
  if (src.startsWith('//')) src = `https:${src}`;
  const configScripts = [...html.matchAll(INLINE_SCRIPT_RE)]
    .filter((match) => CONFIG_RE.test(match[1]))
    .map((match) => match[0]);
  const styleBlocks = [...html.matchAll(TAILWIND_STYLE_RE)].map((match) => match[0]);
  return { src, configScripts, styleBlocks };
}

/**
 * Every class-shaped word in the page: markup, inline scripts and compiled
 * JSX. Words that aren't Tailwind classes are ignored by Tailwind.
 * @param {string} html
 * @returns {string[]}
 */
export function candidateClasses(html) {
  const found = new Set();
  for (const raw of String(html).split(/[\s"'`<>={};\\]+/)) {
    for (const word of [raw, raw.replace(/^[(]+/, '').replace(/[.,:;)]+$/, '')]) {
      if (word && word.length <= MAX_CLASS_LENGTH && /[a-z]/i.test(word)) found.add(word);
    }
  }
  return [...found];
}

/**
 * The page without the CDN, its config scripts and `text/tailwindcss` blocks,
 * with `css` at the end of <head>, where the CDN puts its own style.
 * @param {string} html
 * @param {string} css
 */
export function rewritePage(html, css) {
  const safe = String(css).replace(/<\/style/gi, '<\\/style');
  const tag = `<style data-aicodezero-tailwind>\n${safe}\n</style>`;
  let out = html
    .replace(CDN_SCRIPT_RE, '')
    .replace(TAILWIND_STYLE_RE, '')
    .replace(INLINE_SCRIPT_RE, (whole, body) => (CONFIG_RE.test(body) ? '' : whole));
  const headEnd = /<\/head\s*>/i.exec(out);
  if (headEnd) return out.slice(0, headEnd.index) + tag + '\n' + out.slice(headEnd.index);
  const body = /<body\b/i.exec(out);
  if (body) return out.slice(0, body.index) + tag + '\n' + out.slice(body.index);
  return tag + '\n' + out;
}

const scriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * Runs the CDN in a hidden sandboxed frame and returns the CSS it generates,
 * or null if it fails or takes too long.
 * @param {{ src: string, configScripts: string[], styleBlocks: string[], classes: string[], timeoutMs?: number }} setup
 * @returns {Promise<string | null>}
 */
export function compileTailwind({ src, configScripts, styleBlocks, classes, timeoutMs = COMPILE_TIMEOUT_MS }) {
  // getRandomValues, unlike randomUUID, also works outside secure contexts.
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  // First in <head>: a script that fails to load or a config script that
  // throws marks the build as failed (capture also sees resource errors).
  const guard = `<script>window.__aicodezeroTwFailed=false;window.addEventListener('error',function(){window.__aicodezeroTwFailed=true;},true);</script>`;
  // Last in <body>: sets the candidate classes, then reports the generated
  // CSS once it has stopped changing.
  const reporter = `<script>(function(){
var token=${scriptJson(token)};
document.getElementById('aicodezero-tw').className=${scriptJson(classes.join(' '))};
var post=function(data){data.__aicodezeroTailwind=token;parent.postMessage(data,'*');};
var read=function(){return Array.prototype.filter.call(document.querySelectorAll('style'),function(s){return String(s.type||'').toLowerCase()!=='text/tailwindcss';}).map(function(s){return s.textContent;}).join('\\n');};
window.addEventListener('load',function(){
var last='';var same=0;
var tick=function(){if(window.__aicodezeroTwFailed){post({error:true});return;}
var css=read();if(css&&css===last){same++;}else{same=0;last=css;}
if(same>=3){post({css:css});return;}setTimeout(tick,100);};
tick();});
})();</script>`;
  const srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8">${guard}<script src="${src.replace(/"/g, '&quot;')}"></script>${configScripts.join('')}${styleBlocks.join('')}</head><body><div id="aicodezero-tw" hidden></div>${reporter}</body></html>`;

  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-100000px;top:0;width:1280px;height:800px;border:0;pointer-events:none;';
    let done = false;
    const finish = (css) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      window.removeEventListener('message', onMessage);
      frame.remove();
      resolve(css);
    };
    const onMessage = (event) => {
      if (event.source !== frame.contentWindow || event.data?.__aicodezeroTailwind !== token) return;
      finish(!event.data.error && typeof event.data.css === 'string' && event.data.css.trim() ? event.data.css : null);
    };
    const deadline = setTimeout(() => finish(null), timeoutMs);
    window.addEventListener('message', onMessage);
    frame.srcdoc = srcdoc;
    document.body.appendChild(frame);
  });
}

/**
 * Replaces the Tailwind CDN in every page with the CSS it generates. Pages
 * with the same setup are compiled together. Pages whose build fails keep the
 * CDN, so publishing never fails here.
 * @param {Record<string, string>} pages filename -> HTML
 * @returns {Promise<Record<string, string>>}
 */
export async function inlineTailwind(pages, { compile = compileTailwind } = {}) {
  const groups = new Map();
  for (const [name, html] of Object.entries(pages)) {
    if (!name.endsWith('.html')) continue;
    const found = findTailwind(html);
    if (!found) continue;
    const key = JSON.stringify([found.src, found.configScripts, found.styleBlocks]);
    if (!groups.has(key)) groups.set(key, { found, names: [] });
    groups.get(key).names.push(name);
  }
  const out = { ...pages };
  for (const { found, names } of groups.values()) {
    // A game's scripts can add classes to its page too (menus, HUD).
    const scripts = Object.keys(pages).filter((name) => name.endsWith('.js') && typeof pages[name] === 'string');
    const classes = [...new Set([...names, ...scripts].flatMap((name) => candidateClasses(pages[name])))];
    let css = null;
    try {
      css = await compile({ ...found, classes });
    } catch {
      css = null;
    }
    if (!css) continue;
    for (const name of names) out[name] = rewritePage(pages[name], css);
  }
  return out;
}

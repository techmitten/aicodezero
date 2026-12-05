// Run: node testing/testConnectors.js
// Connectors (lib/connectors.js) and the prompt text they add (prompts.js).
import assert from 'node:assert/strict';

// A tiny localStorage, installed before the module reads it.
const data = new Map();
globalThis.window = { localStorage: {
  get length() { return data.size; },
  getItem: (k) => (data.has(k) ? data.get(k) : null),
  setItem: (k, v) => { data.set(k, String(v)); },
} };

const {
  squareLinks, loadConnectors, saveConnectors, connectorStatus, getActiveConnectors, CONNECTORS_KEY, CONNECTOR_DEFINITIONS, CONNECTOR_IDS,
  savePollinationsAccount,
  saveTavilyKeyHint,
  PROVIDER_SEARCH_CONNECTORS, providerSearchEnabled, providerSearchConnectorFor, onConnectorsChange,
} = await import('../src/lib/connectors.js');
const { buildHtmlSystemPrompt, buildConnectorDirective, buildAskConnectorNote, WEBSITE_HTML_SYSTEM_PROMPT } = await import('../src/lib/prompts.js');

const KEY = '3f2b8c1e-9a4d-4e6b-8c7a-1d2e3f4a5b6c';
const NOTHING = { web3forms: { enabled: false, key: '' }, umami: { enabled: false, key: '' }, plausible: { enabled: false, key: '' }, googleAnalytics: { enabled: false, key: '' }, tawkto: { enabled: false, key: '' }, square: { enabled: false, key: '' }, pollinations: { enabled: false, key: '', account: '', aiPayer: 'visitors', siteKey: '', siteKeyAccepted: false }, sheets: { enabled: false, key: '' }, puter: { enabled: false, key: '' }, pixabay: { enabled: false, key: '', keyHint: '' }, tavily: { enabled: false, key: '', keyHint: '' }, 'ai-images': { enabled: false, key: '', keys: { gemini: '', openai: '', openrouter: '' }, defaultProvider: '' }, deepseekSearch: { enabled: true, key: '' }, claudeSearch: { enabled: true, key: '' }, openaiSearch: { enabled: true, key: '' }, geminiSearch: { enabled: true, key: '' }, grokSearch: { enabled: true, key: '' }, openrouterSearch: { enabled: true, key: '' }, seo: { enabled: false, key: '' }, images: { enabled: false, key: '' } };

// Nothing saved: everything off, nothing active.
assert.deepEqual(loadConnectors(), NOTHING);
assert.equal(connectorStatus('web3forms'), 'off');
assert.deepEqual(getActiveConnectors(), []);

// On without a usable key is not active, so the AI isn't told to use a bad key.
saveConnectors({ web3forms: { enabled: true, key: '' } });
assert.equal(connectorStatus('web3forms'), 'needs-key');
saveConnectors({ web3forms: { enabled: true, key: 'not-a-key' } });
assert.equal(connectorStatus('web3forms'), 'needs-key');
assert.deepEqual(getActiveConnectors(), []);

// A valid key (surrounding spaces from a paste are ignored) is active.
saveConnectors({ web3forms: { enabled: true, key: `  ${KEY} ` } });
assert.equal(connectorStatus('web3forms'), 'connected');
assert.deepEqual(getActiveConnectors(), [{ id: 'web3forms', key: KEY }]);

// Switched off keeps the key but stops using it.
saveConnectors({ web3forms: { enabled: false, key: KEY } });
assert.equal(connectorStatus('web3forms'), 'off');
assert.deepEqual(getActiveConnectors(), []);
assert.equal(loadConnectors().web3forms.key, KEY);

// Corrupt or hostile storage never throws and reads as nothing connected.
for (const raw of ['{', 'null', '[]', '"x"', '{"web3forms":{"enabled":"yes","key":5}}']) {
  data.set(CONNECTORS_KEY, raw);
  assert.deepEqual(loadConnectors(), NOTHING, raw);
}

// Prompt: the directive carries the key, replaces the "no backend" rule, and
// is left out for games and when nothing is connected.
const active = [{ id: 'web3forms', key: KEY }];
const website = buildHtmlSystemPrompt('website', active);
assert.ok(website.startsWith(WEBSITE_HTML_SYSTEM_PROMPT));
assert.match(website, /CONNECTORS/);
assert.match(website, new RegExp(`name="access_key" value="${KEY}"`));
assert.match(website, /api\.web3forms\.com\/submit/);
assert.match(buildHtmlSystemPrompt('app', active), /access_key/);
assert.equal(buildHtmlSystemPrompt('game', active), buildHtmlSystemPrompt('game'));  // games have no forms
assert.equal(buildHtmlSystemPrompt('website', []), buildHtmlSystemPrompt('website'));
assert.equal(buildConnectorDirective([{ id: 'unknown', key: 'x' }]), '');

// Analytics: the pasted tracking code is rebuilt from the values it needs.
const { embedSnippet } = await import('../src/lib/connectors.js');
const SITE = '9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e';
const UMAMI_CLOUD = `<script defer src="https://cloud.umami.is/script.js" data-website-id="${SITE}"></script>`;
assert.equal(embedSnippet('umami', SITE), UMAMI_CLOUD);  // bare website ID: Umami Cloud
assert.equal(embedSnippet('umami', SITE.toUpperCase()), UMAMI_CLOUD);
assert.equal(embedSnippet('umami', UMAMI_CLOUD), UMAMI_CLOUD);
assert.equal(
  embedSnippet('umami', `<script data-website-id='${SITE}' defer src="https://stats.example.com/u.js" data-host-url="https://api.example.com/" data-domains="example.com,www.example.com" onload="alert(1)"></script>`),
  `<script defer src="https://stats.example.com/u.js" data-website-id="${SITE}" data-host-url="https://api.example.com" data-domains="example.com,www.example.com"></script>`,
);
for (const bad of ['', 'abc', `<script src="http://x.com/s.js" data-website-id="${SITE}"></script>`,
  `<script src="javascript:alert(1)" data-website-id="${SITE}"></script>`, '<script src="https://cloud.umami.is/script.js" data-website-id="nope"></script>']) {
  assert.equal(embedSnippet('umami', bad), null, bad);
}

const PA = 'https://plausible.io/js/pa-AbC_12-xyz.js';
const newSnippet = embedSnippet('plausible', `<!-- Privacy-friendly analytics by Plausible -->\n<script async src="${PA}"></script>\n<script>\n  window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};\n  plausible.init({ fetch: () => alert(1) })\n</script>`);
assert.ok(newSnippet.startsWith(`<script async src="${PA}"></script>\n<script>window.plausible=`), newSnippet);
assert.ok(newSnippet.endsWith('plausible.init()</script>') && !newSnippet.includes('alert'));
assert.equal(embedSnippet('plausible', PA), newSnippet);  // just the script URL
assert.equal(
  embedSnippet('plausible', '<script defer data-domain="example.com" src="https://plausible.io/js/script.outbound-links.js"></script>'),
  '<script defer data-domain="example.com" src="https://plausible.io/js/script.outbound-links.js"></script>',
);
for (const bad of ['', SITE, 'https://plausible.io/js/script.js', '<script defer src="https://plausible.io/js/script.js"></script>',
  '<script defer data-domain="a.com&quot;><img" src="https://plausible.io/js/script.js"></script>', `<script async src="${PA.replace('https', 'http')}"></script>`]) {
  assert.equal(embedSnippet('plausible', bad), null, bad);
}
// Quotes and angle brackets can't escape the rebuilt attribute.
assert.ok(embedSnippet('plausible', 'https://plausible.io/js/pa-x.js?a="><b>').startsWith('<script async src="https://plausible.io/js/pa-x.js?a=%22%3E%3Cb%3E"></script>'));

saveConnectors({ ...NOTHING, umami: { enabled: true, key: ` ${UMAMI_CLOUD}\n` }, plausible: { enabled: true, key: 'not code' } });
assert.equal(connectorStatus('umami'), 'connected');
assert.equal(connectorStatus('plausible'), 'needs-key');
const analytics = getActiveConnectors();
assert.deepEqual(analytics, [{ id: 'umami', key: UMAMI_CLOUD }]);
// Unlike Web3Forms, analytics also goes into games.
for (const mode of ['website', 'app', 'game']) {
  const prompt = buildHtmlSystemPrompt(mode, analytics);
  assert.ok(prompt.includes(`EVERY HTML page, once, character for character:\n${UMAMI_CLOUD}\n`), mode);
}
assert.ok(buildHtmlSystemPrompt('game', [...analytics, ...active]).includes('Umami'));
assert.ok(!buildHtmlSystemPrompt('game', [...analytics, ...active]).includes('access_key'));

// Google Analytics: the Google tag ID, bare or found in Google's snippet.
const GA_ID = 'G-AB12CD34EF';
const gaSnippet = embedSnippet('googleAnalytics', GA_ID);
assert.ok(gaSnippet.includes(`<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_ID}"></script>`), gaSnippet);
assert.ok(gaSnippet.includes(`gtag('config', '${GA_ID}');`), gaSnippet);
assert.equal(embedSnippet('googleAnalytics', ' g-ab12cd34ef\n'), gaSnippet);
assert.equal(embedSnippet('googleAnalytics', 'GT-P8QXYZ1'), gaSnippet.replaceAll(GA_ID, 'GT-P8QXYZ1'));
const GOOGLE_PASTE = `<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_ID}"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());

  gtag('config', '${GA_ID}');
</script>`;
assert.equal(embedSnippet('googleAnalytics', GOOGLE_PASTE), gaSnippet);
assert.equal(embedSnippet('googleAnalytics', GOOGLE_PASTE.replace(/\n/g, ' ')), gaSnippet);  // pasted into a one-line box
assert.equal(embedSnippet('googleAnalytics', GOOGLE_PASTE.replace('</script>', 'alert(1)</script>')), gaSnippet);  // extra code is dropped
for (const bad of ['', SITE, 'UA-12345678-1', 'G-', 'G-AB12"><b>', 'AW-123456789', 'GTM-ABC1234']) {
  assert.equal(embedSnippet('googleAnalytics', bad), null, bad);
}
// Only the ID is kept, so nothing after it reaches the page.
assert.equal(embedSnippet('googleAnalytics', `https://www.googletagmanager.com/gtag/js?id=${GA_ID}'-alert(1)-'`), gaSnippet);
assert.equal(CONNECTOR_DEFINITIONS.googleAnalytics.isValidKey('G-AB12CD34EF'), true);
saveConnectors({ ...NOTHING, googleAnalytics: { enabled: true, key: ` ${GA_ID} ` } });
assert.equal(connectorStatus('googleAnalytics'), 'connected');
assert.deepEqual(getActiveConnectors(), [{ id: 'googleAnalytics', key: GA_ID }]);
saveConnectors({ ...NOTHING, googleAnalytics: { enabled: true, key: 'UA-1234-1' } });
assert.equal(connectorStatus('googleAnalytics'), 'needs-key');
const ga = [{ id: 'googleAnalytics', key: GA_ID }];
for (const mode of ['website', 'app', 'game']) {
  const prompt = buildHtmlSystemPrompt(mode, ga);
  assert.ok(prompt.includes(`EVERY HTML page, once, character for character:\n${gaSnippet}\n`), mode);
  assert.match(prompt, /Consent Mode/);
}
assert.match(buildAskConnectorNote(ga, 'website'), /Google Analytics/);
saveConnectors(NOTHING);

// tawk.to: the widget code as its dashboard shows it; only the two IDs are kept.
const TAWK = `<!--Start of Tawk.to Script-->
<script type="text/javascript">
var Tawk_API=Tawk_API||{}, Tawk_LoadStart=new Date();
(function(){
var s1=document.createElement("script"),s0=document.getElementsByTagName("script")[0];
s1.async=true;
s1.src='https://embed.tawk.to/64f1a2b3c4d5e6f708192a3b/1habc2def';
s1.charset='UTF-8';
s1.setAttribute('crossorigin','*');
s0.parentNode.insertBefore(s1,s0);
})();
</script>
<!--End of Tawk.to Script-->`;
const tawk = embedSnippet('tawkto', TAWK);
assert.ok(tawk.includes("s1.src='https://embed.tawk.to/64f1a2b3c4d5e6f708192a3b/1habc2def';"), tawk);
assert.ok(tawk.startsWith('<!--Start of Tawk.to Script-->\n<script>') && tawk.endsWith('<!--End of Tawk.to Script-->'));
assert.equal(embedSnippet('tawkto', TAWK.replace('</script>', 'alert(1)</script>')), tawk);  // extra code is dropped
assert.equal(embedSnippet('tawkto', 'https://embed.tawk.to/64f1a2b3c4d5e6f708192a3b/default'), tawk.replace('1habc2def', 'default'));
assert.ok(!embedSnippet('tawkto', "https://embed.tawk.to/64f1a2b3c4d5e6f708192a3b/x';alert(1);//").includes('alert'));
for (const bad of ['', SITE, 'https://embed.tawk.to/64f1a2b3c4d5e6f708192a3b',
  'http://embed.tawk.to/64f1a2b3c4d5e6f708192a3b/default', 'https://embed.tawk.to.evil.com/64f1a2b3c4d5e6f708192a3b/default']) {
  assert.equal(embedSnippet('tawkto', bad), null, bad);
}
const chat = [{ id: 'tawkto', key: TAWK }];
assert.ok(buildHtmlSystemPrompt('website', chat).includes(`just before </body> of EVERY HTML page, once, character for character:\n${tawk}\n`));
assert.match(buildHtmlSystemPrompt('app', chat), /embed\.tawk\.to/);
assert.equal(buildHtmlSystemPrompt('game', chat), buildHtmlSystemPrompt('game'));  // a chat bubble would cover play

// Square: payment links, one per line with an optional name, also found in
// Square's button code. Secrets are refused even next to a valid link.
{
  const square = CONNECTOR_DEFINITIONS.square;
  const LINK = 'https://square.link/u/AbC123xy';
  assert.deepEqual(squareLinks(LINK), [{ name: '', url: LINK }]);
  assert.deepEqual(
    squareLinks(`T-shirt - ${LINK}\nMug: https://square.link/u/DeF456zw?src=embed\n${LINK}`),
    [{ name: 'T-shirt', url: LINK }, { name: 'Mug', url: 'https://square.link/u/DeF456zw' }],
  );
  assert.deepEqual(squareLinks(`<a target="_blank" href="${LINK}?src=embed">Buy now</a>`), [{ name: '', url: LINK }]);
  assert.deepEqual(squareLinks(`https://example.com ${LINK}`), [{ name: '', url: LINK }]);
  const longForm = 'https://checkout.square.site/merchant/ML123ABC/checkout/XYZ789AB';
  assert.deepEqual(squareLinks(longForm), [{ name: '', url: longForm }]);
  for (const bad of ['http://square.link/u/AbC123xy', `${LINK}-x`, 'https://square.link.evil.com/u/AbC123xy', 'https://evil.com/?square.link/u/AbC123xy', 'buy my shirt']) {
    assert.equal(square.isValidKey(bad), false, bad);
  }
  assert.ok(square.isValidKey(LINK));
  for (const secret of ['EAAAl1234567890abcdefghijklmnopqrstu', 'sq0csp-abc123', 'sq0atp-abc123']) {
    assert.equal(square.isValidKey(`${secret}\n${LINK}`), false, secret);
    assert.ok(square.looksSecret(secret), secret);
  }
  assert.equal(square.looksSecret(LINK), false);
  assert.equal(squareLinks(Array.from({ length: 25 }, (_, i) => `https://square.link/u/Link${String(i).padStart(4, '0')}`).join('\n')).length, 20);

  const directive = buildConnectorDirective([{ id: 'square', key: `T-shirt ${LINK}` }], 'website');
  assert.match(directive, /T-shirt: https:\/\/square\.link\/u\/AbC123xy/);
  assert.match(directive, /target="_blank"/);
  assert.equal(buildConnectorDirective([{ id: 'square', key: LINK }], 'game'), '');
}

// Pollinations: losing the sign-in (sign-out, expiry) also switches it off.
{
  saveConnectors({ pollinations: { enabled: true, account: 'octo' } });
  assert.equal(connectorStatus('pollinations'), 'connected');
  savePollinationsAccount('');
  assert.equal(loadConnectors().pollinations.enabled, false);
  assert.equal(connectorStatus('pollinations'), 'off');
  savePollinationsAccount('octo');
  assert.equal(connectorStatus('pollinations'), 'off', 'signing in again doesn’t switch it on by itself');
  saveConnectors({});
}

// Games get Pollinations too, with an exception to their "no external images"
// rule, or the model keeps drawing the picture in code.
{
  const pollinations = [{ id: 'pollinations', key: 'visitors' }];
  assert.match(buildHtmlSystemPrompt('game', pollinations), /gen\.pollinations\.ai\/image/);
  assert.match(buildConnectorDirective(pollinations, 'game'), /one exception to the "no external image assets" rule/);
  assert.doesNotMatch(buildConnectorDirective(pollinations, 'website'), /no external image assets/);
}

// Questions are answered without the build prompt, so they get a note saying
// which connectors are on, or the model claims it can't use Pollinations.
{
  assert.equal(buildAskConnectorNote([], 'app'), '');
  assert.equal(buildAskConnectorNote([{ id: 'square', key: 'x' }], 'game'), '');
  const ask = buildAskConnectorNote([{ id: 'pollinations', key: 'visitors' }], 'website');
  assert.match(ask, /Pollinations/);
  assert.match(ask, /Never say Pollinations can't be used/);
  assert.match(ask, /switch to Build mode/);
  assert.match(buildAskConnectorNote([{ id: 'pollinations', key: 'visitors' }], 'app', true), /offer to do it/);
  assert.doesNotMatch(buildAskConnectorNote([{ id: 'umami', key: KEY }], 'app'), /Pollinations/);
}

// Every connector carries the text its "How it works" dialog shows, its
// settings page wording and at least one prompt to copy into the chat, except
// Pixabay and AI Images, which the AI never uses directly.
for (const id of CONNECTOR_IDS) {
  const { about, page, prompts = [] } = CONNECTOR_DEFINITIONS[id];
  if (id === 'pixabay' || id === 'ai-images') assert.equal(CONNECTOR_DEFINITIONS[id].prompts, undefined, `${id}: no prompts`);
  else assert.ok(Array.isArray(prompts) && prompts.length > 0, `${id}: prompts`);
  for (const prompt of prompts) assert.ok(typeof prompt === 'string' && prompt.trim(), `${id}: prompt text`);
  assert.equal(new Set(prompts).size, prompts.length, `${id}: prompts are unique (they are React keys)`);
  // Sign-in connectors (Pollinations) have no key box, so no key wording,
  // native ones (SEO) have no service to connect to, and server-key ones
  // (Pixabay) have their key checked by the service, not a local pattern.
  const fields = CONNECTOR_DEFINITIONS[id].native || CONNECTOR_DEFINITIONS[id].providerSearch || CONNECTOR_DEFINITIONS[id].aiImages
    ? ['enableDescription']
    : CONNECTOR_DEFINITIONS[id].keyless
      ? ['enableDescription', 'previewNote', 'connected']
    : CONNECTOR_DEFINITIONS[id].signIn
      ? ['enableDescription', 'signInHelp', 'connected', 'needsSignIn']
      : CONNECTOR_DEFINITIONS[id].serverKey
        ? ['enableDescription', 'keyHelp', 'keyLinkLabel', 'connected', 'needsKey']
        : ['enableDescription', 'keyHelp', 'keyLinkLabel', 'invalid', 'connected', 'needsKey'];
  for (const field of fields) {
    assert.ok(typeof page?.[field] === 'string' && page[field], `${id}: page.${field}`);
  }
  assert.ok(typeof about?.what === 'string' && about.what, `${id}: about.what`);
  // Google Sheets Backend lists its steps on its own page (SheetsConnector.jsx) instead.
  if (id === 'sheets') assert.equal(about.steps, undefined, 'sheets: steps live on its page');
  else assert.ok(Array.isArray(about.steps) && about.steps.length > 0, `${id}: about.steps`);
  assert.ok(!about.notes || Array.isArray(about.notes), `${id}: about.notes`);
}

// Puter has no key: on is connected, and the AI gets it with an empty key.
assert.equal(connectorStatus('puter'), 'off');
saveConnectors({ puter: { enabled: true, key: '' } });
assert.equal(connectorStatus('puter'), 'connected');
assert.deepEqual(getActiveConnectors(), [{ id: 'puter', key: '' }]);
{
  const puter = buildConnectorDirective([{ id: 'puter', key: '' }], 'app');
  assert.match(puter, /puter\.ai\.chat/);
  assert.match(puter, /puter\.kv\.set/);
  assert.match(puter, /Never add a Puter <script> tag/);
  assert.match(puter, /Powered by Puter/);
  assert.match(buildConnectorDirective([{ id: 'puter', key: '' }], 'game'), /no network requests/);
  assert.match(buildConnectorDirective([{ id: 'puter', key: '' }], 'website'), /static HTML/);
  assert.match(buildAskConnectorNote([{ id: 'puter', key: '' }], 'app'), /Puter connected/);
}
saveConnectors({});

// AI Images: on needs a saved key (any provider); it never reaches the AI.
assert.equal(connectorStatus('ai-images'), 'off');
saveConnectors({ 'ai-images': { enabled: true, key: '', keys: { gemini: '', openai: '', openrouter: '' } } });
assert.equal(connectorStatus('ai-images'), 'needs-key');
saveConnectors({ 'ai-images': { enabled: true, key: '', keys: { gemini: '', openai: 'abcd1234', openrouter: '' }, defaultProvider: 'gemini' } });
assert.equal(connectorStatus('ai-images'), 'connected');
assert.deepEqual(loadConnectors()['ai-images'].keys, { gemini: '', openai: '1234', openrouter: '' }, 'only the last four characters are kept');
assert.equal(loadConnectors()['ai-images'].defaultProvider, 'openai', 'the default is always a provider with a key');
assert.deepEqual(getActiveConnectors(), []);
saveConnectors({});

// Adding an AI image or a Pixabay photo turns My images on, once.
{
  const { enableMyImages } = await import('../src/lib/connectors.js');
  saveConnectors({});
  assert.equal(enableMyImages(), true);
  assert.equal(loadConnectors().images.enabled, true);
  assert.equal(enableMyImages(), false, 'already on: nothing to do');
  saveConnectors({});
}

// My images starts off like every connector, can be switched on, and never
// reaches the AI as a service.
assert.equal(connectorStatus('images'), 'off');
saveConnectors({ images: { enabled: true, key: '' } });
assert.equal(connectorStatus('images'), 'connected');
assert.deepEqual(getActiveConnectors(), []);

{
  const { setActiveGallery, getActiveGallery } = await import('../src/lib/galleryImages.js');
  const pic = { hash: 'a'.repeat(64), name: 'a.png', type: 'image/png' };
  saveConnectors({});
  setActiveGallery([pic, { ...pic, name: 'b.png', enabled: false }]);
  assert.deepEqual(getActiveGallery(), [], 'default off: the AI hears about no images');
  saveConnectors({ images: { enabled: true, key: '' } });
  assert.deepEqual(getActiveGallery().map((i) => i.name), ['a.png']);
  saveConnectors({ images: { enabled: false, key: '' } });
  assert.deepEqual(getActiveGallery(), [], 'switch off: the AI hears about no images');
  assert.doesNotMatch(buildHtmlSystemPrompt('app', [], getActiveGallery()), /USER IMAGES/);
  saveConnectors({ images: { enabled: true, key: '' } });
  assert.match(buildHtmlSystemPrompt('app', [], getActiveGallery()), /images\/a\.png/);
  assert.doesNotMatch(buildHtmlSystemPrompt('app', [], getActiveGallery()), /images\/b\.png/);
}

// Pixabay keeps its key server-side: connected once the server has a key
// (`keyHint`), a pasted key in `key` counts for nothing, and the AI never
// hears about it as a service (photos reach it through My images).
saveConnectors({ pixabay: { enabled: true, key: 'pasted', keyHint: '' } });
assert.equal(connectorStatus('pixabay'), 'needs-key');
saveConnectors({ pixabay: { enabled: true, key: '', keyHint: '1a2b' } });
assert.equal(connectorStatus('pixabay'), 'connected');
assert.equal(loadConnectors().pixabay.keyHint, '1a2b');
assert.deepEqual(getActiveConnectors(), []);
saveConnectors({ pixabay: { enabled: false, key: '', keyHint: '1a2b' } });
assert.equal(connectorStatus('pixabay'), 'off');
saveConnectors({});

// Tavily keeps its key the same way. It gives the AI a web_search tool rather
// than a directive, so it isn't an active connector either; a rejected key
// reported during a build clears the hint (saveTavilyKeyHint).
saveConnectors({ tavily: { enabled: true, key: 'tvly-pasted', keyHint: '' } });
assert.equal(connectorStatus('tavily'), 'needs-key');
saveConnectors({ tavily: { enabled: true, key: '', keyHint: '9z8y' } });
assert.equal(connectorStatus('tavily'), 'connected');
assert.deepEqual(getActiveConnectors(), []);
saveTavilyKeyHint('');
assert.equal(connectorStatus('tavily'), 'needs-key');
assert.equal(loadConnectors().tavily.enabled, true, 'a rejected key leaves the switch on');
saveConnectors({});

console.log('ok');

// SEO is native: on is all it takes, and it never reaches the always-on prompt
// text (its answers are sent once per save, see lib/seo.js).
saveConnectors({ seo: { enabled: true } });
assert.equal(CONNECTOR_DEFINITIONS.seo.native, true);
assert.equal(connectorStatus('seo'), 'connected');
assert.deepEqual(getActiveConnectors(), []);
assert.equal(buildAskConnectorNote([{ id: 'seo', key: '' }]), '');
assert.equal(buildConnectorDirective([{ id: 'seo', key: '' }]), '');
saveConnectors({ seo: { enabled: false } });
assert.equal(connectorStatus('seo'), 'off');
console.log('SEO connector checks passed');

// Provider web search: one extension per Settings → AI provider, all on by
// default (they only show the globe), switched off one by one, never sent to
// the AI as a connector directive.
{
  saveConnectors({});
  assert.deepEqual(PROVIDER_SEARCH_CONNECTORS.map((def) => def.providerSearch).sort(), ['anthropic', 'deepseek', 'gemini', 'openai', 'openrouter', 'xai']);
  for (const def of PROVIDER_SEARCH_CONNECTORS) {
    assert.equal(providerSearchConnectorFor(def.providerSearch).id, def.id);
    assert.equal(providerSearchEnabled(def.providerSearch), true, `${def.id} starts on`);
    assert.equal(connectorStatus(def.id), 'connected');
  }
  assert.equal(providerSearchEnabled(''), false);
  assert.equal(providerSearchEnabled('mistral'), false);
  let changes = 0;
  const off = onConnectorsChange(() => { changes++; });
  saveConnectors({ ...loadConnectors(), claudeSearch: { enabled: false, key: '' } });
  off();
  assert.equal(changes, 1);
  assert.equal(providerSearchEnabled('anthropic'), false);
  assert.equal(providerSearchEnabled('deepseek'), true);
  assert.deepEqual(getActiveConnectors(), []);
}

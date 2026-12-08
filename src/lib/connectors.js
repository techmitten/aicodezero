// Connectors: third-party services the user links in Settings → Extensions so
// the AI can wire them into new projects. Framework-free (llm.js reads it at
// generation time; the settings UI reads and writes it).
//
// Only public values live here. Web3Forms' access key is designed to sit in a
// page's HTML (it can only deliver mail to its owner's inbox), analytics
// tracking code can only add visits, and a Square Payment Link only lets people
// pay its owner, so they are kept in localStorage like the other settings and
// written into the generated code.
// Anything secret would need the main-process store the AI provider key uses.
// Pollinations is the one sign-in connector (`signIn: true`): its secret key
// lives in that kind of store (electron/server/pollinationsApi.js), and only
// the account name is kept here, as `account`. `aiPayer` says who pays for AI
// features in the user's sites: 'visitors' (their own Pollen) or 'site' (the
// user's `siteKey`). The site key is the exception to the rule above: it is
// written into every site anyway, so it is no more secret here than there.
// Pixabay (`serverKey: true`) takes a key the user pastes, but the key is
// personal, so it goes straight to the same kind of store
// (electron/server/pixabayApi.js) and only its last four characters are kept
// here, as `keyHint`. The AI never uses Pixabay directly: photos the user picks
// are added to My images, so getActiveConnectors leaves it out.
// Tavily is a server-key connector too, but for the AI: while it is connected
// the build agent gets a web_search tool (lib/webSearch.js) that searches
// through the server with the saved key. The tool carries its own
// instructions, so it isn't in CONNECTOR_DIRECTIVES either.
// Puter (`keyless: true`) has no key and no account here: it is connected as
// soon as it is on.
import { safeStorage } from './config.js';
import { POLLINATIONS_EARNINGS, POLLINATIONS_FEE_NOTE } from './pollinationsApp.js';
import { isSheetsScriptUrl } from './sheetsHelper.js';

export const CONNECTORS_KEY = 'orion-connectors';

// Web search through the AI provider's own search (lib/providerWeb.js,
// electron/server/webToolsApi.js): one tool (Settings → Tools) per provider
// (`providerSearch` is the provider's id in Settings → AI). They have no key:
// they use the AI provider's. Only the one whose provider is in use can be
// on; it is on by default unless the user switched it off (`enabled`, kept
// per provider), and the others show as Off. Being on only adds the globe to
// the chat box; the globe is what turns web search on for prompts. Read by the globe and by
// webSearch.js, never by CONNECTOR_DIRECTIVES, so getActiveConnectors leaves
// them out.
const providerSearchConnector = ({ id, provider, providerName, name, engine, price, pageReads = false, homeUrl, notes = [] }) => ({
  id,
  name,
  tagline: `Web search while you use ${providerName}.`,
  description: `While ${providerName} is your AI provider, the AI can search the web with ${engine} for real facts, such as a business’s opening hours or current news, instead of guessing. It uses the same ${providerName} key as your builds.`,
  providerSearch: provider,
  homeUrl,
  homeLinkLabel: `Read about ${engine}`,
  prompts: [
    'Search the web for the address, opening hours and phone number of my business and add them to the contact section.',
    'Look up the latest news about this topic and add a short “What’s new” section.',
    'Search the web for the current way to embed a Google Map and add one with my address to the contact section.',
  ],
  page: {
    enableDescription: `Adds the web search globe to the chat box while ${providerName} is your AI provider. Search starts on (the globe is red); click the globe to turn it off for your prompts. Switch this tool off to remove the globe and turn search off completely.`,
  },
  about: {
    what: `${engine} lets the AI look things up on the web while it builds${pageReads ? ' and read whole pages' : ''}, using your ${providerName} key. It works only while ${providerName} is your AI provider in Settings → AI.`,
    steps: [
      `Choose ${providerName} in Settings → AI. AI Code Zero detects it and switches this tool on, and its card says “In use”. While you use another provider, it shows as Off.`,
      'Being in use adds the globe button to the chat box. Web search starts on, and the globe is red while it is.',
      'Click the globe to turn web search off for your prompts, and again to turn it back on. It stays the way you leave it.',
      'To remove the globe from the chat box, switch this tool off. It stays off for this provider until you switch it on again.',
      'Ask for something that needs real or current facts, for example “add the opening hours of Blue Door Café in Portland”. The chat shows “Searching the web…” while the AI looks it up.',
    ],
    notes: [
      `Each search costs ${price}, charged by ${providerName} to the same key, on top of the usual tokens. The AI searches only when a request needs it, at most ${pageReads ? '5 times and 3 page reads' : '3 times'} per request.`,
      ...notes,
      'Only the AI’s search words go to the search, never your project’s code.',
      'Search results can be wrong or out of date. Check important facts, like prices and opening hours, before you publish.',
      'If the Tavily extension is connected, it is used for searching instead.',
      'It doesn’t work with a custom endpoint, only with the provider’s own.',
    ],
  },
});

export const PROVIDER_SEARCH_CONNECTORS = [
  providerSearchConnector({ id: 'deepseekSearch', provider: 'deepseek', providerName: 'DeepSeek', name: 'DeepSeek Web Search', engine: 'DeepSeek Search', price: 'a fraction of a cent ($0.75 per 1,000)', pageReads: true, homeUrl: 'https://api-docs.deepseek.com/', notes: ['The AI can also read a whole web page, for example one the user names, at the same price.'] }),
  providerSearchConnector({ id: 'claudeSearch', provider: 'anthropic', providerName: 'Anthropic', name: 'Claude Web Search', engine: 'Claude’s web search tool', price: 'about a cent ($10 per 1,000)', homeUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool', notes: ['Your Claude model must support web search (Claude 4.5 and later do). An organization admin can also switch web search off in the Claude Console.'] }),
  providerSearchConnector({ id: 'openaiSearch', provider: 'openai', providerName: 'OpenAI', name: 'OpenAI Web Search', engine: 'OpenAI web search', price: 'about a cent', homeUrl: 'https://developers.openai.com/api/docs/guides/tools-web-search', notes: ['Your OpenAI model must support web search in the Responses API (GPT-5 models do).'] }),
  providerSearchConnector({ id: 'geminiSearch', provider: 'gemini', providerName: 'Gemini', name: 'Gemini Google Search', engine: 'Grounding with Google Search', price: 'about $0.014 after Google’s free monthly allowance', homeUrl: 'https://aistudio.google.com/docs/google-search', notes: ['Your Gemini model must support Google Search grounding (Gemini 2.5 and later do).'] }),
  providerSearchConnector({ id: 'grokSearch', provider: 'xai', providerName: 'xAI', name: 'Grok Web Search', engine: 'Grok web search', price: 'xAI’s web search price', homeUrl: 'https://docs.x.ai/docs/guides/tools/search-tools', notes: ['Your Grok model must support web search (Grok 4 and later do).'] }),
  providerSearchConnector({ id: 'openrouterSearch', provider: 'openrouter', providerName: 'OpenRouter', name: 'OpenRouter Web Search', engine: 'OpenRouter web search', price: 'from $0.007, depending on the model', homeUrl: 'https://openrouter.ai/docs/guides/features/web-search' }),
];


// The key Web3Forms emails to the user, and an Umami website ID: both UUIDs.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A comma-separated list of hostnames (Plausible's data-domain, Umami's data-domains).
const DOMAINS_RE = /^[a-z0-9.-]+(,[a-z0-9.-]+)*$/i;

// The <script> tags in a pasted snippet, as lowercase-named attribute maps.
const scriptTags = (html) => [...html.matchAll(/<script\b([^>]*)>/gi)].map(([, attrs]) => Object.fromEntries(
  [...attrs.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)]
    .map(([, name, dq, sq, bare]) => [name.toLowerCase(), (dq ?? sq ?? bare).trim()]),
));

// An https URL safe to write back into an attribute, or null. The URL parser
// percent-encodes quotes and angle brackets; the final check is a backstop.
const safeHttpsUrl = (value) => {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return /["'<>\s`]/.test(url.href) ? null : url.href;
  } catch { return null; }
};

// The analytics snippets are rebuilt from the few values they need instead of
// passing the paste on, so nothing else the user pasted reaches the AI or the
// generated code. Both accept self-hosted servers. null when unusable.
const umamiSnippet = (input) => {
  if (UUID_RE.test(input)) return `<script defer src="https://cloud.umami.is/script.js" data-website-id="${input.toLowerCase()}"></script>`;
  const tag = scriptTags(input).find((attrs) => attrs['data-website-id']);
  const src = tag && safeHttpsUrl(tag.src || '');
  if (!src || !UUID_RE.test(tag['data-website-id'])) return null;
  let extra = '';
  const hostUrl = tag['data-host-url'] && safeHttpsUrl(tag['data-host-url']);
  if (hostUrl) extra += ` data-host-url="${hostUrl.replace(/\/$/, '')}"`;
  if (DOMAINS_RE.test(tag['data-domains'] || '')) extra += ` data-domains="${tag['data-domains']}"`;
  return `<script defer src="${src}" data-website-id="${tag['data-website-id'].toLowerCase()}"${extra}></script>`;
};

// Plausible's current snippet is a per-site script (/js/pa-<id>.js) plus an
// init stub (the stub is Plausible's own, from its web-snippet.js). The older
// one is any script with data-domain. Init options in a pasted snippet are
// dropped: the defaults suit generated sites.
const PLAUSIBLE_INIT = '<script>window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init()</script>';
const isPlausibleSiteScript = (url) => /\/js\/pa-[\w-]+\.js$/.test(new URL(url).pathname);
const plausibleSnippet = (input) => {
  const bare = safeHttpsUrl(input);
  if (bare) return isPlausibleSiteScript(bare) ? `<script async src="${bare}"></script>\n${PLAUSIBLE_INIT}` : null;
  for (const tag of scriptTags(input)) {
    const src = safeHttpsUrl(tag.src || '');
    if (!src) continue;
    if (isPlausibleSiteScript(src)) return `<script async src="${src}"></script>\n${PLAUSIBLE_INIT}`;
    if (DOMAINS_RE.test(tag['data-domain'] || '')) return `<script defer data-domain="${tag['data-domain']}" src="${src}"></script>`;
  }
  return null;
};

// Google Analytics: the Google tag ID, a GA4 measurement ID (G-XXXXXXXXXX) or
// a Google tag ID (GT-XXXXXXX). The user pastes the ID or the whole gtag.js
// snippet from Google; only the ID is kept, and the snippet is Google's
// standard one. An ID is letters and digits only, so it is safe inside both
// the URL and the quoted string.
const GOOGLE_TAG_ID_RE = /^(?:G|GT)-[A-Z0-9]{4,20}$/;
export const googleTagId = (input) => {
  const value = input.trim().toUpperCase();
  if (GOOGLE_TAG_ID_RE.test(value)) return value;
  const match = input.match(/googletagmanager\.com\/gtag\/js\?id=((?:G|GT)-[A-Za-z0-9]{4,20})(?![\w-])/)
    || input.match(/gtag\(\s*['"]config['"]\s*,\s*['"]((?:G|GT)-[A-Za-z0-9]{4,20})['"]/);
  return match ? match[1].toUpperCase() : null;
};
const googleAnalyticsSnippet = (input) => {
  const id = googleTagId(input);
  if (!id) return null;
  return `<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=${id}"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());

  gtag('config', '${id}');
</script>`;
};

// tawk.to's widget code loads https://embed.tawk.to/<property ID>/<widget ID>
// (the widget ID is often "default"). The IDs are all the paste is used for;
// the rest is tawk.to's standard loader. The IDs can't contain a quote, so
// they're safe inside its single-quoted string.
const TAWK_URL_RE = /https:\/\/embed\.tawk\.to\/([A-Za-z0-9]{8,40})\/([A-Za-z0-9_-]{1,40})(?![\w/-])/;
const tawkSnippet = (input) => {
  const match = input.match(TAWK_URL_RE);
  if (!match) return null;
  return `<!--Start of Tawk.to Script-->
<script>
var Tawk_API=Tawk_API||{}, Tawk_LoadStart=new Date();
(function(){
var s1=document.createElement("script"),s0=document.getElementsByTagName("script")[0];
s1.async=true;
s1.src='https://embed.tawk.to/${match[1]}/${match[2]}';
s1.charset='UTF-8';
s1.setAttribute('crossorigin','*');
s0.parentNode.insertBefore(s1,s0);
})();
</script>
<!--End of Tawk.to Script-->`;
};

// Square Payment Links: https://square.link/u/<id>, or the older long form
// https://checkout.square.site/merchant/<id>/checkout/<id>. Each line holds one
// link, optionally after the name of what it sells ("T-shirt https://…"), and
// links are also found inside Square's button code. Query strings (the button
// code adds ?src=embed) are dropped. Names can't hold markup, quotes or
// another address, since they go into the AI's instructions.
const SQUARE_URL_RE = /https:\/\/(?:square\.link\/u\/[A-Za-z0-9]{4,40}|checkout\.square\.site\/merchant\/[A-Za-z0-9]{4,40}\/checkout\/[A-Za-z0-9]{4,40})(?![\w-])/g;
const MAX_SQUARE_LINKS = 20;
export const squareLinks = (input) => {
  const links = [];
  for (const line of input.split('\n')) {
    for (const match of line.matchAll(SQUARE_URL_RE)) {
      if (links.length === MAX_SQUARE_LINKS || links.some((link) => link.url === match[0])) continue;
      const before = line.slice(0, match.index);
      const name = /[<>"'`]|:\/\//.test(before) ? '' : before.replace(/[\s:|=,–—-]+$/, '').trim().slice(0, 60);
      links.push({ name, url: match[0] });
    }
  }
  return links;
};

// Square's secret credentials: access tokens (EAAA…, or sq0atp- on old
// accounts) and application secrets (sq0csp-). Pasting one is refused with its
// own warning, since it would end up in every page.
const looksLikeSquareSecret = (input) => /\bEAAA[\w-]{20,}|\bsq0(?:atp|csp)-/.test(input);

// The code to put in every page for an analytics or chat connector, or null.
export const embedSnippet = (id, key) => {
  if (id === 'umami') return umamiSnippet(key);
  if (id === 'plausible') return plausibleSnippet(key);
  if (id === 'googleAnalytics') return googleAnalyticsSnippet(key);
  if (id === 'tawkto') return tawkSnippet(key);
  return null;
};

const ANALYTICS_PROMPTS = (name) => [
  `Add my connected ${name} analytics to every page.`,
  `Update the ${name} tracking code on every page to match my connected ${name} account.`,
];

const ANALYTICS_NOTES = (name) => [
  'Visits from the AI Code Zero preview, including the AI’s own testing, are not counted. Your exported pages count every visitor once they are online.',
  'The tracking code is written into every page and any HTML you export. That is how it is designed: anyone who sees it can only add visits to your stats, not read them.',
  `Projects built before you connected don’t change on their own. Copy a prompt from this page into the builder chat to add ${name} to one.`,
  `${name} uses no cookies, so the AI doesn’t add a cookie banner for it. Check the privacy rules where you live if you are unsure.`,
  `${name} is a separate service with its own plans and limits.`,
];

// The providers the AI Images extension takes a key for (lib/aiImages.js has
// their names and links).
export const AI_IMAGE_PROVIDER_IDS = ['gemini', 'openai', 'openrouter'];

export const CONNECTOR_DEFINITIONS = {
  web3forms: {
    id: 'web3forms',
    name: 'Web3Forms',
    tagline: 'Email form submissions to you',
    description: 'A form backend. Contact, signup and booking forms in your websites and apps send their entries to your inbox.',
    keyLabel: 'Access key',
    keyPlaceholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
    keyUrl: 'https://web3forms.com',
    homeUrl: 'https://web3forms.com/',
    homeLinkLabel: 'Visit the Web3Forms website',
    isValidKey: (key) => UUID_RE.test(key),
    // Text for the settings page (ConnectorsSettings.jsx).
    page: {
      enableDescription: 'Forms the AI builds will send their entries to your email through Web3Forms.',
      keyHelp: 'Enter your public access key. It is meant to sit in a website’s code and only sends mail to your inbox, so it is safe to share.',
      keyLinkLabel: 'Get a free key',
      invalid: 'That doesn’t look like an access key. It has 36 characters, in the form xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.',
      connected: 'Connected. Websites and apps you build or edit from now on will use it for their forms.',
      needsKey: 'Add your key to finish setting up.',
    },
    // Shown by the "How it works" dialog on the connector's settings page.
    // Every connector needs one; keep it plain-language and in step with docs.
    // Ready-made requests the user copies into the builder chat (shown on the
    // settings page). They only work once the connector is connected.
    prompts: [
      'Make the contact form send its entries to my email using my connected Web3Forms account.',
      'Add a contact page with a form that emails me through my connected Web3Forms account.',
      'Add a newsletter signup form that sends each new signup to my email with Web3Forms.',
    ],
    about: {
      what: 'Web3Forms lets the forms in your websites and apps email their entries to you, so a contact form works without you building or paying for a server.',
      steps: [
        'Sign up for free at web3forms.com with the email address you want entries sent to. Web3Forms emails you an access key.',
        'Turn on Web3Forms here and paste the access key into the Access key box.',
        'From then on, when the AI builds or edits a Responsive Website or a Mobile & Web App, it sets up contact, signup and booking forms to use your key.',
        'When someone fills in one of those forms and presses send, the entry goes to Web3Forms, which emails it to you. The form shows a message on the page saying it was sent, or what went wrong.',
      ],
      notes: [
        'Forms send real emails from the preview too, so a test entry there lands in your inbox.',
        'Your access key is written into the code of your forms and any HTML you export. That is how Web3Forms is designed: the key can only send email to your own inbox.',
        'Projects built before you connected don’t change on their own. Copy a prompt from this page into the builder chat to add Web3Forms to one.',
        'The Browser Game studio doesn’t use it.',
        'Web3Forms is a separate service with its own free plan and limits.',
      ],
    },
  },
  umami: {
    id: 'umami',
    name: 'Umami',
    tagline: 'Count visitors to your sites',
    description: 'Privacy-friendly visitor stats. See how many people visit your websites and apps, which pages they view and where they come from.',
    keyLabel: 'Tracking code or website ID',
    keyPlaceholder: '<script defer src="https://cloud.umami.is/script.js" data-website-id="…"></script>',
    keyUrl: 'https://umami.is',
    homeUrl: 'https://github.com/umami-software/umami',
    homeLinkLabel: 'Umami on GitHub (free to self-host)',
    multiline: true,
    isValidKey: (key) => umamiSnippet(key) !== null,
    page: {
      enableDescription: 'Websites, apps and games the AI builds will report their visits to your Umami dashboard.',
      keyHelp: 'In Umami, open your website’s settings, copy the tracking code and paste it here. Umami Cloud users can paste just the website ID. Self-hosted Umami works too.',
      keyLinkLabel: 'Sign up for Umami',
      invalid: 'That doesn’t look like Umami tracking code. Paste the whole <script> tag from your website’s settings in Umami, or its 36-character website ID.',
      connected: 'Connected. Websites, apps and games you build or edit from now on will include your tracking code.',
      needsKey: 'Add your tracking code to finish setting up.',
    },
    prompts: ANALYTICS_PROMPTS('Umami'),
    about: {
      what: 'Umami counts the visitors to your websites, apps and games and shows them on a dashboard: how many people came, which pages they viewed, and which sites and countries they came from. It doesn’t use cookies or collect personal data.',
      steps: [
        'Sign up at umami.is (it has a free plan) or use your own Umami server, and add your website there.',
        'Open the website’s settings in Umami and copy its tracking code.',
        'Turn on Umami here and paste the tracking code into the box.',
        'From then on, when the AI builds or edits a project in any studio, it adds the tracking code to every page.',
        'Put your project online. Each visit then shows up on your Umami dashboard.',
      ],
      notes: ANALYTICS_NOTES('Umami'),
    },
  },
  plausible: {
    id: 'plausible',
    name: 'Plausible',
    tagline: 'Count visitors to your sites',
    description: 'Privacy-friendly visitor stats. See how many people visit your websites and apps, which pages they view and where they come from.',
    keyLabel: 'Tracking code',
    keyPlaceholder: '<script async src="https://plausible.io/js/pa-….js"></script>',
    keyUrl: 'https://plausible.io',
    homeUrl: 'https://github.com/plausible/community-edition',
    homeLinkLabel: 'Plausible Community Edition on GitHub (free to self-host)',
    multiline: true,
    isValidKey: (key) => plausibleSnippet(key) !== null,
    page: {
      enableDescription: 'Websites, apps and games the AI builds will report their visits to your Plausible dashboard.',
      keyHelp: 'In Plausible, open your site’s settings, copy the tracking code from the Site installation section and paste all of it here. Self-hosted Plausible works too.',
      keyLinkLabel: 'Sign up for Plausible',
      invalid: 'That doesn’t look like Plausible tracking code. Paste everything from the Site installation section of your site’s settings in Plausible.',
      connected: 'Connected. Websites, apps and games you build or edit from now on will include your tracking code.',
      needsKey: 'Add your tracking code to finish setting up.',
    },
    prompts: ANALYTICS_PROMPTS('Plausible'),
    about: {
      what: 'Plausible counts the visitors to your websites, apps and games and shows them on a dashboard: how many people came, which pages they viewed, and which sites and countries they came from. It doesn’t use cookies or collect personal data.',
      steps: [
        'Sign up at plausible.io (a paid service with a free trial) or use your own Plausible server, and add your site there, using the web address it will have once it is online.',
        'Open the site’s settings in Plausible and copy the tracking code from the Site installation section.',
        'Turn on Plausible here and paste the tracking code into the box.',
        'From then on, when the AI builds or edits a project in any studio, it adds the tracking code to every page.',
        'Put your project online at that address. Each visit then shows up on your Plausible dashboard.',
      ],
      notes: ANALYTICS_NOTES('Plausible'),
    },
  },
  googleAnalytics: {
    id: 'googleAnalytics',
    name: 'Google Analytics',
    tagline: 'Count visitors to your sites',
    description: 'Free visitor stats from Google. See how many people visit your websites and apps, which pages they view and where they come from.',
    keyLabel: 'Google tag ID',
    keyPlaceholder: 'G-XXXXXXXXXX',
    keyUrl: 'https://analytics.google.com',
    homeUrl: 'https://support.google.com/analytics/answer/9304153',
    homeLinkLabel: 'Google’s guide to setting up Analytics',
    isValidKey: (key) => googleTagId(key) !== null,
    page: {
      enableDescription: 'Websites, apps and games the AI builds will report their visits to your Google Analytics account.',
      keyHelp: 'Enter your Google tag ID. In Google Analytics, open Admin, then Data streams, choose your web stream and copy its Measurement ID (it starts with G-). You can also paste the whole Google tag code.',
      keyLinkLabel: 'Open Google Analytics',
      invalid: 'That doesn’t look like a Google tag ID. It starts with G- (or GT-), followed by letters and numbers, like G-AB12CD34EF.',
      connected: 'Connected. Websites, apps and games you build or edit from now on will include your Google tag.',
      needsKey: 'Add your Google tag ID to finish setting up.',
    },
    prompts: [
      ...ANALYTICS_PROMPTS('Google Analytics'),
      'Add a cookie consent banner that only turns on Google Analytics after a visitor accepts.',
    ],
    about: {
      what: 'Google Analytics counts the visitors to your websites, apps and games and shows them in your Google Analytics account: how many people came, which pages they viewed, and which sites and countries they came from. All you need is your Google tag ID.',
      steps: [
        'Sign in at analytics.google.com with your Google account (it’s free) and create a property for your site. Add a Web data stream, using the web address your site will have once it is online.',
        'Copy the stream’s Measurement ID. It starts with G-, and it is your Google tag ID.',
        'Turn on Google Analytics here and paste the ID into the Google tag ID box.',
        'From then on, when the AI builds or edits a project in any studio, it adds your Google tag to every page.',
        'Put your project online. Visits then show up in Google Analytics, first in its Realtime report.',
      ],
      notes: [
        'Visits from the AI Code Zero preview, including the AI’s own testing, are not counted: the preview doesn’t load the Google tag. Your exported pages count every visitor once they are online.',
        'The Google tag is written into every page and any HTML you export. That is how Google designed it: anyone who sees your tag ID can only add visits to your stats, not read them.',
        'Projects built before you connected don’t change on their own. Copy a prompt from this page into the builder chat to add Google Analytics to one.',
        'Google Analytics uses cookies. In some places, such as the EU and UK, you must ask visitors before using them. The AI doesn’t add a cookie banner unless you ask: copy the cookie banner prompt from this page if you need one.',
        'Google Analytics is a Google service with its own terms and limits.',
      ],
    },
  },
  tawkto: {
    id: 'tawkto',
    name: 'tawk.to',
    tagline: 'Live chat with your visitors',
    description: 'A free live chat bubble. Visitors to your websites and apps can message you, and you reply from the tawk.to dashboard or app.',
    keyLabel: 'Widget code',
    keyPlaceholder: '<!--Start of Tawk.to Script--> … <!--End of Tawk.to Script-->',
    keyUrl: 'https://www.tawk.to',
    multiline: true,
    isValidKey: (key) => tawkSnippet(key) !== null,
    page: {
      enableDescription: 'Websites and apps the AI builds will show a tawk.to chat bubble so visitors can message you.',
      keyHelp: 'In tawk.to, open Administration, then Chat Widget, copy the Widget Code and paste all of it here.',
      keyLinkLabel: 'Sign up for tawk.to',
      invalid: 'That doesn’t look like tawk.to widget code. Paste everything from the Widget Code box in tawk.to, from <!--Start of Tawk.to Script--> to <!--End of Tawk.to Script-->.',
      connected: 'Connected. Websites and apps you build or edit from now on will show your chat bubble.',
      needsKey: 'Add your widget code to finish setting up.',
    },
    prompts: [
      'Add my connected tawk.to chat bubble to every page.',
      'Add a “Chat with us” button that opens my tawk.to chat.',
      'Move anything in the bottom-right corner so it doesn’t cover the tawk.to chat bubble.',
    ],
    about: {
      what: 'tawk.to adds a chat bubble to the corner of your websites and apps. Visitors click it to message you, and you answer them live from the tawk.to dashboard or its phone app. When you are away, their messages wait for you there.',
      steps: [
        'Sign up for free at tawk.to and create a property for your website.',
        'In tawk.to, open Administration, then Chat Widget, and copy the Widget Code.',
        'Turn on tawk.to here and paste the widget code into the box.',
        'From then on, when the AI builds or edits a Responsive Website or a Mobile & Web App, it adds the chat bubble to every page and keeps the bottom-right corner free for it.',
        'When a visitor sends a message, it appears in your tawk.to dashboard and app, where you can reply.',
      ],
      notes: [
        'The chat bubble works in the preview too, so a message you send there reaches your tawk.to dashboard, and preview visits show up there as visitors.',
        'Your widget code is written into every page and any HTML you export. That is how tawk.to is designed: it only lets people chat with you.',
        'Projects built before you connected don’t change on their own. Copy a prompt from this page into the builder chat to add tawk.to to one.',
        'tawk.to uses cookies to remember chats, so where the law requires it, your site may need a cookie notice.',
        'The Browser Game studio doesn’t use it.',
        'tawk.to is a separate service, free to use, with optional paid extras.',
      ],
    },
  },
  square: {
    id: 'square',
    name: 'Square',
    tagline: 'Take payments',
    description: 'Online payments. Buy, order and donate buttons in your websites and apps open your Square checkout, where people pay you by card, Apple Pay or Google Pay.',
    keyLabel: 'Payment links',
    keyPlaceholder: 'T-shirt https://square.link/u/AbC123xy\nMug https://square.link/u/DeF456zw',
    keyUrl: 'https://squareup.com/payment-links',
    multiline: true,
    isValidKey: (key) => !looksLikeSquareSecret(key) && squareLinks(key).length > 0,
    // Shown instead of `page.invalid` when the paste looks like a secret.
    looksSecret: looksLikeSquareSecret,
    page: {
      enableDescription: 'Buy and pay buttons in websites and apps the AI builds will open your Square checkout.',
      keyHelp: 'In the Square Dashboard, create a payment link, click Copy link and paste it here. To sell several things, put each one on its own line with its name before the link, like “T-shirt https://square.link/u/…”.',
      keyLinkLabel: 'Learn about Square Payment Links',
      invalid: 'That doesn’t look like a Square payment link. It starts with https://square.link/u/. Copy it from Payment links in the Square Dashboard.',
      secret: 'That looks like a secret Square access token. Never paste it here or anywhere public. AI Code Zero only needs your payment links, which start with https://square.link/u/. If you shared the token anywhere, replace it in the Square Developer Console.',
      connected: 'Connected. Buy and pay buttons in websites and apps you build or edit from now on will open your Square checkout.',
      needsKey: 'Add a payment link to finish setting up.',
    },
    prompts: [
      'Add a “Pay now” button to accept payments through my connected Square account.',
      'Add a “Buy now” button that takes people to my Square checkout.',
      'Add a shop section with a “Buy” button for each of my Square payment links.',
      'Add a “Donate” button that uses my Square payment link.',
    ],
    about: {
      what: 'Square takes payments for you. You create a payment link in Square for each thing you sell, and the buttons in your websites and apps open it. People pay on Square’s own checkout page by card, Apple Pay or Google Pay, and the money goes to your Square account.',
      steps: [
        'Sign up at squareup.com, or sign in to the Square Dashboard if you already use Square.',
        'Open Payment links in the Square Dashboard (type “payment links” in its search box if you can’t see it) and create a link: a payment, an item, a donation or an event. Square asks for the name and price there.',
        'Click Copy link.',
        'Turn on Square here and paste the link into the box. To sell several things, add one link per line, each with its name in front.',
        'From then on, when the AI builds or edits a Responsive Website or a Mobile & Web App, its buy, order, pay and donate buttons open your Square checkout.',
      ],
      notes: [
        'Payments are real, including from the preview. In the desktop app, the checkout opens in your normal web browser.',
        'Prices are set in Square. To change one, edit the payment link in Square; your website doesn’t need to change.',
        'Your payment links are written into your pages and any HTML you export. That is how they are designed: a link only lets people pay you.',
        'AI Code Zero never needs your Square access token or any other secret. Don’t paste one here.',
        'Projects built before you connected don’t change on their own. Copy a prompt from this page into the builder chat to add Square to one.',
        'The Browser Game studio doesn’t use it.',
        'Square is a separate service. It charges a fee on each payment.',
      ],
    },
  },
  pollinations: {
    id: 'pollinations',
    name: 'Pollinations',
    tagline: 'AI images and AI features',
    description: 'Open-source AI image and text generation. Ask the AI for generated images in your projects, or for AI features like a chatbot or an image generator.',
    signIn: true,
    keyUrl: 'https://enter.pollinations.ai',
    homeUrl: 'https://github.com/pollinations/pollinations',
    homeLinkLabel: 'Pollinations on GitHub (open source)',
    isValidKey: () => false,
    page: {
      enableDescription: 'When you ask for it, the AI makes images for websites and apps it builds, and adds AI features that run on Pollinations.',
      signInHelp: 'A Pollinations page opens in your web browser. Sign in there and approve AI Code Zero. On that page you choose the most Pollen (Pollinations’ credits) AI Code Zero may spend and for how many days.',
      connected: 'Connected. Ask for generated images or AI features in the builder chat.',
      needsSignIn: 'Sign in with Pollinations first, then turn this on.',
    },
    prompts: [
      'Replace the stock photos with images generated by my connected Pollinations account.',
      'Add a hero image made with Pollinations that fits this page.',
      'Add an AI chatbot that answers visitors’ questions, using Pollinations.',
      'Add an AI image generator where visitors type a description and get a picture, using Pollinations.',
    ],
    about: {
      what: 'Pollinations is an open-source service for AI images and text. With it connected, you can ask the AI for custom images in your websites and apps instead of stock photos, and for AI features such as a chatbot, a writing helper or an image generator.',
      steps: [
        'Click Sign in with Pollinations here.',
        'A Pollinations page opens in your web browser. Sign in there and approve AI Code Zero. On that page you choose the most Pollen it may spend and how many days the sign-in lasts.',
        'Back in AI Code Zero, the page shows your account name. Now turn on the Enable Pollinations switch.',
        'When you ask for generated images in a Responsive Website or a Mobile & Web App, AI Code Zero makes them with your account and puts their web addresses in your project. When you publish, AI Code Zero copies them to your Surge site so they stay online with it.',
        'For AI features in your sites, such as a chatbot, choose who pays under “AI features in your sites”. Safer: each visitor connects their own Pollinations account with a “Connect Pollinations” button and uses their own Pollen. Or: your own site key pays, so visitors need no account, but the key is in your sites’ code. The AI builds the features to match your choice.',
      ],
      notes: [
        'Each image is paid from your Pollen. Most image models cost a small fraction of one Pollen per image. The AI only uses Pollinations when you ask for generated images or AI features.',
        'Your sign-in stays inside AI Code Zero and is never written into your projects. It only pays for the images AI Code Zero makes for you.',
        'Pollinations deletes a stored image when nobody has viewed it for 30 days. Published and exported sites keep their own copy, but in a project you haven’t opened for a month an image can disappear. Ask the AI to make it again if that happens.',
        'A site key is different: if you choose it, it has to be in your sites so visitors’ browsers can use it. AI Code Zero scrambles it so it isn’t in plain sight, but this is not foolproof: anyone with a little know-how can find it and spend it. Only use a key made for this, with a small Pollen budget.',
        'The sign-in ends after the number of days you chose, or when it has spent its Pollen limit. Pollinations then turns off; sign in again here and turn it back on. You can cancel it, or a site key, at any time on the Keys page at enter.pollinations.ai.',
        'Projects built before you connected don’t change on their own. Copy a prompt from this page into the builder chat to use Pollinations in one.',
        'The Browser Game studio and imported codebases don’t use it.',
        'Pollinations is a separate service with its own terms and prices.',
        ...(POLLINATIONS_EARNINGS ? [POLLINATIONS_FEE_NOTE] : []),
      ],
    },
  },
  // Google Sheets: the user's own Sheet, with AI Code Zero's Apps Script deployed
  // as a web app (lib/sheetsHelper.js). The key is the web app's URL, which
  // pages call anyway, so it is public like Web3Forms' key. It reaches pages
  // through the SheetDB helper at preview/export time, not the AI.
  sheets: {
    id: 'sheets',
    name: 'Google Sheets Backend',
    tagline: 'Save visitors’ entries in your own Google Sheet',
    description: 'A free database for your projects.',
    // New and not yet tried by many users: a Beta pill on its card and page.
    beta: true,
    keyLabel: 'Web app URL',
    keyPlaceholder: 'https://script.google.com/macros/s/…/exec',
    keyUrl: 'https://sheets.new',
    isValidKey: isSheetsScriptUrl,
    // Has its own page, with the setup steps before the URL box (SheetsConnector.jsx).
    sheetsSetup: true,
    page: {
      enableDescription: 'Websites, apps and games the AI builds can save what visitors send to your Google Sheet, and show it on the page.',
      keyHelp: 'Click Test connection to check that it works.',
      keyLinkLabel: 'Create a new Google Sheet',
      invalid: 'That doesn’t look like a web app URL. It starts with https://script.google.com/ and ends with /exec. Copy it from Deploy, then Manage deployments, in Apps Script.',
      connected: 'Connected. Websites, apps and games you build or edit from now on can save to your Sheet.',
      needsKey: 'Add your web app URL to finish setting up.',
    },
    prompts: [
      'Add an RSVP form that saves each reply to my Google Sheet and shows how many people are coming.',
      'Add a sign-up form for my event that saves each sign-up to my Google Sheet and shows how many people have signed up.',
      'Add a poll and show the live results, saved in my Google Sheet.',
      'Add an online top 10 leaderboard saved in my Google Sheet.',
    ],
    about: {
      // Background for users who don't know what a backend is
      // (ConnectorInfoModal.jsx shows them before the steps).
      sections: [
        {
          title: 'What is a backend?',
          icon: 'server',
          text: 'A site has two parts. The front end is what visitors see and click, and it runs in each visitor’s own browser. The backend is a computer somewhere else that keeps information and shares it between visitors. Without one, whatever a visitor does stays in their own browser: nobody else sees it, and it is gone if they switch devices or clear their browser.',
        },
        {
          title: 'What a backend lets your sites do',
          icon: 'can',
          items: [
            'Collect RSVPs, sign-ups and waitlists, and see every reply in one place.',
            'Let visitors send you private messages, kept together in one place.',
            'Run polls with live results from everyone, not just one person.',
            'Keep a shared high-score leaderboard for a game.',
          ],
        },
        {
          title: 'What you can’t do without one',
          icon: 'cannot',
          items: [
            'An RSVP form can say “Thanks!”, but the reply isn’t saved anywhere you can see.',
            'A poll only counts the votes made on that one device.',
            'A leaderboard only shows scores from the visitor’s own browser.',
            'A message a visitor sends you isn’t kept anywhere you can read it.',
          ],
        },
        {
          title: 'How Google Sheets solves it',
          icon: 'sheet',
          text: 'Google runs the computer for you, for free. A short script you add to your Sheet becomes your backend: it checks what visitors send, saves it, and hands back what your sites are allowed to show. Each thing a visitor sends, like one RSVP or one vote, becomes an entry in your Sheet. Everything is kept in your own Google account, with no server to set up or pay for, and you never need to open the Sheet: your sites do all the saving and showing.',
        },
        {
          title: 'Why it isn’t the best solution',
          icon: 'tradeoffs',
          text: 'It is a quick, free way to start, made for small sites. A dedicated backend, such as Firebase or Supabase, does more but takes more setup.',
          // Its own line above the list.
          lead: 'Google Sheets Backend:',
          items: [
            'Only has basic protection: anyone who can open your site can add entries. Spam limits help, but don’t use it for passwords, payments or sensitive personal information.',
            'Can’t show what visitors write: guestbooks, comments and reviews written by visitors aren’t supported yet, because there is no way to remove spam from them. Your sites only show counts, results and leaderboards. Supported extensions for these, like a Guestbook, are planned.',
            'Is for small sites: Google limits how much a free script can do each day, which is plenty for a party RSVP or a club site but not for thousands of visitors an hour.',
            'Is slower: each save or load takes a second or two.',
            'Has no visitor accounts: visitors can’t sign in, so they can’t edit or delete what they sent, and there is no private data for each visitor.',
            'Isn’t a real database: there are no advanced searches, and a Sheet gets slow once it holds tens of thousands of entries.',
          ],
        },
      ],
      what: 'Google Sheets Backend turns a spreadsheet you own into a small backend for your websites, apps and games. What visitors send (RSVPs, sign-ups, votes, scores, private messages) is saved in your Sheet, and your sites show it back. There is no server for you to run or pay for: a short script you add to the Sheet once runs on Google’s servers and checks everything before it is saved. After setup you never need to open the Sheet again.',
      // No `steps`: its page lists them (SheetsConnector.jsx).
      notes: [
        'This is a beta feature, so it may change and some things may not work smoothly yet.',
        'Private details, like email addresses and phone numbers, are saved but never shown on your sites. The AI keeps personal details that way.',
        'Entries are real, also from the preview: anything you send while trying out a site is saved and counted like a visitor’s.',
        'One Sheet serves all your sites. Each site keeps its entries separate, so they don’t mix.',
        'Projects built before you connected don’t change on their own. Copy a prompt from this page into the builder chat to use your Sheet in one.',
        'Imported codebases don’t use it.',
      ],
    },
  },
  // Puter (lib/puterHelper.js, lib/puterHost.js): AI, a key-value database
  // and file storage with no key. Each visitor signs in to their own Puter
  // account and their free allowance pays, so nothing secret is ever in a
  // page; `keyless` connectors are connected as soon as they are on. The AI
  // writes plain Puter.js calls; AI Code Zero adds the script to exports. Puter
  // can't run in the sandboxed preview, so there a stand-in asks the user to
  // test on the published site.
  puter: {
    id: 'puter',
    name: 'Puter',
    tagline: 'AI, a database and file storage, with no key',
    description: 'Add AI features, saved data and file uploads to your projects. Each visitor signs in to their own free Puter account, so there is no key to keep secret and nothing for you to pay.',
    beta: true,
    keyless: true,
    homeUrl: 'https://developer.puter.com',
    homeLinkLabel: 'Puter for developers',
    isValidKey: () => true,
    page: {
      enableDescription: 'When you ask for them, the AI adds AI features, saved data and file storage that run on Puter to the websites, apps and games it builds.',
      previewNote: 'Puter features don’t run in the preview. When you try one there, a message asks you to test it on your published site.',
      connected: 'Connected. Ask for AI features, saved data or file uploads in the builder chat.',
    },
    prompts: [
      'Add an AI chat assistant that answers visitors’ questions, using Puter.',
      'Let each visitor save their notes with Puter, so they are still there on any device.',
      'Add an AI image generator where visitors type a description and get a picture, using Puter.',
      'Let visitors upload photos to their own Puter storage and show them in a gallery.',
    ],
    about: {
      what: 'Puter gives your websites, apps and games AI features (chat, image generation, reading text from images, text to speech), a database for saving data, and file storage, with no API key. Each visitor signs in to their own free Puter account, and their account pays for what they use, so there is no key in your site for anyone to find and no bill for you.',
      steps: [
        'Turn on the Enable Puter switch.',
        'Ask for an AI feature, saved data or file uploads in the builder chat. The AI builds them with Puter.',
        'Publish your site to try them. Puter features don’t run in the preview: there, a message asks you to test on your published site.',
        'In your published or exported site, each visitor signs in to their own Puter account in Puter’s pop-up the first time they use a Puter feature.',
      ],
      notes: [
        'No key or secret of yours is ever written into your projects. That makes Puter safer than a site key.',
        'Each visitor’s data is their own: it is saved in their Puter account and other visitors can’t see it. For things everyone should share, like a poll or a leaderboard, use Google Sheets Backend instead.',
        'Each Puter account has a free monthly allowance. When a visitor’s runs out, Puter features stop working for them until it renews or they add credit on Puter.',
        'Puter needs a real web address to run, which the preview and Open in new tab don’t have, so test Puter features on your published site.',
        'Projects built before you turned it on don’t change on their own. Copy a prompt from this page into the builder chat to use Puter in one.',
        'Imported codebases don’t use it.',
        'Puter is a separate service with its own terms. Sites that use it show a small “Powered by Puter” link, as Puter asks.',
      ],
    },
  },
  pixabay: {
    id: 'pixabay',
    name: 'Pixabay',
    tagline: 'Search free stock photos for My images',
    description: 'Millions of free photos. Search Pixabay, pick the ones you like and add them to the open project’s My images, ready for the AI to use.',
    serverKey: true,
    keyLabel: 'API key',
    keyPlaceholder: '12345678-0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d',
    keyUrl: 'https://pixabay.com/api/docs/',
    homeUrl: 'https://pixabay.com/',
    homeLinkLabel: 'Visit the Pixabay website',
    keyLinkWhy: 'To copy your Pixabay API key. Pixabay shows it on its API documentation page once you are signed in.',
    isValidKey: () => false,
    page: {
      enableDescription: 'Search Pixabay’s free photos here and on the My images page, and add the ones you pick to your project.',
      keyHelp: 'Sign in to Pixabay, open its API documentation page and copy the key shown under “Parameters”. It stays inside AI Code Zero and is never written into your projects.',
      keyLinkLabel: 'Get your free key',
      connected: 'Search below, or use “Find free photos on Pixabay” on the My images page.',
      needsKey: 'Add your key to finish setting up.',
    },
    // No `prompts`: the AI never uses Pixabay itself, only the photos added to
    // My images, whose page has the prompts for them.
    about: {
      what: 'Pixabay is a library of millions of free photos. With your own free Pixabay key, you can search it from inside AI Code Zero and add the photos you like to a project’s My images, so the AI builds with them.',
      steps: [
        'Create a free account at pixabay.com, or sign in.',
        'Open pixabay.com/api/docs. Your API key is shown in the “Parameters” section, next to “key”. Copy it.',
        'Turn on Pixabay here, paste the key into the API key box and click Save key.',
        'Open a project. Type what you are looking for in the search box (here, or with “Find free photos on Pixabay” on the My images page), click the photos you want, then click Add to My images.',
        'Each photo gets a name in My images, made from its tags, such as “mountain-lake-sunset”. To use a specific photo, mention that name to the AI, for example “use mountain-lake-sunset as the hero background”. If My images was off, adding photos turns it on.',
      ],
      notes: [
        'Pixabay photos are free to use, also commercially, under the Pixabay Content License. Crediting the photographer isn’t required, but it is appreciated. Each photo’s note in My images says who took it.',
        'Your key stays inside AI Code Zero and is never written into your projects. Only your search words and the photos you add travel between AI Code Zero and Pixabay.',
        'Photos are downloaded into the project like images you upload yourself, so they keep working after you export or publish.',
        'Searches are remembered for a day, as Pixabay asks, and Pixabay limits how many searches a key can make each minute.',
        'Imported codebases don’t use it, since they don’t have My images.',
        'Pixabay is a separate service with its own terms.',
      ],
    },
  },
  tavily: {
    id: 'tavily',
    name: 'Tavily',
    tagline: 'Let the AI search the web',
    description: 'Web search for the AI. While it builds, the AI can look up real facts, such as a business’s opening hours, current news or how to use a service, instead of guessing.',
    serverKey: true,
    keyLabel: 'API key',
    keyPlaceholder: 'tvly-…',
    keyUrl: 'https://app.tavily.com/',
    homeUrl: 'https://www.tavily.com/',
    homeLinkLabel: 'Visit the Tavily website',
    // Opened from the key help on the settings page (ServerKeyConnector.jsx).
    keyLinkWhy: 'To copy your Tavily API key. Tavily shows it on its dashboard once you are signed in.',
    isValidKey: () => false,
    page: {
      enableDescription: 'The AI can search the web while it builds and edits your projects, using your Tavily key.',
      keyHelp: 'Sign in to Tavily and copy the API key shown on your dashboard (it starts with tvly-). It stays inside AI Code Zero and is never written into your projects.',
      keyLinkLabel: 'Get your free key',
      connected: 'The AI will search the web when a request needs real or up-to-date facts.',
      needsKey: 'Add your key to finish setting up.',
    },
    prompts: [
      'Search the web for the address, opening hours and phone number of my business and add them to the contact section.',
      'Look up the latest news about this topic on the web and add a short “What’s new” section.',
      'Search the web for how to embed a Google Map of my address and add one to the contact page.',
    ],
    about: {
      what: 'Tavily is a search engine made for AI. With your own Tavily key, the AI that builds your projects can search the web when it needs facts it doesn’t know, such as details of a real business, current news or how to use a service, so it doesn’t have to guess.',
      steps: [
        'Create a free account at app.tavily.com, or sign in.',
        'Copy the API key shown on your Tavily dashboard. It starts with tvly-.',
        'Turn on Tavily here, paste the key into the API key box and click Save key.',
        'From then on, when you ask for something that needs real or up-to-date facts, the AI searches the web first, both before the first build of a new project and while it edits. The chat shows “Searching the web…” while it does.',
        'You can also ask for it directly, for example “search the web for our opening hours and add them”.',
      ],
      notes: [
        'Each search uses one Tavily credit. Tavily’s free plan includes 1,000 credits a month. The AI makes at most 5 searches for each request, and none when it doesn’t need to.',
        'Your key stays inside AI Code Zero and is never written into your projects. Only the AI’s search words go to Tavily, never your project’s code.',
        'Search results come from the open web and can be wrong or out of date. Check important facts, like prices and opening hours, before you publish.',
        'It works in every studio, including imported codebases.',
        'Tavily is a separate service with its own terms and limits.',
      ],
    },
  },
  // Images made with the user's own Gemini, OpenAI or OpenRouter key
  // (`aiImages: true`). The keys live behind /api/images/ai
  // (electron/server/imageGenApi.js), encrypted per host; the state here is
  // only whether it is on, the last four characters of each key (`keys`) and
  // the default provider. The AI never uses it: the images go into My images,
  // from its Generate box or the right-click menu in Edit Mode, so there are
  // no `prompts` and CONNECTOR_DIRECTIVES has no entry.
  'ai-images': {
    id: 'ai-images',
    name: 'AI Images',
    tagline: 'Make images with your own Gemini, OpenAI or OpenRouter key',
    description: 'Describe an image and have it made with your own key from Google Gemini, OpenAI or OpenRouter. The images are added to My images in the project you have open, ready to use on your pages.',
    aiImages: true,
    page: {
      enableDescription: 'Make images from a description with your own key. Each image is billed by the provider to your account.',
    },
    about: {
      what: 'AI Images makes pictures from a description, using your own account with Google Gemini, OpenAI or OpenRouter. The pictures are added to the open project’s My images, so you can use them on your pages like any image you upload.',
      steps: [
        'Turn on AI Images here, then add an API key for one or more providers. Each key is checked with its provider before it is saved.',
        'Open a project. On the My images page (Settings → Tools), click Generate an image with AI, describe the picture, choose a shape and click Generate.',
        'Look at the preview. Click Add to My images to keep it, or Discard to throw it away. Nothing is saved until you add it.',
        'In Edit Mode, you can also right-click the page and choose Add AI image, or right-click an image and choose Replace with AI image. The image is saved to My images too, and Undo reverts the change.',
      ],
      notes: [
        'Each image is billed by the provider to your own account, at that provider’s prices. AI Code Zero doesn’t charge for it.',
        'Your keys are encrypted: with your system keychain on desktop, the Android Keystore on Android, and in the browser version with a key the browser won’t export. They go only to the provider they belong to, and are never written into your projects.',
        'OpenAI only makes images for verified organizations. Verify yours in the OpenAI dashboard if it says so.',
        'The AI that builds your projects doesn’t make images itself. Add them here, then ask it to use them by name.',
        'Imported codebases don’t use it, since they don’t have My images.',
        'Each provider is a separate service with its own terms and limits.',
      ],
    },
  },
  ...Object.fromEntries(PROVIDER_SEARCH_CONNECTORS.map((def) => [def.id, def])),
  // The one native connector (`native: true`): no service and no key. Only the
  // on/off switch is global; the answers are per project (lib/seo.js) and reach
  // the AI once after they are saved or changed, not through
  // CONNECTOR_DIRECTIVES, so getActiveConnectors leaves it out.
  seo: {
    id: 'seo',
    name: 'SEO',
    tagline: 'Help people find your site on Google',
    description: 'Answer a few simple questions about your project and the AI adds professional search-engine optimization to it. Nothing is sent to any other service.',
    native: true,
    page: {
      enableDescription: 'Answer a few questions about the project you have open, and the AI will apply good SEO to it.',
    },
    prompts: [
      'Apply my saved SEO details to every page.',
      'Check every page for SEO problems (titles, descriptions, headings, image alt text) and fix them using my saved SEO details.',
      'Add structured data (JSON-LD) to every page that matches my saved SEO details.',
    ],
    about: {
      what: 'SEO (search engine optimization) is what helps Google and other search engines understand your site and show it to the right people. This tool turns a short, friendly questionnaire into that work, done by the AI.',
      steps: [
        'Turn on SEO and open a project.',
        'Answer the questions, two or three at a time: what your site is called and does, who it is for, the phrases people might search for, and how it should look when shared.',
        'Press Save. The AI is told your answers once, with your next request (or right away if you choose), and adds titles, descriptions, sharing tags, headings, image descriptions and structured data to your pages.',
        'When you export or publish, AI Code Zero also adds a sitemap.xml and robots.txt file for you, if you gave a website address.',
      ],
      notes: [
        'Your answers are saved with the project, not with your other settings. Each project has its own.',
        'The AI only hears about your answers after you save them for the first time or change them, so ordinary requests aren’t slowed down or made more expensive by them.',
        'Nothing goes to a third party. Your answers go only to the AI provider you already use for building.',
        'If you type your website address, AI Code Zero asks before it reads the site. Only if you say yes does it visit that one page, once, and keep its title, description and headings with your answers. You can say no, or forget what it read.',
        'Good SEO helps search engines find and describe your site, but nobody can promise a ranking.',
        'Imported codebases don’t use it.',
      ],
    },
  },
  // Native like SEO: no service, no key. The switch is global; the images are
  // per project (lib/galleryImages.js) and each can also be switched off. Like
  // the others it starts off. The AI hears about the images through the gallery note in prompts.js,
  // not CONNECTOR_DIRECTIVES, so getActiveConnectors leaves it out.
  images: {
    id: 'images',
    name: 'My images',
    tagline: 'Upload your own photos and logos for the AI to use',
    description: 'Add pictures to the project you have open and ask the AI to place them by name. Nothing is sent to any other service.',
    native: true,
    page: {
      enableDescription: 'Let the AI use the images you add to the project you have open. Turn it off and the AI ignores all of them.',
    },
    gallery: true,
    beta: true,
    // Naming the image is how to pick one, and the name needn't be exact, so
    // the prompts show each form with one of the open project's images
    // (ConnectorsSettings.jsx): `{image}` its full name, `{stem}` without the
    // extension, `{partial}` a few of its words (galleryNameForms).
    prompts: [
      'Put {image} in the hero section of the home page.',
      'Use the {partial} photo as the hero background and make sure the text on top stays readable.',
      'Put {stem} in the header of every page, at a small size like a logo.',
      'Use all my images in a gallery on the about page.',
    ],
    about: {
      what: 'My images lets you upload your own photos and logos to a project, so the AI builds with your pictures instead of stock or generated ones.',
      steps: [
        'Open a project, then use the upload box on this page to add pictures (JPEG, PNG, WebP, GIF or SVG).',
        'Give an image a short name, and a note about what it shows or where it should go. Use the eye on an image to hide it from the AI without deleting it.',
        'To use a specific image, mention its name (shown under it) to the AI, for example “put team-photo in the hero section”. To use them all, just say so: “use all my images in a gallery”.',
        'Before building, the AI shows which of your images it matched to your words. Click “Yes, use it” to go ahead, or type the right image’s name if it picked the wrong one.',
        'When you export or publish, only the images your pages use come along.',
      ],
      notes: [
        'This is a beta feature, so it may change and some things may not work smoothly yet.',
        'The AI is told each image’s name, size and your note, never the pixels themselves. Hidden images, and all of them while the switch is off, aren’t mentioned to it. Pages that already show one keep showing it.',
        'Images belong to one project and are not part of its version history.',
        'They aren’t included in a JSON backup: a restored project lists them without the pictures.',
        'Imported sites don’t use it: they keep their own image files.',
      ],
    },
  },
};

export const CONNECTOR_IDS = Object.keys(CONNECTOR_DEFINITIONS);

// { [id]: { enabled: boolean, key: string, account?: string, keyHint?: string } }
// for every known connector (`account` only for sign-in connectors, `keyHint`
// only for server-key ones).
export const loadConnectors = () => {
  let stored = {};
  try {
    const parsed = JSON.parse(safeStorage('local')?.getItem(CONNECTORS_KEY) || '{}');
    if (parsed && typeof parsed === 'object') stored = parsed;
  } catch { /* unreadable: treat as nothing connected */ }
  return Object.fromEntries(CONNECTOR_IDS.map((id) => [id, {
    // Provider web search starts on (it only shows the globe); everything
    // else starts off.
    enabled: CONNECTOR_DEFINITIONS[id].providerSearch ? stored[id]?.enabled !== false : stored[id]?.enabled === true,
    key: typeof stored[id]?.key === 'string' ? stored[id].key : '',
    ...(CONNECTOR_DEFINITIONS[id].signIn ? {
      account: typeof stored[id]?.account === 'string' ? stored[id].account : '',
      aiPayer: stored[id]?.aiPayer === 'site' ? 'site' : 'visitors',
      siteKey: typeof stored[id]?.siteKey === 'string' ? stored[id].siteKey : '',
      // Set once Pollinations has confirmed the key has a budget and the user
      // has accepted that visitors can find it; cleared when the key changes.
      siteKeyAccepted: stored[id]?.siteKeyAccepted === true,
    } : {}),
    ...(CONNECTOR_DEFINITIONS[id].serverKey ? {
      keyHint: typeof stored[id]?.keyHint === 'string' ? stored[id].keyHint : '',
    } : {}),
    ...(CONNECTOR_DEFINITIONS[id].aiImages ? cleanAiImages(stored[id]) : {}),
  }]));
};

// AI Images: { keys: { gemini, openai, openrouter } (last four characters, ''
// for none), defaultProvider } (always a provider that has a key, or '').
const cleanAiImages = (stored) => {
  const keys = Object.fromEntries(AI_IMAGE_PROVIDER_IDS.map((id) => [id, typeof stored?.keys?.[id] === 'string' ? stored.keys[id].slice(-4) : '']));
  const preferred = keys[stored?.defaultProvider] ? stored.defaultProvider : '';
  return { keys, defaultProvider: preferred || AI_IMAGE_PROVIDER_IDS.find((id) => keys[id]) || '' };
};

const listeners = new Set();
// Called after the connector settings are saved, so things that show them
// outside Settings (the web search globe) update at once.
export const onConnectorsChange = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const saveConnectors = (connectors) => {
  try {
    safeStorage('local')?.setItem(CONNECTORS_KEY, JSON.stringify(connectors));
  } catch { /* storage blocked: the setting just won't persist */ }
  for (const listener of listeners) listener();
};

// The provider web search extension for a provider id ('deepseek', ...), or null.
export const providerSearchConnectorFor = (provider) => PROVIDER_SEARCH_CONNECTORS.find((def) => def.providerSearch === provider) || null;

// Whether the extension for `provider` (the one in use) is on, so the globe
// may be shown.
export const providerSearchEnabled = (provider, connectors = loadConnectors()) => {
  const def = providerSearchConnectorFor(provider);
  return Boolean(def && connectors[def.id]?.enabled);
};

// 'connected' (on, valid key or signed in: used by the AI; native connectors
// only need to be on; server-key ones need a saved key), 'needs-key' (on, key
// missing or malformed: not used yet), 'needs-sign-in' or 'off'.
export const connectorStatus = (id, connectors = loadConnectors()) => {
  const { enabled, key = '', account, keyHint } = connectors[id] || {};
  if (!enabled) return 'off';
  if (CONNECTOR_DEFINITIONS[id].native || CONNECTOR_DEFINITIONS[id].providerSearch || CONNECTOR_DEFINITIONS[id].keyless) return 'connected';
  if (CONNECTOR_DEFINITIONS[id].serverKey) return keyHint ? 'connected' : 'needs-key';
  if (CONNECTOR_DEFINITIONS[id].aiImages) return Object.values(connectors[id].keys || {}).some(Boolean) ? 'connected' : 'needs-key';
  if (CONNECTOR_DEFINITIONS[id].signIn) return account ? 'connected' : 'needs-sign-in';
  return CONNECTOR_DEFINITIONS[id].isValidKey(key.trim()) ? 'connected' : 'needs-key';
};

// The connectors the AI should build with: [{ id, key }]. Pollinations has no
// key to give the AI: its sign-in key stays on the server and its site key is
// added to pages at preview/export time (pollinationsHelper.js). Its `key` is
// how AI features are paid for, so the AI builds them to match: 'visitors',
// 'site', or 'none' (site key chosen but not added yet: no AI features).
export const getActiveConnectors = (connectors = loadConnectors()) => CONNECTOR_IDS
  .filter((id) => !CONNECTOR_DEFINITIONS[id].native && !CONNECTOR_DEFINITIONS[id].serverKey && !CONNECTOR_DEFINITIONS[id].providerSearch
    && !CONNECTOR_DEFINITIONS[id].aiImages && connectorStatus(id, connectors) === 'connected')
  .map((id) => ({ id, key: id === 'pollinations' ? pollinationsAiMode(connectors) : CONNECTOR_DEFINITIONS[id].keyless ? '' : connectors[id].key.trim() }));

const pollinationsAiMode = (connectors) => {
  if (connectors.pollinations?.aiPayer !== 'site') return 'visitors';
  return getPollinationsSiteKey(connectors) ? 'site' : 'none';
};

// A user-authorized or dashboard secret key: sk_ and letters, digits, - or _.
export const SITE_KEY_RE = /^sk_[A-Za-z0-9_-]{8,200}$/;

// The key the user's sites spend on AI features, or ''. Only when chosen and
// accepted, and only while Pollinations is on: switching it off stops the
// key being written into anything new.
// The Google Sheets web app URL that pages' SheetDB helper calls
// (sheetsHelper.js), or '' while the connector isn't connected.
export const getSheetsScriptUrl = (connectors = loadConnectors()) => (
  connectorStatus('sheets', connectors) === 'connected' ? connectors.sheets.key.trim() : ''
);

// Whether pages may use Puter (puterHelper.js): adds its script to exports
// and its stand-in to the preview.
export const isPuterEnabled = (connectors = loadConnectors()) => connectorStatus('puter', connectors) === 'connected';

export const getPollinationsSiteKey = (connectors = loadConnectors()) => {
  const { enabled, aiPayer, siteKey = '', siteKeyAccepted } = connectors.pollinations || {};
  const key = siteKey.trim();
  return enabled && aiPayer === 'site' && siteKeyAccepted && SITE_KEY_RE.test(key) ? key : '';
};

// How the Pollinations helper in pages pays (pollinationsHelper.js). Visitor
// sign-in needs nothing of the user's, so it is the fallback whenever the
// site key isn't in use, except when the user chose the site key and hasn't
// added it: then AI features say they're unavailable.
export const getPollinationsHelperOptions = (connectors = loadConnectors()) => {
  const siteKey = getPollinationsSiteKey(connectors);
  const { enabled, aiPayer } = connectors.pollinations || {};
  return { siteKey, visitors: !siteKey && !(enabled && aiPayer === 'site') };
};

// Records the Pollinations account name after a sign-in, or clears it ('')
// after a sign-out or when the server reports the sign-in expired. Without an
// account the connector is switched off too, as in Settings.
// Records the Tavily key's last four characters after it is saved, or clears
// them ('') when the server reports the key was rejected or is gone, so the
// connector shows that it needs a key again.
export const saveTavilyKeyHint = (keyHint) => {
  const connectors = loadConnectors();
  if (connectors.tavily.keyHint === keyHint) return connectors;
  const next = { ...connectors, tavily: { ...connectors.tavily, keyHint } };
  saveConnectors(next);
  return next;
};

// Turns My images on, as adding an image from Pixabay or AI Images does, so
// the AI can use the image that was just added. -> true when it was off.
export const enableMyImages = () => {
  const connectors = loadConnectors();
  if (connectors.images.enabled) return false;
  saveConnectors({ ...connectors, images: { ...connectors.images, enabled: true } });
  return true;
};

export const savePollinationsAccount = (account) => {
  const connectors = loadConnectors();
  if (connectors.pollinations.account === account) return connectors;
  const next = { ...connectors, pollinations: { ...connectors.pollinations, account, ...(account ? {} : { enabled: false }) } };
  saveConnectors(next);
  return next;
};

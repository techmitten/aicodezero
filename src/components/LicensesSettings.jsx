import { ConfirmedLink } from './ExternalLinkConfirm';
import { useEffect, useState } from 'react';
import { ChevronDown, ExternalLink, Search } from 'lucide-react';
import { SettingRow, FIELD_CLASS } from './SettingControls';
import { isDesktop } from '../lib/desktop';
import { REACT_BITS_LICENSE } from '../lib/reactBitsLicense';
import { PUTER_LICENSE } from '../lib/puterLicense';
import { POLLINATIONS_LICENSE } from '../lib/pollinationsLicense';
import { E2B_EMBED_LICENSE } from '../lib/e2bEmbedLicense';

// Settings → About → Licenses: AI Code Zero's own license and credits for the open
// source code it ships. The package list is generated from what each build
// actually bundles (scripts/licenses.js) and loaded only when About opens, since
// the full license texts are tens of kilobytes.

// Loaded from Google Fonts at runtime rather than shipped, so they have no
// license text here, only a credit.
const FONTS = [
  { name: 'Poppins', author: 'Indian Type Foundry', href: 'https://fonts.google.com/specimen/Poppins' },
  { name: 'Plus Jakarta Sans', author: 'Tokotype', href: 'https://fonts.google.com/specimen/Plus+Jakarta+Sans' },
  { name: 'Inter', author: 'Rasmus Andersson', href: 'https://fonts.google.com/specimen/Inter' },
  { name: 'IBM Plex Mono', author: 'IBM', href: 'https://fonts.google.com/specimen/IBM+Plex+Mono' },
];

// Not an npm package, so scripts/licenses.js can't see it: AI Code Zero's own UI
// uses a few React Bits components (components/reactbits/), so it's credited
// here by hand.
const REACT_BITS = {
  name: 'React Bits (Aurora, BorderGlow, Galaxy, RotatingText)',
  author: 'David Haz',
  license: 'MIT + Commons Clause',
  homepage: 'https://reactbits.dev/',
  text: REACT_BITS_LICENSE,
};

// Not an npm package either: pages built with the Puter extension load
// Puter.js from Puter's own server (lib/puterHelper.js), so it's credited here
// by hand.
const PUTER = {
  name: 'Puter.js',
  author: 'Puter Technologies Inc.',
  license: 'Apache-2.0',
  homepage: 'https://github.com/HeyPuter/puter',
  text: PUTER_LICENSE,
};

// Not an npm package either: the Pollinations extension, Agent studio and
// in-app AI features connect to Pollinations.ai's open-source platform and API
// (pollinationsApi.js, pollinationsHelper.js), so it's credited here by hand.
const POLLINATIONS = {
  name: 'Pollinations.ai',
  author: 'pollinations.ai',
  license: 'MIT',
  homepage: 'https://github.com/pollinations/pollinations',
  text: POLLINATIONS_LICENSE,
};

// Not an npm package either: the Agent studio's Linux computer runs on a
// self-hosted E2B Embed sandbox cluster (electron/server/e2bSandbox.js), so
// it's credited here by hand.
const E2B_EMBED = {
  name: 'E2B Embed',
  author: 'FoundryLabs, Inc.',
  license: 'Apache-2.0',
  homepage: 'https://github.com/e2b-dev/runtime/tree/main/embed',
  text: E2B_EMBED_LICENSE,
};

const LINK_CLASS = 'inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline';

function LicenseText({ text, license }) {
  if (!text) {
    return (
      <p className="text-xs leading-snug text-slate-600">
        This package doesn&rsquo;t include a license file. It is published under the {license} license.
      </p>
    );
  }
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap wrap-break-word rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700 custom-scrollbar">
      {text}
    </pre>
  );
}

function LicenseEntry({ name, version, license, author, homepage, text }) {
  return (
    <details className="group py-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="text-sm font-semibold text-slate-900 break-all">{name}</span>
          {version && <span className="ml-1.5 text-xs text-slate-500">{version}</span>}
          {author && <span className="block truncate text-xs text-slate-600">{author}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="rounded-full bg-slate-500/10 px-2 py-0.5 text-[11px] font-semibold text-slate-700">{license}</span>
          <ChevronDown size={14} className="text-slate-500 transition-transform group-open:rotate-180" aria-hidden="true" />
        </span>
      </summary>
      <div className="mt-2 space-y-2">
        {homepage && (
          <ConfirmedLink href={homepage} why="To read about this open-source package on its own website." className={LINK_CLASS}>
            Project website<ExternalLink size={11} aria-hidden="true" />
          </ConfirmedLink>
        )}
        <LicenseText text={text} license={license} />
      </div>
    </details>
  );
}

export default function LicensesSettings() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    import('../lib/thirdPartyLicenses.json')
      .then((module) => { if (!cancelled) setData(module.default); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, []);

  const needle = query.trim().toLowerCase();
  const packages = (data?.packages || []).filter(({ name, license, author }) => !needle
    || [name, license, author].some((field) => field?.toLowerCase().includes(needle)));

  return (
    <>
      {/* The Source code button and the MIT line are at the top of About, so
          this row only offers the license text itself. */}
      <SettingRow
        id="licenses-aicodezero"
        title="AI Code Zero"
        headingLevel={4}
        details={data && (
          <details className="group">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline [&::-webkit-details-marker]:hidden">
              Show license
              <ChevronDown size={12} className="transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="mt-2"><LicenseText text={data.aicodezero} license="MIT" /></div>
          </details>
        )}
      />

      <div className="py-4">
        <h4 className="text-sm font-semibold text-slate-900">Open source packages</h4>
        <p className="mt-0.5 text-xs leading-snug text-slate-600">
          AI Code Zero is built with {data ? `these ${data.packages.length}` : 'these'} open source projects. Thank you to everyone who makes them. Click one to read its license.
        </p>
        {failed && <p role="alert" className="mt-3 text-xs text-red-600">The license list couldn&rsquo;t be loaded.</p>}
        {!data && !failed && <p className="mt-3 text-xs text-slate-500">Loading&hellip;</p>}
        {data && (
          <>
            <div className="relative mt-3">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search packages"
                aria-label="Search packages"
                className={`${FIELD_CLASS} pl-8`}
              />
            </div>
            <div className="mt-2 divide-y divide-slate-200">
              {packages.map((entry) => <LicenseEntry key={`${entry.name}@${entry.version}`} {...entry} />)}
              {packages.length === 0 && <p className="py-3 text-xs text-slate-500">No packages match &ldquo;{query.trim()}&rdquo;.</p>}
            </div>
          </>
        )}
      </div>

      <div className="py-4 last:pb-0">
        <h4 className="text-sm font-semibold text-slate-900">Other credits</h4>
        <div className="mt-1 divide-y divide-slate-200">
          {(data?.extras || []).map((entry) => <LicenseEntry key={entry.name} {...entry} />)}
          <LicenseEntry {...REACT_BITS} />
          <LicenseEntry {...PUTER} />
          <LicenseEntry {...POLLINATIONS} />
          <LicenseEntry {...E2B_EMBED} />
          {isDesktop && (
            <div className="py-2.5">
              <p className="text-sm font-semibold text-slate-900">Chromium</p>
              <p className="mt-0.5 text-xs leading-snug text-slate-600">
                The desktop app runs on Electron, which includes Chromium and the open source projects it uses. Their licenses come with the app, in the file LICENSES.chromium.html in the AI Code Zero install folder.
              </p>
            </div>
          )}
          <div className="py-2.5">
            <p className="text-sm font-semibold text-slate-900">Fonts</p>
            <p className="mt-0.5 text-xs leading-snug text-slate-600">
              The interface uses these fonts from Google Fonts, under the SIL Open Font License 1.1.
            </p>
            <ul className="mt-1.5 space-y-1">
              {FONTS.map(({ name, author, href }) => (
                <li key={name} className="text-xs text-slate-700">
                  <ConfirmedLink href={href} why="To see this font and its license on Google Fonts." className={LINK_CLASS}>
                    {name}<ExternalLink size={11} aria-hidden="true" />
                  </ConfirmedLink>
                  <span className="text-slate-500"> by {author}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </>
  );
}

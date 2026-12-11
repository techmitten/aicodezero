import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Server } from 'lucide-react';
import { isDesktop } from '../lib/desktop';
import { newMcpId } from '../../electron/mcp/config';
import { prepareMcpSignIn, runMcp } from '../lib/mcp';
import { MCP_PRESETS } from '../lib/mcpPresets';
import ConfirmModal from './ConfirmModal';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './SettingControls';

const FIELD = 'w-full rounded-lg border border-slate-200 bg-surface px-3 py-2 text-sm text-slate-900';
const TRANSPORTS = { http: 'Streamable HTTP', sse: 'Legacy SSE', stdio: 'Local command (stdio)' };
const MCP_TABS = [
  { id: 'mine', label: 'My MCP' },
  { id: 'presets', label: 'Presets' },
];

function newServer({ name = '', url = '', auth = 'none' } = {}) {
  return { id: newMcpId(), name, transport: 'http', url, auth, enabled: true };
}

const field = (label, input, help = '') => (
  <label className="block space-y-1 text-sm font-medium text-slate-800">
    <span>{label}</span>
    {input}
    {help && <span className="block text-xs font-normal text-slate-600">{help}</span>}
  </label>
);

function ToolList({ inspection }) {
  if (!inspection) return null;
  return (
    <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
      <p role="status" className="wrap-break-word font-medium">Connected to {inspection.server}</p>
      {inspection.tools.length ? (
        <details>
          <summary className="cursor-pointer">{inspection.tools.length} {inspection.tools.length === 1 ? 'tool' : 'tools'}</summary>
          <ul className="mt-2 max-h-52 space-y-2 overflow-auto">
            {inspection.tools.map((tool) => (
              <li key={tool.name} className="wrap-break-word">
                <strong className="font-medium">{tool.name}</strong>
                {tool.description && <p className="text-xs text-slate-600">{tool.description.slice(0, 400)}</p>}
              </li>
            ))}
          </ul>
        </details>
      ) : <p className="text-xs text-slate-600">This server offers no tools.</p>}
    </div>
  );
}

function ServerForm({ initial, preset, busy, error, inspection, onClose, onRequest }) {
  const heading = useRef(null);
  const [draft, setDraft] = useState(() => initial || newServer(preset));
  const [args, setArgs] = useState(() => (initial?.args || []).join('\n'));
  const [env, setEnv] = useState('');
  const [clearEnv, setClearEnv] = useState(false);
  const [secret, setSecret] = useState('');
  const [formError, setFormError] = useState('');
  const [tested, setTested] = useState(true);
  useEffect(() => { heading.current?.focus(); }, []);

  const update = (name, value) => {
    setDraft((current) => ({ ...current, [name]: value }));
    setFormError('');
    setTested(false);
  };
  const stdio = draft.transport === 'stdio';
  const keepCredential = initial?.hasCredential && draft.transport === initial.transport
    && draft.url === initial.url && draft.auth === initial.auth && draft.header === initial.header
    && draft.command === initial.command && args === (initial.args || []).join('\n');

  const request = (action, authorize = false) => {
    setFormError('');
    let credential;
    let commandArgs;
    if (stdio) {
      commandArgs = args === '' ? [] : args.replaceAll('\r\n', '\n').split('\n');
      if (clearEnv || env) {
        const entries = env.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
          const split = line.indexOf('=');
          return split < 1 ? null : [line.slice(0, split).trim(), line.slice(split + 1)];
        });
        if (entries.includes(null)) {
          setFormError('Enter each environment variable as NAME=value.');
          return;
        }
        credential = { env: Object.fromEntries(entries) };
      }
    } else if (secret && (draft.auth === 'bearer' || draft.auth === 'header')) {
      credential = { value: secret.trim() };
    }
    setTested(true);
    onRequest(action, { config: { ...draft, ...(stdio ? { args: commandArgs } : {}) }, credential, authorize });
  };

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); request('save'); }}>
      <h3 ref={heading} tabIndex={-1} className="text-base font-semibold text-slate-900">{initial ? 'Edit MCP server' : 'Add MCP server'}</h3>
      <fieldset disabled={Boolean(busy)} className="space-y-3">
        {field('Name', <input autoComplete="off" className={FIELD} maxLength={100} required value={draft.name} onChange={(event) => update('name', event.target.value)} />)}
        {field('Transport', <select className={FIELD} value={draft.transport} onChange={(event) => update('transport', event.target.value)}>
          <option value="http">Streamable HTTP</option>
          <option value="sse">Legacy SSE</option>
          {isDesktop && <option value="stdio">Local command (stdio)</option>}
        </select>)}
        {stdio ? <>
          {field('Executable', <input autoComplete="off" className={FIELD} required placeholder="npx" value={draft.command || ''} onChange={(event) => update('command', event.target.value)} />)}
          {field('Arguments', <textarea className={FIELD} rows={3} value={args} onChange={(event) => { setArgs(event.target.value); setTested(false); }} />, 'Enter one argument per line.')}
          {field('Environment variables', <textarea autoComplete="off" spellCheck={false} className={FIELD} rows={3} value={env} onChange={(event) => { setEnv(event.target.value); setTested(false); }} />, 'Enter one NAME=value per line. Testing and saving run this command on your computer.')}
          {keepCredential && <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={clearEnv} onChange={(event) => { setClearEnv(event.target.checked); setTested(false); }} />
            Remove previously saved environment variables
          </label>}
        </> : <>
          {field('Endpoint URL', <input type="url" autoComplete="off" spellCheck={false} className={FIELD} required placeholder="https://example.com/mcp" value={draft.url || ''} onChange={(event) => update('url', event.target.value)} />)}
          {field('Authentication', <select className={FIELD} value={draft.auth} onChange={(event) => { setSecret(''); update('auth', event.target.value); }}>
            <option value="none">None</option>
            <option value="bearer">Bearer token</option>
            <option value="header">Custom API-key header</option>
            <option value="oauth">OAuth sign-in</option>
          </select>)}
          {draft.auth === 'header' && field('Header name', <input autoComplete="off" className={FIELD} required placeholder="X-API-Key" value={draft.header || ''} onChange={(event) => update('header', event.target.value)} />)}
          {['bearer', 'header'].includes(draft.auth) && field(draft.auth === 'bearer' ? 'Bearer token' : 'Header value',
            <input type="password" autoComplete="new-password" className={FIELD} value={secret} required={!keepCredential}
              placeholder={keepCredential ? 'Saved. Enter a new value to replace it.' : ''} onChange={(event) => { setSecret(event.target.value); setTested(false); }} />)}
          {draft.auth === 'oauth' && field('OAuth client ID (optional)', <input autoComplete="off" className={FIELD} value={draft.clientId || ''} onChange={(event) => update('clientId', event.target.value)} />, 'Use this if your server requires a pre-registered public client.')}
        </>}
      </fieldset>
      {(formError || (tested && error)) && <p role="alert" className="text-sm text-red-600">{formError || error}</p>}
      {tested && <ToolList inspection={inspection} />}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>Cancel</button>
        <button type="button" className={SECONDARY_BUTTON} disabled={Boolean(busy)}
          onClick={(event) => { if (event.currentTarget.form.reportValidity()) request('test'); }}>
          {busy === 'test' ? 'Testing…' : 'Test connection'}
        </button>
        {draft.auth === 'oauth' && !stdio && <button type="button" className={SECONDARY_BUTTON} disabled={Boolean(busy)}
          onClick={(event) => { if (event.currentTarget.form.reportValidity()) request('save', true); }}>
          {busy === 'authorize' ? 'Signing in…' : 'Sign in and save'}
        </button>}
        <button type="submit" className={PRIMARY_BUTTON} disabled={Boolean(busy)}>
          {busy === 'save' ? 'Connecting…' : 'Save and connect'}
        </button>
      </div>
    </form>
  );
}

export default function McpSettings() {
  const tabsId = useId();
  const tabButtons = useRef({});
  const [tab, setTab] = useState('mine');
  const [servers, setServers] = useState(null);
  const [form, setForm] = useState(null);
  const [remove, setRemove] = useState(null);
  const [working, setWorking] = useState(null);
  const [inspection, setInspection] = useState(null);
  const [error, setError] = useState('');
  const operation = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    runMcp('list', {}, controller.signal).then((response) => {
      if (response.error) setError(response.error);
      setServers(response.servers || []);
    }).catch(() => { if (!controller.signal.aborted) { setServers([]); setError('Could not load MCP settings.'); } });
    return () => { controller.abort(); operation.current?.abort(); };
  }, []);

  const handleTabKey = (event) => {
    const other = tab === 'mine' ? 'presets' : 'mine';
    const next = { ArrowLeft: other, ArrowRight: other, Home: 'mine', End: 'presets' }[event.key];
    if (!next) return;
    event.preventDefault();
    setTab(next);
    tabButtons.current[next]?.focus();
  };

  const closeForm = () => {
    operation.current?.abort();
    operation.current = null;
    setForm(null);
    setWorking(null);
    setError('');
    setInspection(null);
  };
  const showForm = (server, preset) => {
    setForm({ server, preset });
    setInspection(null);
    setError('');
  };
  const perform = async (action, data) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setError('');
    setInspection(null);
    setWorking({ action: data.authorize ? 'authorize' : action, id: data.config?.id || data.id });
    let closePopup;
    try {
      if (data.authorize) closePopup = prepareMcpSignIn();
      const response = await runMcp(action, { ...data, token: newMcpId() }, controller.signal);
      if (response.error) {
        setError(response.error);
        return;
      }
      if (response.tools) setInspection({ ...response, id: data.config.id });
      if (action !== 'test') {
        const refreshed = await runMcp('list', {}, controller.signal);
        if (refreshed.error) setError(refreshed.error);
        else {
          setServers(refreshed.servers);
          if (action === 'save') setTab('mine');
        }
        setForm(null);
        setRemove(null);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(data.authorize && !closePopup ? err.message : 'The MCP settings could not be updated.');
    } finally {
      closePopup?.();
      if (operation.current === controller) {
        operation.current = null;
        if (!controller.signal.aborted) setWorking(null);
      }
    }
  };

  if (form) return (
    <section className="p-5 sm:p-6">
      <ServerForm initial={form.server} preset={form.preset} busy={working?.action} error={error} inspection={inspection} onClose={closeForm} onRequest={perform} />
    </section>
  );

  return (
    <section className="space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">MCP servers</h3>
          <p className="mt-1 text-sm text-slate-600">Connect tools for use in Build and Ask.</p>
        </div>
        {tab === 'mine' && <button type="button" className={PRIMARY_BUTTON} disabled={!servers || Boolean(working)} onClick={() => showForm(null)}>
          <Plus size={15} aria-hidden="true" /> Add server
        </button>}
      </div>
      <div role="tablist" aria-label="MCP server lists" onKeyDown={handleTabKey}
        className="inline-flex gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-black/30 dark:ring-1 dark:ring-white/10">
        {MCP_TABS.map(({ id, label }) => (
          <button key={id} ref={(node) => { tabButtons.current[id] = node; }}
            type="button" role="tab" id={`${tabsId}-tab-${id}`} aria-controls={`${tabsId}-panel-${id}`}
            aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}
            className={`rounded-md px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${
              tab === id ? 'bg-surface text-slate-900 shadow-sm dark:bg-white/12' : 'text-slate-600 hover:text-slate-900'
            }`}>
            {label}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div role="tabpanel" id={`${tabsId}-panel-mine`} aria-labelledby={`${tabsId}-tab-mine`} hidden={tab !== 'mine'} tabIndex={0} className="space-y-3">
        {!servers ? <p role="status" className="text-sm text-slate-600">Loading servers…</p> : null}
        {servers?.length === 0 && <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600">No MCP servers added yet.</p>}
        {servers?.map((server) => (
          <article key={server.id} className="space-y-3 rounded-xl border border-slate-200 p-3">
            <div className="flex items-start gap-2.5">
              <Server size={17} className="mt-0.5 shrink-0 text-slate-500" aria-hidden="true" />
              <div className="min-w-0">
                <h4 className="wrap-break-word text-sm font-semibold text-slate-900">{server.name}</h4>
                <p className="break-all text-xs text-slate-600">{server.command || server.url}</p>
                <p className="mt-0.5 text-xs text-slate-600">{TRANSPORTS[server.transport]} · {server.enabled ? 'Enabled' : 'Disabled'}</p>
              </div>
            </div>
            {server.credentialSessionOnly && <p className="text-xs text-slate-600">Credentials are available for this session only.</p>}
            {inspection?.id === server.id && <ToolList inspection={inspection} />}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={SECONDARY_BUTTON} disabled={Boolean(working)} onClick={() => perform('test', { config: server })}>
                {working?.id === server.id && working.action === 'test' ? 'Testing…' : 'Test connection'}
              </button>
              <button type="button" className={SECONDARY_BUTTON} disabled={Boolean(working)} onClick={() => showForm(server)}>Edit</button>
              <button type="button" className={SECONDARY_BUTTON} disabled={Boolean(working)} onClick={() => perform('enabled', { id: server.id, enabled: !server.enabled })}>{server.enabled ? 'Disable' : 'Enable'}</button>
              <button type="button" className={SECONDARY_BUTTON} disabled={Boolean(working)} onClick={() => setRemove(server)}>Remove</button>
            </div>
          </article>
        ))}
      </div>
      <div role="tabpanel" id={`${tabsId}-panel-presets`} aria-labelledby={`${tabsId}-tab-presets`} hidden={tab !== 'presets'} tabIndex={0} className="space-y-3">
        <h4 className="text-sm font-semibold text-slate-900">Verified server presets</h4>
        <ul className="grid gap-3 sm:grid-cols-2">
          {MCP_PRESETS.map((preset) => {
            const added = servers?.some((server) => server.transport === 'http' && server.url === preset.url);
            return (
              <li key={preset.url} className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-x-2">
                  <div className="flex items-center gap-2">
                    <img src={preset.icon} alt="" width={32} height={32}
                      className="size-8 shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1" />
                    <h5 className="text-sm font-semibold text-slate-900">{preset.name}</h5>
                  </div>
                  <a href={preset.docs} target="_blank" rel="noopener noreferrer"
                    aria-label={`${preset.name} documentation`} className="text-xs text-slate-700 underline">Docs</a>
                </div>
                <p className="text-xs text-slate-600">{preset.description}</p>
                <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-600">{preset.authLabel}</span>
                  <button type="button" className={SECONDARY_BUTTON} disabled={added || !servers || Boolean(working)}
                    aria-label={added ? `${preset.name} already added` : `Set up ${preset.name}`}
                    onClick={() => showForm(null, preset)}>
                    {added ? 'Added' : 'Set up'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {remove && createPortal(<ConfirmModal
        title="Remove MCP server?"
        confirmLabel="Remove"
        busyLabel="Removing…"
        busy={Boolean(working)}
        onClose={() => { if (!working) setRemove(null); }}
        onConfirm={() => perform('remove', { id: remove.id })}
        confirmClass={PRIMARY_BUTTON}
      >
        <p className="wrap-break-word text-sm text-slate-700">This removes {remove.name} and its saved credentials.</p>
        {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      </ConfirmModal>, document.body)}
    </section>
  );
}

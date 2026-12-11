import { useRef, useState } from 'react';
import { Sun, Moon, Monitor, X, Palette, LayoutGrid, Sparkles, Trash2, ShieldAlert, TriangleAlert, HardDrive, Plug, Wrench, Lightbulb, RotateCcw, Info, Server } from 'lucide-react';
import Modal from './Modal';
import ConfirmModal from './ConfirmModal';
import ConnectorsSettings from './ConnectorsSettings';
import SkillsSettings from './SkillsSettings';
import McpSettings from './McpSettings';
import DataSettings from './DataSettings';
import AboutSettings from './AboutSettings';
import { UpdateCheckButton, UpdateCheckResult } from './UpdateCheckButton';
import { useUpdateCheck } from '../hooks/useUpdateCheck';
import DesktopProviderSettings from './DesktopProviderSettings';
import OutputTokenSettings from './OutputTokenSettings';
import BuildStepSetting from './BuildStepSetting';
import {
  SelectMenu, SettingRow, Switch, TabList, PRIMARY_BUTTON, SECONDARY_BUTTON, TAB_PANEL_CLASS,
} from './SettingControls';
import { isDesktop } from '../lib/desktop';
import {
  CHAT_FONT_OPTIONS,
  loadCheckUpdates, saveCheckUpdates,
  loadConfirmDragMoves, saveConfirmDragMoves,
} from '../lib/config';
import { EFFORT_LABELS, nearestLevel, staticReasoningLevels } from '../../electron/server/reasoning.js';
import { CURRENT_VERSION, isHostedWeb } from '../lib/updates';

// Settings modal, split into tabs: Appearance (theme from useTheme in
// App, chat font size from useChatFont, build pane side), Workspace (code
// view), AI (your own AI provider, then reasoning, suggested prompts),
// Connectors (services the AI wires into projects), Tools (built-in extras
// like SEO and My images, the native connectors), Skills (abilities the AI
// can use or be asked to use, like clarifying questions), Data (project backup and the desktop projects folder),
// About (logo, version, copyright, then the legal links and open source licenses),
// and Danger Zone (deleting all projects, factory reset).
const CHAT_FONT_LABELS = { small: 'Small', default: 'Default', large: 'Large', xlarge: 'XL' };
// The option buttons show an "A" at the size it selects -- the preview IS the label.
const CHAT_FONT_PREVIEW = { small: 'text-[12px]', default: 'text-sm', large: 'text-base', xlarge: 'text-lg' };
// One line under each reasoning level in its dropdown.
const EFFORT_HINTS = {
  none: 'Fastest and cheapest, no extra thinking',
  minimal: 'A quick think before answering',
  low: 'Light thinking, still quick',
  medium: 'A balance of speed and care',
  high: 'Thorough, for complex projects',
  xhigh: 'Very thorough, noticeably slower',
  max: 'Deepest thinking, slowest and costliest',
};
const PROVIDER_NAMES = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini', xai: 'xAI', deepseek: 'DeepSeek', openrouter: 'OpenRouter', ollama: 'Ollama', lmstudio: 'LM Studio' };

// The levels the active provider and model accept (useReasoningLevels in
// App). The saved choice isn't overwritten when it isn't offered: the
// nearest offered level is shown and used until the user picks one.
function ReasoningSetting({ value, onChange, reasoning }) {
  const { levels, defaultLevel, note, providerId, model } = reasoning;
  const source = providerId ? `${PROVIDER_NAMES[providerId] || providerId} · ${model}` : null;
  const shown = nearestLevel(value, levels);
  const options = levels.map((level) => ({
    value: level,
    label: EFFORT_LABELS[level],
    hint: EFFORT_HINTS[level],
    badge: level === defaultLevel ? 'Default' : undefined,
  }));
  const description = levels.length
    ? <>How much the AI thinks before writing code. Higher suits complex apps but is slower and costs more. {source ? <>Levels for <strong>{source}</strong>{defaultLevel ? <> (default: {EFFORT_LABELS[defaultLevel]})</> : null}.</> : 'Choose a provider above to see its levels.'}</>
    : <>{note}{source ? <> ({source})</> : null}</>;
  return (
    <SettingRow id="set-reasoning-build" title="Reasoning" description={description}>
      {levels.length ? (
        <SelectMenu label="Reasoning" labelledBy="set-reasoning-build" value={shown} onChange={onChange} options={options} />
      ) : null}
    </SettingRow>
  );
}

const GENERIC_REASONING = { ...staticReasoningLevels(null), providerId: null, model: null };

const TABS = [
  { id: 'appearance', label: 'Appearance', Icon: Palette },
  { id: 'workspace', label: 'Workspace', Icon: LayoutGrid },
  { id: 'ai', label: 'AI', Icon: Sparkles },
  { id: 'connectors', label: 'Extensions', Icon: Plug },
  { id: 'mcp', label: 'MCP', Icon: Server },
  { id: 'tools', label: 'Tools', Icon: Wrench },
  { id: 'skills', label: 'Skills', Icon: Lightbulb },
  { id: 'data', label: 'Data', Icon: HardDrive },
  { id: 'about', label: 'About', Icon: Info },
  { id: 'danger', label: 'Danger Zone', Icon: ShieldAlert },
];
const TAB_STORAGE_KEY = 'orion-settings-tab';

const loadTab = (tabs) => {
  try {
    // Tabs that were merged into another: API into AI, Legal and Licenses into About.
    const raw = sessionStorage.getItem(TAB_STORAGE_KEY);
    const stored = { api: 'ai', legal: 'about', licenses: 'about' }[raw] || raw;
    return tabs.some((t) => t.id === stored) ? stored : tabs[0].id;
  } catch {
    return tabs[0].id;
  }
};

function Segmented({ label, value, options, onChange, renderOption }) {
  return (
    <div className="nav-segmented-group" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          aria-label={option.ariaLabel}
          title={option.ariaLabel}
          onClick={() => onChange(option.value)}
          className={`nav-segmented-btn ${value === option.value ? 'nav-segmented-btn-active' : ''}`}
        >
          {renderOption ? renderOption(option) : <span>{option.label}</span>}
        </button>
      ))}
    </div>
  );
}

export default function SettingsModal({
  onClose,
  themePreference,
  onThemePreferenceChange,
  resolvedTheme,
  chatFont,
  onChatFontChange,
  showCodeView,
  onShowCodeViewChange,
  askClarifyingQuestions,
  onAskClarifyingQuestionsChange,
  promptSuggestions,
  onPromptSuggestionsChange,
  multiFileProjects,
  onMultiFileProjectsChange,
  gameEngineRouter,
  onGameEngineRouterChange,
  websiteAddonRouter,
  onWebsiteAddonRouterChange,
  autoFollowCode,
  onAutoFollowCodeChange,
  codeAutocomplete,
  onCodeAutocompleteChange,
  liveCodePreview,
  onLiveCodePreviewChange,
  buildPaneSide,
  onBuildPaneSideChange,
  showSplashScreen = true,
  onShowSplashScreenChange,
  buildReasoningEffort = 'medium',
  onBuildReasoningEffortChange,
  reasoningLevels = GENERIC_REASONING,
  onDeleteAllProjects,
  onResetApp,
  onRestartOnboarding,
  projectCount = 0,
  initialTab = null,
  seoProject = null,
  galleryProject = null,
}) {
  const tabs = TABS;
  const [tab, setTab] = useState(() => (tabs.some((t) => t.id === initialTab) ? initialTab : loadTab(tabs)));
  const [checkUpdates, setCheckUpdates] = useState(loadCheckUpdates);
  // The extension page open on the Extensions and Tools tabs, kept here so
  // switching to another tab and back returns to it.
  const [connectorPages, setConnectorPages] = useState({ services: [], tools: [] });
  const connectorPagesFor = (kind) => ({
    pageStack: connectorPages[kind],
    onPageStackChange: (update) => setConnectorPages((pages) => ({
      ...pages,
      [kind]: typeof update === 'function' ? update(pages[kind]) : update,
    })),
  });
  const onCheckUpdatesChange = (enabled) => {
    setCheckUpdates(enabled);
    saveCheckUpdates(enabled);
  };
  const [confirmDragMoves, setConfirmDragMoves] = useState(loadConfirmDragMoves);
  const onConfirmDragMovesChange = (enabled) => {
    setConfirmDragMoves(enabled);
    saveConfirmDragMoves(enabled);
  };
  const updateCheck = useUpdateCheck();
  // The AI tab's provider panel reports unsaved edits here. Leaving the tab or
  // closing Settings with any asks first (Save / Discard / Keep editing), so
  // details typed in aren't silently lost by clicking Done.
  const providerGuardRef = useRef(null);
  const [pendingLeave, setPendingLeave] = useState(null); // { run, complete } while asking
  const [isSavingProvider, setIsSavingProvider] = useState(false);
  // The saved AI settings, from the provider panel: the output token fields
  // depend on which provider is in use.
  const [providerInfo, setProviderInfo] = useState(null);
  const leaveAfterCheck = (run) => {
    const guard = providerGuardRef.current;
    if (guard?.unsaved) setPendingLeave({ run, complete: guard.complete });
    else run();
  };
  const saveProviderAndLeave = async () => {
    setIsSavingProvider(true);
    const ok = await providerGuardRef.current?.save();
    setIsSavingProvider(false);
    const leave = pendingLeave;
    setPendingLeave(null);
    if (ok) leave?.run();
  };
  const discardProviderAndLeave = () => {
    const leave = pendingLeave;
    setPendingLeave(null);
    leave?.run();
  };
  const closeSettings = () => leaveAfterCheck(onClose);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);
  const [deleteAllError, setDeleteAllError] = useState(null);

  const [confirmResetApp, setConfirmResetApp] = useState(false);
  const [isResettingApp, setIsResettingApp] = useState(false);

  const handleDeleteAll = async () => {
    setIsDeletingAll(true);
    setDeleteAllError(null);
    const ok = await onDeleteAllProjects();
    setIsDeletingAll(false);
    setConfirmDeleteAll(false);
    if (!ok) setDeleteAllError('Some projects could not be deleted. Try again.');
  };

  const handleResetAppConfirm = async () => {
    setIsResettingApp(true);
    await onResetApp();
  };

  const selectTab = (id) => {
    if (id === tab) return;
    leaveAfterCheck(() => {
      setTab(id);
      try { sessionStorage.setItem(TAB_STORAGE_KEY, id); } catch { /* storage unavailable */ }
    });
  };

  return (
    <Modal
      zIndex={60}
      cardClass="w-full max-w-lg sm:max-w-2xl xl:max-w-3xl h-[min(90dvh,44rem)] sm:h-auto max-h-[90vh] bg-surface rounded-2xl shadow-2xl border border-slate-200 overflow-hidden animate-scale-in flex flex-col"
      cardProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'settings-title' }}
    >
      <div className="shrink-0 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
        <h2 id="settings-title" className="text-xl font-bold text-slate-900">Settings</h2>
        <button
          type="button"
          onClick={closeSettings}
          className="text-slate-500 hover:text-slate-900 p-1.5 rounded-lg hover:bg-slate-100 transition-colors"
          aria-label="Close"
        >
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
        <TabList tabs={tabs} active={tab} onSelect={selectTab} idPrefix="settings" label="Settings categories" />

        <div
          role="tabpanel"
          id={`settings-panel-${tab}`}
          aria-labelledby={`settings-tab-${tab}`}
          tabIndex={0}
          className={`${TAB_PANEL_CLASS} divide-y divide-slate-200`}
        >
          {tab === 'appearance' && (
            <>
              <SettingRow
                id="set-theme"
                title="Theme"
                description={
                  themePreference === 'system'
                    ? `Following your system setting — currently ${resolvedTheme}.`
                    : `Always ${themePreference}. Your system setting is ignored.`
                }
              >
                <Segmented
                  label="Theme"
                  value={themePreference}
                  onChange={onThemePreferenceChange}
                  options={[
                    { value: 'light', label: 'Light', Icon: Sun },
                    { value: 'dark', label: 'Dark', Icon: Moon },
                    { value: 'system', label: 'System', Icon: Monitor },
                  ]}
                  renderOption={(o) => (<><o.Icon size={14} /><span>{o.label}</span></>)}
                />
              </SettingRow>
              <SettingRow
                id="set-font"
                title="Build pane font"
                description="Text size for the entire build pane, including starter ideas, chat conversation, and prompt input."
              >
                <Segmented
                  label="Build pane font size"
                  value={chatFont}
                  onChange={onChatFontChange}
                  options={CHAT_FONT_OPTIONS.map((value) => ({ value, label: CHAT_FONT_LABELS[value], ariaLabel: CHAT_FONT_LABELS[value] }))}
                  renderOption={(o) => (
                    <>
                      <span className={`font-semibold leading-none ${CHAT_FONT_PREVIEW[o.value]}`}>A</span>
                      <span className="sr-only">{o.label}</span>
                    </>
                  )}
                />
              </SettingRow>
              <SettingRow
                id="set-side"
                title="Build pane position"
                description="Show the build pane on the left or right of the preview. Applies on wider screens."
              >
                <Segmented
                  label="Build pane position"
                  value={buildPaneSide}
                  onChange={onBuildPaneSideChange}
                  options={[{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }]}
                />
              </SettingRow>
              {onShowSplashScreenChange && (
                <SettingRow
                  id="set-splash"
                  title="Launch splash screen"
                  description="Show a brief welcome splash screen each time the app starts."
                >
                  <Switch checked={showSplashScreen} onChange={onShowSplashScreenChange} labelledBy="set-splash" />
                </SettingRow>
              )}
            </>
          )}

          {tab === 'workspace' && (
            <>
              <SettingRow id="set-code" title="Code view" description="Show the Code tab in the preview toolbar to inspect and edit the generated code.">
                <Switch checked={showCodeView} onChange={onShowCodeViewChange} labelledBy="set-code" />
              </SettingRow>
              <SettingRow id="set-follow" title="Auto Follow Code" description="Auto-scroll the Code tab to follow the latest line as the app is generated.">
                <Switch checked={autoFollowCode} onChange={onAutoFollowCodeChange} labelledBy="set-follow" />
              </SettingRow>
              <SettingRow id="set-autocomplete" title="Code autocomplete" description="Suggest words as you type when editing code in the Code tab. Suggestions come from your own code and common keywords, never the AI.">
                <Switch checked={codeAutocomplete} onChange={onCodeAutocompleteChange} labelledBy="set-autocomplete" />
              </SettingRow>
              <SettingRow id="set-livecode" title="Live code preview" description="Show the code being written in the preview pane while an app is generated.">
                <Switch checked={liveCodePreview} onChange={onLiveCodePreviewChange} labelledBy="set-livecode" />
              </SettingRow>
              <SettingRow id="set-confirm-drag" title="Confirm drag moves" description="Ask before moving an element you dragged to a new spot in click-to-edit.">
                <Switch checked={confirmDragMoves} onChange={onConfirmDragMovesChange} labelledBy="set-confirm-drag" />
              </SettingRow>
              {!isHostedWeb && (
                <SettingRow
                  id="set-updates"
                  title="Check for updates"
                  description={`You're on AppBlips ${CURRENT_VERSION}. Checks for new versions at launch and every hour. The update service sees your IP address.`}
                  details={updateCheck.result ? <UpdateCheckResult result={updateCheck.result} /> : null}
                >
                  <div className="flex items-center gap-3">
                    <UpdateCheckButton checking={updateCheck.checking} onCheck={updateCheck.check} />
                    <Switch checked={checkUpdates} onChange={onCheckUpdatesChange} labelledBy="set-updates" />
                  </div>
                </SettingRow>
              )}
              {onRestartOnboarding && (
                <SettingRow id="set-onboarding" title="Replay onboarding" description={`Walk through the welcome introduction (${isDesktop ? 'name, avatar and projects folder' : 'name and avatar'}) and AI setup again. Your projects and current AI setup are kept unless you save a new one.`}>
                  <button
                    type="button"
                    onClick={() => leaveAfterCheck(onRestartOnboarding)}
                    aria-labelledby="set-onboarding"
                    className={SECONDARY_BUTTON}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    Replay
                  </button>
                </SettingRow>
              )}
            </>
          )}

          {tab === 'data' && <DataSettings />}

          {tab === 'about' && <AboutSettings />}

          {tab === 'danger' && (
            <>
              <SettingRow
                id="set-delete-all"
                title="Delete all saved projects"
                description={deleteAllError || 'Permanently remove every saved project with its version history. This cannot be undone.'}
              >
                <button
                  type="button"
                  onClick={() => setConfirmDeleteAll(true)}
                  disabled={isDeletingAll}
                  aria-labelledby="set-delete-all"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 px-3 py-1.5 text-sm font-semibold text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
                >
                  <Trash2 size={14} aria-hidden="true" />
                  Delete all
                </button>
              </SettingRow>
              <SettingRow
                id="set-reset-app"
                title="Reset app to factory defaults"
                description="Clear all data, settings, API keys, sign-ins, and projects. This resets the entire app to its beginning state."
              >
                <button
                  type="button"
                  onClick={() => setConfirmResetApp(true)}
                  disabled={isResettingApp}
                  aria-labelledby="set-reset-app"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 px-3 py-1.5 text-sm font-semibold text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
                >
                  <ShieldAlert size={14} aria-hidden="true" />
                  Factory Reset
                </button>
              </SettingRow>
            </>
          )}

          {tab === 'ai' && (
            <>
              <DesktopProviderSettings guardRef={providerGuardRef} onSavedChange={setProviderInfo} />
              <OutputTokenSettings provider={providerInfo} />
              <BuildStepSetting />
              <ReasoningSetting value={buildReasoningEffort} onChange={onBuildReasoningEffortChange} reasoning={reasoningLevels} />
              <SettingRow id="set-multi-file-projects" title="Multi-file projects" description="Applies to new apps, websites, and games, including those started by Smart studio. Turn this off to build each project as one HTML file.">
                <Switch checked={multiFileProjects} onChange={onMultiFileProjectsChange} labelledBy="set-multi-file-projects" />
              </SettingRow>
              <SettingRow id="set-prompt-suggestions" title="Suggested prompts" description="Show AI-suggested next prompts above the chat box after each build. Each build makes one extra AI request of about 2,000 tokens.">
                <Switch checked={promptSuggestions} onChange={onPromptSuggestionsChange} labelledBy="set-prompt-suggestions" />
              </SettingRow>
              <SettingRow id="set-engine-router" title="Smart game engine" description="The AI picks an engine for each game, like Phaser or Three.js. An engine named in your prompt always wins.">
                <Switch checked={gameEngineRouter} onChange={onGameEngineRouterChange} labelledBy="set-engine-router" />
              </SettingRow>
              <SettingRow id="set-addon-router" title="Smart website add-ons" description="The AI adds libraries a website needs, like GSAP or Chart.js. Off uses plain JavaScript only.">
                <Switch checked={websiteAddonRouter} onChange={onWebsiteAddonRouterChange} labelledBy="set-addon-router" />
              </SettingRow>
            </>
          )}

          {tab === 'connectors' && <ConnectorsSettings key="services" seoProject={seoProject} galleryProject={galleryProject} {...connectorPagesFor('services')} />}

          {tab === 'mcp' && <McpSettings />}

          {tab === 'skills' && <SkillsSettings enabled={askClarifyingQuestions} onEnabledChange={onAskClarifyingQuestionsChange} />}

          {tab === 'tools' && <ConnectorsSettings key="tools" kind="tools" seoProject={seoProject} galleryProject={galleryProject} {...connectorPagesFor('tools')} />}

        </div>
      </div>

      <div className="shrink-0 bg-slate-50 border-t border-slate-200 px-6 py-3 flex justify-end gap-3">
        <button
          type="button"
          onClick={closeSettings}
          className={PRIMARY_BUTTON}
        >
          Done
        </button>
      </div>
      {pendingLeave && (
        <ConfirmModal
          title="Save your AI provider?"
          subtitle="You changed it but haven't saved."
          onClose={() => { if (!isSavingProvider) setPendingLeave(null); }}
          cancelLabel="Keep editing"
          secondaryLabel="Discard changes"
          onSecondary={discardProviderAndLeave}
          onConfirm={saveProviderAndLeave}
          confirmLabel="Save"
          busyLabel="Saving…"
          busy={isSavingProvider}
          confirmDisabled={!pendingLeave.complete}
          confirmClass={PRIMARY_BUTTON}
        >
          <p className="text-sm text-slate-600 leading-relaxed">
            {pendingLeave.complete
              ? 'Save the provider, model and API key you entered so AppBlips can use them?'
              : 'The model or API key is still empty. Fill them in and save, or discard your changes.'}
          </p>
        </ConfirmModal>
      )}
      {confirmDeleteAll && (
        <ConfirmModal
          title="Delete all saved projects?"
          subtitle={projectCount ? `${projectCount} saved ${projectCount === 1 ? 'project' : 'projects'} will be removed.` : undefined}
          onClose={() => { if (!isDeletingAll) setConfirmDeleteAll(false); }}
          onConfirm={handleDeleteAll}
          confirmLabel="Delete all"
          busyLabel="Deleting…"
          busy={isDeletingAll}
          confirmClass="inline-flex items-center gap-1.5 rounded-lg px-5 py-2 font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors"
        >
          <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-slate-600 leading-relaxed flex items-start gap-3">
            <TriangleAlert size={18} className="text-red-500 shrink-0 mt-0.5" />
            <span>
              Every saved project and its version history will be permanently deleted. This cannot be undone.
            </span>
          </div>
        </ConfirmModal>
      )}
      {confirmResetApp && (
        <ConfirmModal
          title="Factory Reset?"
          subtitle="Everything will be wiped out."
          onClose={() => { if (!isResettingApp) setConfirmResetApp(false); }}
          onConfirm={handleResetAppConfirm}
          confirmLabel="Reset App"
          busyLabel="Resetting…"
          busy={isResettingApp}
          confirmClass="inline-flex items-center gap-1.5 rounded-lg px-5 py-2 font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors"
        >
          <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-slate-600 leading-relaxed flex items-start gap-3">
            <TriangleAlert size={18} className="text-red-500 shrink-0 mt-0.5" />
            <span>
              All projects, history, and settings will be permanently removed, and you’ll be signed out of every connected service. The app will restart. This cannot be undone.
            </span>
          </div>
        </ConfirmModal>
      )}
    </Modal>
  );
}

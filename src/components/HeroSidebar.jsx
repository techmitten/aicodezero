import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  FolderOpen, PanelLeftClose, PanelLeftOpen, Settings,
  CircleHelp, MessageSquare, MessageSquarePlus, Plug, Menu, X, Github, ShieldCheck, ScrollText,
  History, Compass, Sun, Moon, DoorOpen, Power, ChevronDown,
  Sparkles, FolderUp, LayoutGrid, Megaphone,
} from 'lucide-react';
import { DOCS_URL, GITHUB_URL, DISCORD_URL } from '../lib/constants';
import { SHORTCUT_HINTS } from '../lib/shortcuts';
import { isDesktop, desktopBridge } from '../lib/desktop';
import { safeStorage } from '../lib/config';
import { displayBuildPrompt } from '../lib/buildMessages';
import DiscordIcon from './DiscordIcon';
import FeedbackModal from './FeedbackModal';
import ChatModeToggle from './ChatModeToggle';
import ProjectRowMenu from './ProjectRowMenu';
import { RenameProjectModal, DeleteProjectModal } from './ProjectActionModals';

const MAX_RECENTS = 5;
const PRIVACY_URL = 'https://www.aicodezero.com/privacy';
const TERMS_URL = 'https://www.aicodezero.com/terms';

// Starting a new project returns to the smart studio picker ('auto'), which
// automatically selects App, Website, or Game from the user's prompt.
// legacy AppBlips id: kept so rail preferences survive the AI Code Zero rename.
const SAVED_OPEN_KEY = 'appblips-rail-saved-open';
const HISTORY_OPEN_KEY = 'appblips-rail-history-open';

// Whether one of the desktop rail's fold-out lists (Saved projects, History)
// is shown. Open unless the user has folded it away.
const loadFoldOpen = (key) => {
  try {
    return safeStorage('local')?.getItem(key) !== 'false';
  } catch {
    return true;
  }
};

const saveFoldOpen = (key, open) => {
  try {
    safeStorage('local')?.setItem(key, String(open));
  } catch {
    // Storage unavailable: the choice just doesn't persist.
  }
};

// The project's versions for the History list: newest first, grouped by chat
// session (newest session first). Each session is labelled Build N, or Chat N
// when every prompt in it was sent in Ask mode.
const historyGroups = (versions, chatSessions) => {
  const sessions = chatSessions.length > 0
    ? chatSessions
    : (versions.length > 0 ? [{ id: 'all', start: 0, end: versions.length - 1 }] : []);
  return sessions.map((session, position) => {
    const items = versions.slice(session.start, session.end + 1);
    const isAsk = items.length > 0 && items.every((ver) => ver.chatMode === 'ask');
    return {
      id: session.id ?? `session-${session.start}`,
      label: `${isAsk ? 'Chat' : 'Build'} ${position + 1}`,
      rows: items.map((ver, i) => ({ ver, idx: session.start + i })).reverse(),
    };
  }).reverse();
};

// Side rail of the studio shell (HeroLanding), shown from the home page
// through the whole build. Expanded (icon + label, plus a Recents list) or
// collapsed to an icon-only strip; below `lg` it folds into a compact top bar
// with a slide-out menu. It holds the ways to begin (a new app, website or
// game, Import, Explore), Tour (the part for the page you are on) and, once a
// build exists (`workspaceActive`), the workspace controls: History (the
// project's versions, a fold-out list; click one to restore it), Exit and
// (desktop) Quit, plus the
// Chat/Preview switch and new-chat key in the mobile top bar.
function RailItem({ icon: Icon, label, tip = label, collapsed, onClick, href, badge = null, primary = false, active = false, tour, tipKey, ariaPressed, ariaExpanded, ariaControls, ariaCurrent }) {
  const className = `hero-rail-item${primary ? ' hero-rail-item-primary' : ''}${active ? ' hero-rail-item-active' : ''}${collapsed ? ' is-collapsed' : ''}`;
  const content = (
    <>
      <Icon size={17} aria-hidden="true" className="shrink-0" />
      <span className="hero-rail-label hidden lg:inline">{label}</span>
      {badge}
    </>
  );
  // The tooltip only earns its place when the label is hidden.
  const tipProps = { 'data-tip': tip, 'data-tip-side': 'right', 'data-tour': tour, 'data-tip-key': tipKey };
  if (href) {
    return (
      <a href={href} draggable={false} target="_blank" rel="noopener noreferrer" className={className} aria-label={label} {...tipProps}>
        {content}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} className={className} aria-label={label} aria-pressed={ariaPressed} aria-expanded={ariaExpanded} aria-controls={ariaControls} aria-current={ariaCurrent} {...tipProps}>
      {content}
    </button>
  );
}

export default function HeroSidebar({
  collapsed,
  pinned = false,
  onToggleCollapsed,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  onKeyDown,
  peeking = false,
  studioMode = null,
  onNewProject,
  onImportSite,
  onOpenShowcase,
  whatsNewOpen = false,
  onToggleWhatsNew,
  onOpenApps,
  savedAppsCount = 0,
  recents = [],
  currentProjectId = null,
  onLoadProject,
  onRenameProject,
  onDeleteProject,
  onOpenSettings,
  onOpenExtensions,
  workspaceActive = false,
  versionsCount = 0,
  versions = [],
  chatSessions = [],
  currentVersionIndex = -1,
  onSwitchVersion,
  onStartTour,
  resolvedTheme = 'dark',
  onToggleTheme,
  onExit,
  mobileView,
  onMobileViewChange,
  onNewChat,
  canNewChat = false,
  chatMode = 'build',
  onChatModeChange,
  isGenerating = false,
}) {
  const recentProjects = recents.slice(0, MAX_RECENTS);

  // Desktop: with the rail open, Saved projects folds the saved list in and out
  // right here; collapsed to icons (or with nothing saved) it opens the
  // Saved projects window as before.
  const [savedOpen, setSavedOpen] = useState(() => loadFoldOpen(SAVED_OPEN_KEY));
  const savedInline = !collapsed && recents.length > 0;
  const savedListShown = savedInline && savedOpen;
  const handleSavedClick = () => {
    if (!savedInline) {
      onOpenApps?.();
      return;
    }
    setSavedOpen((open) => {
      saveFoldOpen(SAVED_OPEN_KEY, !open);
      return !open;
    });
  };

  // History: the project's versions fold out under its key. Folded to icons
  // the list can't show, so a click there opens it for when the rail opens.
  const [historyOpen, setHistoryOpen] = useState(() => loadFoldOpen(HISTORY_OPEN_KEY));
  const historyShown = workspaceActive && !collapsed && historyOpen && versions.length > 0;
  const groups = workspaceActive ? historyGroups(versions, chatSessions) : [];
  const showGroupLabels = groups.length > 1;
  const handleHistoryClick = () => {
    const next = collapsed ? true : !historyOpen;
    saveFoldOpen(HISTORY_OPEN_KEY, next);
    setHistoryOpen(next);
  };
  const versionLabel = (idx) => (idx === currentVersionIndex ? `Version ${idx + 1}, current` : `Restore version ${idx + 1}`);

  // A saved project's ⋯ menu, and the Rename or Delete dialog it opens.
  const [rowMenuId, setRowMenuId] = useState(null);
  // The rows hide when the rail folds to icons; don't leave a menu floating.
  if (!savedListShown && rowMenuId !== null) setRowMenuId(null);
  const [projectAction, setProjectAction] = useState(null); // { kind: 'rename' | 'delete', project }
  const rowActions = Boolean(onRenameProject && onDeleteProject);

  // On the home page the studio you are in is the current one.
  const currentStudio = workspaceActive || whatsNewOpen ? null : studioMode;

  // Slide-out menu below lg.
  const [menuOpen, setMenuOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setMenuOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);
  // Closes first so a modal (Settings, Saved projects) doesn't open over the panel.
  const fromMenu = (fn) => () => { setMenuOpen(false); fn?.(); };
  const themeTip = resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  const ThemeIcon = resolvedTheme === 'dark' ? Sun : Moon;

  return (
    <>
    {/* On desktop the slot holds the rail's place in the layout (icon width,
        or full width when pinned) and the rail is positioned inside it, so a
        hover peek floats over the stage instead of pushing it aside. Below lg
        the slot is `display: contents` and the rail is the top bar. */}
    <div className={`hero-rail-slot${pinned ? ' is-pinned' : ''}`}>
    <aside
      className={`hero-rail shrink-0 flex flex-row lg:flex-col items-center lg:items-stretch gap-1 px-2 py-2 lg:px-2.5 lg:py-3 ${collapsed ? 'lg:w-15' : 'lg:w-56'}${peeking ? ' is-peeking' : ''}`}
      aria-label="Studio navigation"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    >
      <div className={`hero-rail-brand flex items-center gap-2 px-1.5 ${collapsed ? 'is-collapsed' : ''}`}>
        <span className="hero-rail-brand-mark flex items-center gap-2 min-w-0">
          <img src="/favicon.svg" alt="" aria-hidden="true" width={24} height={24} className="h-6 w-6 shrink-0" />
          {/* Two wordmarks, one per theme. Fades out smoothly when the desktop rail collapses to icons. */}
          <span className="hero-rail-wordmark">
            <img src="/aicodezero-wordmark-dark.svg" alt="AI Code Zero" width={1963} height={276} className="hero-rail-wordmark-img studio-logo-dark" />
            <img src="/aicodezero-wordmark-light.svg" alt="" aria-hidden="true" width={1963} height={276} className="hero-rail-wordmark-img studio-logo-light" />
          </span>
        </span>
        <button
          type="button"
          onClick={onToggleCollapsed}
          className="hero-rail-toggle hidden lg:inline-flex"
          aria-label={pinned ? 'Unpin side panel' : 'Pin side panel open'}
          aria-pressed={pinned}
          data-tip={pinned ? 'Unpin side panel' : 'Pin side panel open'}
          data-tip-side="right"
        >
          {pinned ? <PanelLeftClose size={16} aria-hidden="true" /> : <PanelLeftOpen size={16} aria-hidden="true" />}
        </button>
      </div>

      {/* Below lg the workspace shows one pane at a time; the Chat/Preview
          switch and the new-chat key ride in this top bar. */}
      {workspaceActive && onMobileViewChange && (
        <div
          className="header-view-switch nav-segmented-group nav-segmented-compact lg:hidden min-w-0 flex-1 max-w-56 ml-auto"
          role="group"
          aria-label="Workspace view"
        >
          <button
            type="button"
            onClick={() => onMobileViewChange('chat')}
            aria-pressed={mobileView === 'chat'}
            className={`nav-segmented-btn flex-1 text-xs uppercase tracking-wider font-bold ${mobileView === 'chat' ? 'nav-segmented-btn-active' : ''}`}
          >
            Chat
          </button>
          <button
            type="button"
            onClick={() => onMobileViewChange('preview')}
            aria-pressed={mobileView === 'preview'}
            className={`nav-segmented-btn flex-1 text-xs uppercase tracking-wider font-bold ${mobileView === 'preview' ? 'nav-segmented-btn-active' : ''}`}
          >
            Preview
          </button>
        </div>
      )}

      <div className="ml-auto flex items-center gap-1 lg:hidden">
        {/* Build/Ask, which sits in the build pane's header at lg and up;
            that header is folded away here. Only with the chat showing. */}
        {workspaceActive && onChatModeChange && mobileView === 'chat' && (
          <ChatModeToggle chatMode={chatMode} onChatModeChange={onChatModeChange} disabled={isGenerating} className="hero-rail-mode" />
        )}
        <button
          type="button"
          onClick={() => setMenuOpen(true)}
          className="hero-menu-btn"
          data-tour="menu"
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls="hero-mobile-menu"
        >
          <Menu size={18} aria-hidden="true" />
        </button>
      </div>

      <nav className="hidden lg:flex flex-col items-stretch gap-1 lg:flex-1 min-h-0" aria-label="Studio actions">
        {/* The ways to begin, one block so the home tour can point at it. */}
        <div className="flex flex-col items-stretch gap-1" data-tour="start">
        <RailItem
          icon={Sparkles}
          label="New project"
          tip="Start a new project (auto-picks App, Website or Game)"
          collapsed={collapsed}
          onClick={() => onNewProject?.('auto')}
          active={currentStudio === 'auto'}
          ariaCurrent={currentStudio === 'auto' ? 'page' : undefined}
        />
        {onImportSite && (
          <RailItem icon={FolderUp} label="Import a site" tip="Import an HTML page, a website .zip or a React + Vite project" collapsed={collapsed} onClick={onImportSite} />
        )}
        </div>
        <span className="hero-rail-sep" role="separator" />
        <RailItem
          icon={FolderOpen}
          label="Saved projects"
          tip="My saved projects"
          tipKey={SHORTCUT_HINTS.apps}
          tour="apps"
          collapsed={collapsed}
          onClick={handleSavedClick}
          ariaExpanded={savedInline ? savedOpen : undefined}
          ariaControls={savedInline ? 'hero-rail-saved' : undefined}
          badge={savedAppsCount > 0 ? (
            <>
              <span className="hero-rail-count hidden lg:inline-flex">{savedAppsCount}</span>
              <ChevronDown size={14} aria-hidden="true" className={`hero-rail-chevron${savedOpen ? ' is-open' : ''}`} />
            </>
          ) : null}
        />
        {recents.length > 0 && (
          <div
            id="hero-rail-saved"
            className={`hero-rail-saved hidden lg:flex${savedListShown ? '' : ' is-collapsed'}`}
            inert={!savedListShown}
            aria-hidden={!savedListShown}
          >
            <ul className="hero-rail-saved-inner chat-scrollbar flex flex-col gap-0.5 min-h-0" aria-label="Saved projects">
              {recents.map((project) => {
                const current = project.id === currentProjectId;
                return (
                  <li key={project.id} className={`hero-rail-recent-row${rowMenuId === project.id ? ' is-menu-open' : ''}`}>
                    <button
                      type="button"
                      onClick={() => onLoadProject?.(project)}
                      className={`hero-rail-recent${current ? ' is-current' : ''}${rowActions ? ' has-more' : ''}`}
                      aria-current={current ? 'true' : undefined}
                      title={project.name}
                    >
                      <span className="truncate">{project.name}</span>
                    </button>
                    {rowActions && (
                      <ProjectRowMenu
                        project={project}
                        open={rowMenuId === project.id}
                        onOpenChange={(open) => setRowMenuId(open ? project.id : null)}
                        onRename={() => setProjectAction({ kind: 'rename', project })}
                        onDelete={() => setProjectAction({ kind: 'delete', project })}
                      />
                    )}
                  </li>
                );
              })}
              <li>
                <button type="button" onClick={onOpenApps} className="hero-rail-recent hero-rail-manage">
                  <span className="truncate">View All</span>
                </button>
              </li>
            </ul>
          </div>
        )}

        {/* One block (key + list) so the build tour's spotlight takes in
            the versions too. */}
        {workspaceActive && (
          <div className="hero-rail-history flex flex-col items-stretch gap-1" data-tour="history">
            <RailItem
              icon={History}
              label="History"
              tip="Versions of this project"
              collapsed={collapsed}
              onClick={handleHistoryClick}
              ariaExpanded={!collapsed && versions.length > 0 ? historyOpen : undefined}
              ariaControls={!collapsed && versions.length > 0 ? 'hero-rail-history' : undefined}
              badge={versionsCount > 0 ? (
                <>
                  <span className="hero-rail-count hidden lg:inline-flex">{versionsCount}</span>
                  <ChevronDown size={14} aria-hidden="true" className={`hero-rail-chevron${historyOpen ? ' is-open' : ''}`} />
                </>
              ) : null}
            />
            {versions.length > 0 && (
              <div
                id="hero-rail-history"
                className={`hero-rail-saved hidden lg:flex${historyShown ? '' : ' is-collapsed'}`}
                inert={!historyShown}
                aria-hidden={!historyShown}
              >
                <ul className="hero-rail-saved-inner chat-scrollbar flex flex-col gap-0.5 min-h-0" aria-label="Version history">
                  {groups.map((group) => (
                    <li key={group.id} className="flex flex-col gap-0.5">
                      {showGroupLabels && <span className="hero-rail-history-group">{group.label}</span>}
                      <ul className="flex flex-col gap-0.5">
                        {group.rows.map(({ ver, idx }) => {
                          const current = idx === currentVersionIndex;
                          const text = displayBuildPrompt(ver) || 'Untitled change';
                          return (
                            <li key={ver.id ?? idx}>
                              <button
                                type="button"
                                onClick={() => onSwitchVersion?.(idx)}
                                className={`hero-rail-recent hero-rail-version${current ? ' is-current' : ''}`}
                                aria-current={current ? 'true' : undefined}
                                aria-label={`${versionLabel(idx)}: ${text}`}
                                title={ver.timestamp ? `${text} · ${ver.timestamp}` : text}
                              >
                                <span className="hero-rail-version-num">v{idx + 1}</span>
                                <span className="truncate">{text}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        {onOpenShowcase && (
          <RailItem icon={LayoutGrid} label="Explore" tip="See what others built with AI Code Zero" tour="explore" collapsed={collapsed} onClick={onOpenShowcase} />
        )}
        <span className="hidden lg:block lg:flex-1" aria-hidden="true" />

        {onStartTour && (
          <RailItem icon={Compass} label="Tour" tip={workspaceActive ? 'Take the workspace tour' : 'Take the tour of the basics'} tour="tour" collapsed={collapsed} onClick={onStartTour} />
        )}
        {onToggleWhatsNew && (
          <RailItem icon={Megaphone} label="What’s New" tip="Updates and announcements" collapsed={collapsed} onClick={onToggleWhatsNew} active={whatsNewOpen} ariaPressed={whatsNewOpen} />
        )}
        <RailItem icon={Plug} label="Extensions" tour="extensions" collapsed={collapsed} onClick={onOpenExtensions} />
        <RailItem icon={Settings} label="Settings" tour="settings" collapsed={collapsed} onClick={onOpenSettings} />
        <RailItem icon={MessageSquare} label="Feedback" collapsed={collapsed} onClick={() => setFeedbackOpen(true)} />
        <RailItem icon={CircleHelp} label="Help" tip="Open the AI Code Zero docs" tipKey={SHORTCUT_HINTS.help} tour="help" collapsed={collapsed} href={DOCS_URL} />
        <RailItem icon={ThemeIcon} label={resolvedTheme === 'dark' ? 'Light theme' : 'Dark theme'} tip={themeTip} collapsed={collapsed} onClick={onToggleTheme} />
        {workspaceActive && (
          <>
            <span className="hero-rail-sep" role="separator" />
            <RailItem icon={DoorOpen} label="Exit" tip="Close this project and go to the home page" collapsed={collapsed} onClick={onExit} />
            {isDesktop && (
              <RailItem icon={Power} label="Quit" tip="Quit AI Code Zero" collapsed={collapsed} onClick={() => desktopBridge.app.quit()} />
            )}
          </>
        )}
        {/* Community and legal links, only while the rail shows labels. */}
        <div className={`hero-rail-links${collapsed ? ' is-collapsed' : ''}`} inert={collapsed} aria-hidden={collapsed}>
          <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" aria-label="AI Code Zero on GitHub" title="AI Code Zero on GitHub">
            <Github size={14} aria-hidden="true" />
          </a>
          <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" aria-label="Join the AI Code Zero Discord" title="Join the AI Code Zero Discord">
            <DiscordIcon size={14} />
          </a>
          <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Privacy</a>
          <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">Terms</a>
        </div>
      </nav>
    </aside>
    </div>

    {/* Mobile slide-out menu (below lg). Always mounted so it can animate;
        `inert` keeps the closed panel out of tab order. Its panel styles live
        in studio-choice.css. */}
    <div className="hero-menu lg:hidden" data-open={menuOpen}>
      <div className="studio-menu-backdrop" onClick={() => setMenuOpen(false)} aria-hidden="true" />
      <aside id="hero-mobile-menu" className="studio-menu-panel" aria-label="Menu" inert={!menuOpen}>
        <div className="studio-menu-head">
          <span className="text-sm font-semibold">Menu</span>
          <button type="button" onClick={() => setMenuOpen(false)} aria-label="Close menu" className="hero-menu-btn">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="studio-menu-list">
          <p className="studio-menu-heading">New project</p>
          <button
            type="button"
            className="studio-menu-item"
            aria-current={currentStudio === 'auto' ? 'page' : undefined}
            onClick={fromMenu(() => onNewProject?.('auto'))}
          >
            <Sparkles size={18} aria-hidden="true" /> New project
          </button>
          {onImportSite && (
            <button type="button" className="studio-menu-item" onClick={fromMenu(onImportSite)}>
              <FolderUp size={18} aria-hidden="true" /> Import a site
            </button>
          )}
          <div className="studio-menu-sep" role="separator" />
          <p className="studio-menu-heading">Workspace</p>
          {workspaceActive && canNewChat && onNewChat && (
            <button type="button" className="studio-menu-item" onClick={fromMenu(onNewChat)}>
              <MessageSquarePlus size={18} aria-hidden="true" /> New chat
            </button>
          )}
          <button type="button" className="studio-menu-item" onClick={fromMenu(onOpenApps)}>
            <FolderOpen size={18} aria-hidden="true" /> Projects{savedAppsCount > 0 ? ` (${savedAppsCount})` : ''}
          </button>
          {onOpenShowcase && (
            <button type="button" className="studio-menu-item" onClick={fromMenu(onOpenShowcase)}>
              <LayoutGrid size={18} aria-hidden="true" /> Explore
            </button>
          )}
          {workspaceActive && versions.length > 0 && (
            <>
              <div className="studio-menu-sep" role="separator" />
              <p className="studio-menu-heading" id="hero-menu-history">History</p>
              <ul className="flex flex-col" aria-labelledby="hero-menu-history">
                {groups.map((group) => group.rows.map(({ ver, idx }, i) => {
                  const current = idx === currentVersionIndex;
                  const text = displayBuildPrompt(ver) || 'Untitled change';
                  return (
                    <li key={ver.id ?? idx}>
                      {showGroupLabels && i === 0 && <span className="studio-menu-subheading">{group.label}</span>}
                      <button
                        type="button"
                        className="studio-menu-item studio-menu-version"
                        aria-current={current ? 'true' : undefined}
                        aria-label={`${versionLabel(idx)}: ${text}`}
                        onClick={fromMenu(() => onSwitchVersion?.(idx))}
                      >
                        <span className="studio-menu-version-num">v{idx + 1}</span>
                        <span className="truncate">{text}</span>
                      </button>
                    </li>
                  );
                }))}
              </ul>
            </>
          )}
          {recentProjects.length > 0 && (
            <>
              <div className="studio-menu-sep" role="separator" />
              <p className="studio-menu-heading">Recents</p>
              {recentProjects.map((project) => (
                <button key={project.id} type="button" className="studio-menu-item" onClick={fromMenu(() => onLoadProject?.(project))}>
                  <span className="truncate">{project.name}</span>
                </button>
              ))}
            </>
          )}
          <div className="studio-menu-sep" role="separator" />
          <p className="studio-menu-heading">Preferences</p>
          <button type="button" className="studio-menu-item" onClick={fromMenu(onOpenExtensions)}>
            <Plug size={18} aria-hidden="true" /> Extensions
          </button>
          <button type="button" className="studio-menu-item" onClick={fromMenu(onOpenSettings)}>
            <Settings size={18} aria-hidden="true" /> Settings
          </button>
          <button type="button" className="studio-menu-item" onClick={fromMenu(onToggleTheme)}>
            <ThemeIcon size={18} aria-hidden="true" /> {resolvedTheme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
          <div className="studio-menu-sep" role="separator" />
          <p className="studio-menu-heading">Help &amp; Feedback</p>
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="studio-menu-item" onClick={fromMenu()}>
            <CircleHelp size={18} aria-hidden="true" /> Help
          </a>
          {onStartTour && (
            <button type="button" className="studio-menu-item" onClick={fromMenu(onStartTour)}>
              <Compass size={18} aria-hidden="true" /> Take the tour
            </button>
          )}
          {onToggleWhatsNew && (
            <button type="button" className="studio-menu-item" onClick={fromMenu(onToggleWhatsNew)}>
              <Megaphone size={18} aria-hidden="true" /> What’s New
            </button>
          )}
          <button type="button" className="studio-menu-item" onClick={fromMenu(() => setFeedbackOpen(true))}>
            <MessageSquare size={18} aria-hidden="true" /> Send feedback
          </button>
          <div className="studio-menu-sep" role="separator" />
          <p className="studio-menu-heading">Community</p>
          <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="studio-menu-item" onClick={fromMenu()}>
            <Github size={18} aria-hidden="true" /> GitHub
          </a>
          <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="studio-menu-item" onClick={fromMenu()}>
            <DiscordIcon size={18} /> Discord
          </a>
          <div className="studio-menu-sep" role="separator" />
          <p className="studio-menu-heading">Legal</p>
          <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="studio-menu-item" onClick={fromMenu()}>
            <ShieldCheck size={18} aria-hidden="true" /> Privacy Policy
          </a>
          <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" className="studio-menu-item" onClick={fromMenu()}>
            <ScrollText size={18} aria-hidden="true" /> Terms of Service
          </a>
          {workspaceActive && (
            <>
              <div className="studio-menu-sep" role="separator" />
              <button type="button" className="studio-menu-item" aria-label="Exit to the home page" onClick={fromMenu(onExit)}>
                <DoorOpen size={18} aria-hidden="true" /> Exit
              </button>
              {isDesktop && (
                <button type="button" className="studio-menu-item" aria-label="Quit AI Code Zero" onClick={() => desktopBridge.app.quit()}>
                  <Power size={18} aria-hidden="true" /> Quit App
                </button>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
    {projectAction?.kind === 'rename' && createPortal(
      <RenameProjectModal
        project={projectAction.project}
        projects={recents}
        onRename={onRenameProject}
        onClose={() => setProjectAction(null)}
      />,
      document.body,
    )}
    {projectAction?.kind === 'delete' && createPortal(
      <DeleteProjectModal
        project={projectAction.project}
        isCurrent={projectAction.project.id === currentProjectId}
        onDelete={onDeleteProject}
        onClose={() => setProjectAction(null)}
      />,
      document.body,
    )}
    {feedbackOpen && createPortal(
      <FeedbackModal onClose={() => setFeedbackOpen(false)} />,
      document.body,
    )}
    </>
  );
}

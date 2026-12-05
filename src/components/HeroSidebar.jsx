import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  FolderOpen, PanelLeftClose, PanelLeftOpen, Settings,
  CircleHelp, MessageSquare, MessageSquareOff, MessageSquarePlus, Plug, Menu, X, Github, ShieldCheck, ScrollText,
  History, Compass, Sun, Moon, DoorOpen, Power, ChevronDown,
  Sparkles, FolderUp, Store, Megaphone, BookOpen, ArrowDownUp, Download, FolderDown, Mail,
} from 'lucide-react';
import { DOCS_URL, GITHUB_URL, DISCORD_URL } from '../lib/constants';
import { PRIVACY_URL, TERMS_URL } from '../lib/legal';
import { SHORTCUT_HINTS } from '../lib/shortcuts';
import { isDesktop, desktopBridge } from '../lib/desktop';
import { safeStorage } from '../lib/config';
import { displayBuildPrompt } from '../lib/buildMessages';
import DiscordIcon from './DiscordIcon';
import FeedbackModal from './FeedbackModal';
import ProjectRowMenu from './ProjectRowMenu';
import RailMenu, { railMenuItemClass } from './RailMenu';
import { RenameProjectModal, DeleteProjectModal } from './ProjectActionModals';

// Saved projects shown in the rail (and the mobile menu); View All opens the
// Saved projects window with the rest.
const MAX_RECENTS = 5;

// Starting a new project returns to the smart studio picker ('auto'), which
// automatically selects App, Website, or Game from the user's prompt.
// legacy AppBlips id: kept so rail preferences survive the AI Code Zero rename.
const SAVED_OPEN_KEY = 'appblips-rail-saved-open';
const HISTORY_OPEN_KEY = 'appblips-rail-history-open';
const TRANSFER_OPEN_KEY = 'appblips-rail-transfer-open';

// Whether one of the desktop rail's fold-out lists (Saved projects, History,
// Import & Export) is shown. Open unless the user has folded it away, or,
// with `fallback` false, shut until the user opens it.
const loadFoldOpen = (key, fallback = true) => {
  try {
    const stored = safeStorage('local')?.getItem(key);
    return stored == null ? fallback : stored !== 'false';
  } catch {
    return fallback;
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
// through the whole build. Expanded (icon + label) or collapsed to an
// icon-only strip; below `lg` it folds into a compact top bar with a
// slide-out menu. Top to bottom it groups:
//   Create      New project, Import & Export (a fold-out list: Import a
//               site, Export project), App Store
//   Library     Saved projects and, once a build exists (`workspaceActive`),
//               History (the project's versions; click one to restore it),
//               both fold-out lists
//   Settings    Extensions, Settings, the theme switch
//   Help        one key with a menu: docs, tour, What's New, feedback
//   Leave       Exit and (desktop) Quit, with a build open
// The mobile top bar also carries the Chat/Preview switch and Build/Ask.
function RailItem({ ref, icon: Icon, label, tip = label, collapsed, onClick, onMouseEnter, onMouseLeave, href, badge = null, primary = false, active = false, tour, tipKey, ariaPressed, ariaExpanded, ariaControls, ariaCurrent, ariaHaspopup }) {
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
    <button ref={ref} type="button" onClick={onClick} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} className={className} aria-label={label} aria-haspopup={ariaHaspopup} aria-pressed={ariaPressed} aria-expanded={ariaExpanded} aria-controls={ariaControls} aria-current={ariaCurrent} {...tipProps}>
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
  onExport = null,
  onExportReactProject = null,
  onOpenStore,
  whatsNewOpen = false,
  onToggleWhatsNew,
  contactOpen = false,
  onToggleContact,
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
  buildPaneCollapsed = false,
  onToggleBuildPane = null,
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

  // The rail shows only whole rows, never a scroll bar: as many of the
  // first MAX_RECENTS projects as fit, fewer in a short window. Re-measured
  // whenever the nav, the list or the free space in the nav's spacer changes
  // size; View All has the rest.
  const navRef = useRef(null);
  const spacerRef = useRef(null);
  const savedRef = useRef(null);
  const savedListRef = useRef(null);
  const [savedFit, setSavedFit] = useState(MAX_RECENTS);
  const savedFitRef = useRef(MAX_RECENTS);
  const hasSaved = recents.length > 0;
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || !hasSaved || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const row = savedListRef.current?.firstElementChild;
      // Folded away (or the rail is icons only): nothing to fit.
      if (!row?.offsetHeight || savedRef.current?.classList.contains('is-collapsed')) return;
      const step = row.offsetHeight + 2;
      const overflow = nav.scrollHeight - nav.clientHeight;
      const next = overflow > 0
        ? Math.max(1, savedFitRef.current - Math.ceil(overflow / step))
        : Math.min(MAX_RECENTS, savedFitRef.current + Math.floor((spacerRef.current?.offsetHeight ?? 0) / step));
      if (next !== savedFitRef.current) {
        savedFitRef.current = next;
        setSavedFit(next);
      }
    };
    const observer = new ResizeObserver(measure);
    [nav, savedRef.current, spacerRef.current].forEach((el) => el && observer.observe(el));
    return () => observer.disconnect();
  }, [hasSaved]);

  // History: the project's versions fold out under its key. Folded to icons
  // the list can't show, so a click there opens it for when the rail opens.
  const [historyOpen, setHistoryOpen] = useState(() => loadFoldOpen(HISTORY_OPEN_KEY));
  const historyShown = workspaceActive && !collapsed && historyOpen && versions.length > 0;
  // While the fold animates, its list is squeezed to the growing height and
  // would flash a scroll bar; `data-folding` turns scrolling off until the
  // height transition ends. Set on the node, outside React's attributes.
  const historyRef = useRef(null);
  const hasHistory = workspaceActive && versions.length > 0;
  useEffect(() => {
    const el = historyRef.current;
    if (!el) return undefined;
    const isFold = (event) => event.target === el && event.propertyName === 'height';
    const onRun = (event) => { if (isFold(event)) el.dataset.folding = ''; };
    const onEnd = (event) => { if (isFold(event)) delete el.dataset.folding; };
    el.addEventListener('transitionrun', onRun);
    el.addEventListener('transitionend', onEnd);
    el.addEventListener('transitioncancel', onEnd);
    return () => {
      el.removeEventListener('transitionrun', onRun);
      el.removeEventListener('transitionend', onEnd);
      el.removeEventListener('transitioncancel', onEnd);
    };
  }, [hasHistory]);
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
  const currentStudio = workspaceActive || whatsNewOpen || contactOpen ? null : studioMode;

  // Help: the docs, the tour, What's New, Contact and Feedback share one key and menu.
  // Hovering Help opens the menu automatically; a short close delay lets the pointer
  // cross the gap from the rail button into the portaled RailMenu.
  const helpRef = useRef(null);
  const helpCloseTimerRef = useRef(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpHoverOpen, setHelpHoverOpen] = useState(false);
  const clearHelpCloseTimer = () => {
    if (helpCloseTimerRef.current) {
      clearTimeout(helpCloseTimerRef.current);
      helpCloseTimerRef.current = null;
    }
  };
  useEffect(() => () => clearHelpCloseTimer(), []);
  const openHelpByHover = () => {
    clearHelpCloseTimer();
    setHelpHoverOpen(true);
    setHelpOpen(true);
  };
  const scheduleCloseHelp = () => {
    clearHelpCloseTimer();
    helpCloseTimerRef.current = setTimeout(() => {
      helpCloseTimerRef.current = null;
      setHelpOpen(false);
    }, 140);
  };
  const closeHelp = (refocus = true) => {
    clearHelpCloseTimer();
    setHelpOpen(false);
    if (refocus) helpRef.current?.focus({ preventScroll: true });
  };
  // Hide the menu whenever the rail collapses.
  useEffect(() => {
    if (collapsed) closeHelp(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapsed]);
  const fromHelp = (fn) => () => { closeHelp(false); fn?.(); };

  // Import & Export: bringing a site in and taking the open project out fold
  // out under one key, like History (shut until first opened). Folded to
  // icons the list can't show, so a click there opens it for when the rail
  // opens. Export waits for a build to be open.
  const [transferOpen, setTransferOpen] = useState(() => loadFoldOpen(TRANSFER_OPEN_KEY, false));
  const transferShown = !collapsed && transferOpen;
  const handleTransferClick = () => {
    const next = collapsed ? true : !transferOpen;
    saveFoldOpen(TRANSFER_OPEN_KEY, next);
    setTransferOpen(next);
  };
  const hasTransfer = Boolean(onImportSite || onExport || workspaceActive);
  const exportHint = 'Open a project to export it';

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
        {/* The brand logo pairs the favicon wave mark with the "Code Zero"
            wordmark: the wave mark stays anchored when the desktop rail collapses
            to icons, while the wordmark fades out. */}
        {(() => {
          const brandContent = (
            <>
              <span className="hero-rail-brand-badge" aria-hidden="true">
                <img src="/favicon.svg" alt="" width={512} height={512} className="hero-rail-logo-mark" draggable={false} />
              </span>
              <span className="hero-rail-wordmark" aria-hidden="true">
                <img src="/aicodezero-logo-text-dark.svg" alt="" width={1466} height={271} className="hero-rail-logo-img studio-logo-dark" draggable={false} />
                <img src="/aicodezero-logo-text-light.svg" alt="" width={1466} height={271} className="hero-rail-logo-img studio-logo-light" draggable={false} />
              </span>
            </>
          );
          return onNewProject ? (
            <button
              type="button"
              onClick={() => onNewProject('auto')}
              className="hero-rail-brand-mark flex items-center min-w-0"
              aria-label="AI Code Zero — New project"
            >
              {brandContent}
            </button>
          ) : (
            <span className="hero-rail-brand-mark flex items-center min-w-0" role="img" aria-label="AI Code Zero">
              {brandContent}
            </span>
          );
        })()}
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

      <nav ref={navRef} className="hidden lg:flex flex-col items-stretch gap-1 lg:flex-1 min-h-0" aria-label="Studio actions">
        {/* Create: the ways to begin, one block so the home tour can point
            at it, then the App Store to find something to start from. */}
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
        {hasTransfer && (
          <>
            <RailItem
              icon={ArrowDownUp}
              label="Import & Export"
              tip="Import a site or export this project"
              collapsed={collapsed}
              onClick={handleTransferClick}
              ariaExpanded={collapsed ? undefined : transferOpen}
              ariaControls={collapsed ? undefined : 'hero-rail-transfer'}
              badge={<ChevronDown size={14} aria-hidden="true" className={`hero-rail-chevron${transferOpen ? ' is-open' : ''}`} />}
            />
            <div
              id="hero-rail-transfer"
              className={`hero-rail-saved hero-rail-saved-fit${transferShown ? '' : ' is-collapsed'}`}
              inert={!transferShown}
              aria-hidden={!transferShown}
            >
              <div className="hero-rail-saved-body">
                <ul className="flex flex-col gap-0.5" aria-label="Import & Export">
                  {onImportSite && (
                    <li className="hero-rail-recent-row" style={{ '--row': 0 }}>
                      <button type="button" onClick={onImportSite} className="hero-rail-recent" title="Import an HTML page, a website .zip or a React + Vite project">
                        <span className="truncate">Import a site</span>
                      </button>
                    </li>
                  )}
                  <li className="hero-rail-recent-row" style={{ '--row': 1 }}>
                    <button
                      type="button"
                      onClick={onExport ?? undefined}
                      disabled={!onExport}
                      className="hero-rail-recent"
                      title={onExport ? 'Download this project' : exportHint}
                    >
                      <span className="truncate">Export project</span>
                    </button>
                  </li>
                  {onExportReactProject && (
                    <li className="hero-rail-recent-row" style={{ '--row': 2 }}>
                      <button type="button" onClick={onExportReactProject} className="hero-rail-recent" title="A Vite project for developers. Needs Node.js and npm install to run.">
                        <span className="truncate">Export as React project</span>
                      </button>
                    </li>
                  )}
                </ul>
              </div>
            </div>
          </>
        )}
        </div>
        {onOpenStore && (
          <RailItem icon={Store} label="App Store" tip="Find and install apps built with AI Code Zero" tour="explore" collapsed={collapsed} onClick={onOpenStore} />
        )}
        {/* Library: saved projects, and this project's versions. */}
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
            ref={savedRef}
            className={`hero-rail-saved hero-rail-saved-fit${savedListShown ? '' : ' is-collapsed'}`}
            inert={!savedListShown}
            aria-hidden={!savedListShown}
          >
            {/* One grid row that folds 0fr ↔ 1fr, so the reveal animates in
                every browser; the rows then fade in one after another. */}
            <div className="hero-rail-saved-body">
            <ul ref={savedListRef} className="hero-rail-saved-list flex flex-col gap-0.5" aria-label="Saved projects">
              {recents.slice(0, savedFit).map((project, i) => {
                const current = project.id === currentProjectId;
                return (
                  <li key={project.id} className={`hero-rail-recent-row${rowMenuId === project.id ? ' is-menu-open' : ''}`} style={{ '--row': i }}>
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
            </ul>
            <button type="button" onClick={onOpenApps} className="hero-rail-recent hero-rail-manage shrink-0" style={{ '--row': Math.min(savedFit, recents.length) }}>
              <span className="truncate">View All</span>
            </button>
            </div>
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
                ref={historyRef}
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
        <span ref={spacerRef} className="hidden lg:block lg:flex-1" aria-hidden="true" />

        {/* Settings */}
        <RailItem icon={Plug} label="Extensions" tour="extensions" collapsed={collapsed} onClick={onOpenExtensions} />
        <RailItem icon={Settings} label="Settings" tour="settings" collapsed={collapsed} onClick={onOpenSettings} />
        <RailItem icon={ThemeIcon} label={resolvedTheme === 'dark' ? 'Light theme' : 'Dark theme'} tip={themeTip} collapsed={collapsed} onClick={onToggleTheme} />

        {/* Help: one key, one menu. Lit while What's New is open, since
            that panel is opened from here. */}
        <RailItem
          ref={helpRef}
          icon={CircleHelp}
          label="Help"
          tip={helpOpen ? undefined : 'Docs, tour, updates and feedback'}
          tour="help"
          collapsed={collapsed}
          onClick={() => {
            clearHelpCloseTimer();
            // Clicking Help only ever opens the menu; it never closes it. It still
            // closes when the pointer leaves, on Escape, outside click, or item pick.
            setHelpHoverOpen(false);
            setHelpOpen(true);
          }}
          onMouseEnter={openHelpByHover}
          onMouseLeave={scheduleCloseHelp}
          active={whatsNewOpen || contactOpen}
          ariaHaspopup="menu"
          ariaExpanded={helpOpen}
        />
        <RailMenu
          open={helpOpen}
          onClose={closeHelp}
          anchorRef={helpRef}
          label="Help"
          focusOnOpen={!helpHoverOpen}
          onMouseEnter={clearHelpCloseTimer}
          onMouseLeave={scheduleCloseHelp}
        >
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" role="menuitem" className={railMenuItemClass} onClick={() => closeHelp(false)}>
            <BookOpen size={15} aria-hidden="true" />
            Documentation
          </a>
          {onStartTour && (
            <button type="button" role="menuitem" className={railMenuItemClass} onClick={fromHelp(onStartTour)}>
              <Compass size={15} aria-hidden="true" />
              Take the tour
            </button>
          )}
          {onToggleWhatsNew && (
            <button type="button" role="menuitemcheckbox" aria-checked={whatsNewOpen} className={railMenuItemClass} onClick={fromHelp(onToggleWhatsNew)}>
              <Megaphone size={15} aria-hidden="true" />
              What’s New
            </button>
          )}
          {onToggleContact && (
            <button type="button" role="menuitemcheckbox" aria-checked={contactOpen} className={railMenuItemClass} onClick={fromHelp(onToggleContact)}>
              <Mail size={15} aria-hidden="true" />
              Contact
            </button>
          )}
          <button type="button" role="menuitem" className={railMenuItemClass} onClick={fromHelp(() => setFeedbackOpen(true))}>
            <MessageSquare size={15} aria-hidden="true" />
            Send feedback
          </button>
        </RailMenu>
        {workspaceActive && onToggleBuildPane && (
          <RailItem
            icon={buildPaneCollapsed ? MessageSquare : MessageSquareOff}
            label={buildPaneCollapsed ? 'Show chat' : 'Hide chat'}
            tip={buildPaneCollapsed ? 'Extend build/chat pane' : 'Collapse build/chat pane'}
            collapsed={collapsed}
            onClick={onToggleBuildPane}
            ariaPressed={buildPaneCollapsed}
            active={buildPaneCollapsed}
          />
        )}
        {workspaceActive && (
          <>
            <span className="hero-rail-sep" role="separator" />
            <RailItem icon={DoorOpen} label="Exit" tip="Close this project and go to the home page" collapsed={collapsed} onClick={onExit} />
            {isDesktop && (
              <RailItem icon={Power} label="Quit" tip="Quit AI Code Zero" collapsed={collapsed} onClick={() => desktopBridge.app.quit()} />
            )}
          </>
        )}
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
          <p className="studio-menu-heading">Create</p>
          <button
            type="button"
            className="studio-menu-item"
            aria-current={currentStudio === 'auto' ? 'page' : undefined}
            onClick={fromMenu(() => onNewProject?.('auto'))}
          >
            <Sparkles size={18} aria-hidden="true" /> New project
          </button>
          {onOpenStore && (
            <button type="button" className="studio-menu-item" onClick={fromMenu(onOpenStore)}>
              <Store size={18} aria-hidden="true" /> App Store
            </button>
          )}
          {hasTransfer && (
            <>
              <div className="studio-menu-sep" role="separator" />
              <p className="studio-menu-heading">Import &amp; Export</p>
              {onImportSite && (
                <button type="button" className="studio-menu-item" onClick={fromMenu(onImportSite)}>
                  <FolderUp size={18} aria-hidden="true" /> Import a site
                </button>
              )}
              <button type="button" className="studio-menu-item" disabled={!onExport} title={onExport ? undefined : exportHint} onClick={fromMenu(onExport)}>
                <Download size={18} aria-hidden="true" /> Export project
              </button>
              {onExportReactProject && (
                <button type="button" className="studio-menu-item" onClick={fromMenu(onExportReactProject)}>
                  <FolderDown size={18} aria-hidden="true" /> Export as React project
                </button>
              )}
            </>
          )}
          {workspaceActive && ((canNewChat && onNewChat) || versions.length > 0) && (
            <>
              <div className="studio-menu-sep" role="separator" />
              <p className="studio-menu-heading">This project</p>
              {canNewChat && onNewChat && (
                <button type="button" className="studio-menu-item" onClick={fromMenu(onNewChat)}>
                  <MessageSquarePlus size={18} aria-hidden="true" /> New chat
                </button>
              )}
              {versions.length > 0 && (
                <>
                  <span className="studio-menu-subheading" id="hero-menu-history">History</span>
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
            </>
          )}
          <div className="studio-menu-sep" role="separator" />
          <p className="studio-menu-heading">Projects</p>
          {recentProjects.map((project) => (
            <button
              key={project.id}
              type="button"
              className="studio-menu-item"
              aria-current={project.id === currentProjectId ? 'true' : undefined}
              onClick={fromMenu(() => onLoadProject?.(project))}
            >
              <span className="truncate">{project.name}</span>
            </button>
          ))}
          <button type="button" className="studio-menu-item" onClick={fromMenu(onOpenApps)}>
            <FolderOpen size={18} aria-hidden="true" /> All projects{savedAppsCount > 0 ? ` (${savedAppsCount})` : ''}
          </button>
          <div className="studio-menu-sep" role="separator" />
          <p className="studio-menu-heading">Settings</p>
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
          <p className="studio-menu-heading">Help</p>
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="studio-menu-item" onClick={fromMenu()}>
            <BookOpen size={18} aria-hidden="true" /> Documentation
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
          {onToggleContact && (
            <button type="button" className="studio-menu-item" onClick={fromMenu(onToggleContact)}>
              <Mail size={18} aria-hidden="true" /> Contact
            </button>
          )}
          <button type="button" className="studio-menu-item" onClick={fromMenu(() => setFeedbackOpen(true))}>
            <MessageSquare size={18} aria-hidden="true" /> Send feedback
          </button>
          <div className="studio-menu-sep" role="separator" />
          <p className="studio-menu-heading">Community &amp; legal</p>
          <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="studio-menu-item" onClick={fromMenu()}>
            <Github size={18} aria-hidden="true" /> GitHub
          </a>
          <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="studio-menu-item" onClick={fromMenu()}>
            <DiscordIcon size={18} /> Discord
          </a>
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

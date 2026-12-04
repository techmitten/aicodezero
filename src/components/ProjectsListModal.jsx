import { useEffect, useRef, useState } from 'react';
import {
  FolderOpen, Search, X, Check, Pencil, Trash2, Smartphone, AppWindow, ChevronRight, Layers, Gamepad2, FileCode2, Bot, MessageSquare,
} from 'lucide-react';
import Modal from './Modal';
import ConfirmModal from './ConfirmModal';
import { formatModifiedTime, formatRelativeTime } from '../lib/helpers';
import { isProjectNameTaken, projectVersionCount } from '../lib/projectsStorage';
import { normalizeStudioMode } from '../lib/constants';

// One identifying icon per studio. Tints come from the indigo/sky ramps, which
// the dark theme remaps (dark fill, light glyph), so both themes stay legible.
const STUDIO_ICONS = {
  app: { Icon: Smartphone, label: 'App', tile: 'bg-indigo-100 text-indigo-700 ring-indigo-200/80 dark:ring-indigo-400/25' },
  website: { Icon: AppWindow, label: 'Website', tile: 'bg-sky-100 text-sky-700 ring-sky-200/80 dark:ring-sky-400/25' },
  game: { Icon: Gamepad2, label: 'Game', tile: 'bg-violet-100 text-violet-700 ring-violet-200/80 dark:ring-violet-400/25' },
  codebase: { Icon: FileCode2, label: 'Imported site', tile: 'bg-emerald-100 text-emerald-700 ring-emerald-200/80 dark:ring-emerald-400/25' },
  agent: { Icon: Bot, label: 'Agent chat', tile: 'bg-teal-100 text-teal-700 ring-teal-200/80 dark:ring-teal-400/25' },
};

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'app', label: 'Apps' },
  { key: 'website', label: 'Websites' },
  { key: 'game', label: 'Games' },
  { key: 'codebase', label: 'Imported' },
  { key: 'agent', label: 'Agent' },
];

// Filters for studios that only some people use appear once there is one.
const OPTIONAL_FILTERS = new Set(['codebase', 'agent']);

const studioOf = (project) => normalizeStudioMode(project.studioMode);

// Touch screens: focusing the search on open would throw up the on-screen
// keyboard over the list the person came to see.
const coarsePointer = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const ICON_BTN = 'inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 dark:text-slate-500';

// Saved-projects browser: search, studio filter, open, in-place rename,
// delete-with-confirm. Owns its editing/search/confirmation UI state; the
// actual persistence goes through onRenameProject / onDeleteProject (both
// resolve to a success bool).
export default function ProjectsListModal({
  projects,
  currentProjectId,
  onClose,
  onLoadProject,
  onRenameProject,
  onDeleteProject,
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [editingProjectId, setEditingProjectId] = useState(null);
  const [editingProjectName, setEditingProjectName] = useState('');
  const [renamingProjectId, setRenamingProjectId] = useState(null);
  const [projectToDelete, setProjectToDelete] = useState(null);
  const [deletingProjectId, setDeletingProjectId] = useState(null);
  const searchRef = useRef(null);

  const counts = {
    all: projects.length,
    app: projects.filter((p) => studioOf(p) === 'app').length,
    website: projects.filter((p) => studioOf(p) === 'website').length,
    game: projects.filter((p) => studioOf(p) === 'game').length,
    codebase: projects.filter((p) => studioOf(p) === 'codebase').length,
    agent: projects.filter((p) => studioOf(p) === 'agent').length,
  };
  const trimmedQuery = query.trim().toLowerCase();
  const visibleProjects = projects.filter((p) =>
    (filter === 'all' || studioOf(p) === filter)
    && (!trimmedQuery || (p.name || '').toLowerCase().includes(trimmedQuery))
  );
  const isFiltered = Boolean(trimmedQuery) || filter !== 'all';
  const renameNameTaken = Boolean(editingProjectId) && isProjectNameTaken(projects, editingProjectName, editingProjectId);

  const cancelProjectRename = () => {
    setEditingProjectId(null);
    setEditingProjectName('');
    setRenamingProjectId(null);
  };

  // Escape backs out one layer at a time: rename, then the modal. The delete
  // confirmation handles its own keys while open.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || projectToDelete) return;
      if (editingProjectId) cancelProjectRename();
      else onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [editingProjectId, projectToDelete, onClose]);

  const startProjectRename = (project) => {
    setEditingProjectId(project.id);
    setEditingProjectName(project.name || 'Untitled App');
    setProjectToDelete(null);
  };

  const submitProjectRename = async (project) => {
    const trimmedName = editingProjectName.trim();
    if (!trimmedName || renameNameTaken) return;

    if (trimmedName === (project.name || 'Untitled App')) {
      cancelProjectRename();
      return;
    }

    setRenamingProjectId(project.id);
    const ok = await onRenameProject(project, trimmedName);
    if (ok) cancelProjectRename();
    else setRenamingProjectId(null);
  };

  const confirmDeleteProject = async () => {
    if (!projectToDelete) return;

    setDeletingProjectId(projectToDelete.id);
    const ok = await onDeleteProject(projectToDelete);
    setDeletingProjectId(null);
    if (ok) {
      if (editingProjectId === projectToDelete.id) {
        cancelProjectRename();
      }
      setProjectToDelete(null);
    }
  };

  const clearFilters = () => {
    setQuery('');
    setFilter('all');
    searchRef.current?.focus();
  };

  return (
    <>
      <Modal
        zIndex={60}
        scrimClass="fixed inset-0 bg-scrim backdrop-blur-sm flex items-center justify-center p-0 sm:p-6 animate-fade-in"
        cardClass="w-full max-w-2xl bg-surface rounded-none border-0 sm:rounded-2xl sm:border border-slate-200 shadow-2xl dark:bg-[#17171c] dark:border-white/12 dark:shadow-[0_24px_64px_-16px_rgb(0_0_0/0.9)] overflow-hidden flex flex-col h-[100dvh] sm:h-[min(640px,85vh)] animate-scale-in"
        cardProps={{
          onClick: (e) => e.stopPropagation(),
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'projects-modal-title',
        }}
      >
        {/* Header: title + count, close */}
        <div className="flex items-start justify-between gap-4 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-3 sm:px-6 sm:pt-6 sm:pb-4">
          <div className="min-w-0">
            <h2 id="projects-modal-title" className="text-lg font-semibold tracking-tight text-slate-900">
              Your projects
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              {projects.length === 0
                ? 'Nothing saved yet'
                : <>{projects.length} saved<span className="max-sm:hidden"> · pick up where you left off</span></>}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={`${ICON_BTN} -mr-1.5 -mt-1 max-sm:h-11 max-sm:w-11 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.08] dark:hover:text-white`}
          >
            <X size={18} />
          </button>
        </div>

        {/* Toolbar: search + studio filter */}
        {projects.length > 0 && (
          <div className="relative z-10 flex flex-col gap-2.5 border-b border-slate-200 px-4 pb-3 max-sm:shadow-[0_6px_12px_-8px_rgb(15_23_42/0.18)] dark:max-sm:shadow-[0_6px_14px_-8px_rgb(0_0_0/0.8)] sm:flex-row sm:items-center sm:gap-3 sm:px-6 sm:pb-4 dark:border-white/10">
            <div className="relative flex-1">
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                ref={searchRef}
                autoFocus={!coarsePointer()}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search projects"
                aria-label="Search projects"
                className="h-10 sm:h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-8 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 transition-colors hover:border-slate-300 focus:border-indigo-500 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-white/15 dark:bg-black/30 dark:placeholder:text-slate-500 dark:hover:border-white/25 dark:focus:bg-black/40 [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => { setQuery(''); searchRef.current?.focus(); }}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <div role="tablist" aria-label="Filter by studio" className="flex shrink-0 overflow-x-auto rounded-lg bg-slate-100 p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:inline-flex dark:bg-black/30 dark:ring-1 dark:ring-white/10">
              {FILTERS.filter(({ key }) => !OPTIONAL_FILTERS.has(key) || counts[key] > 0).map(({ key, label }) => {
                const active = filter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(key)}
                    className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-[13px] max-sm:flex-1 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${
                      active
                        ? 'bg-surface text-slate-900 shadow-sm dark:bg-white/[0.12] dark:text-white dark:shadow-none'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                    }`}
                  >
                    {label}
                    <span className={`text-[11px] tabular-nums ${active ? 'text-slate-500 dark:text-white/60' : 'text-slate-400 dark:text-slate-500'}`}>
                      {counts[key]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto custom-scrollbar max-sm:bg-slate-50 dark:max-sm:bg-black/25">
          {projects.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 py-16 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700 ring-1 ring-indigo-200/80 dark:ring-indigo-400/25">
                <FolderOpen size={22} aria-hidden="true" />
              </div>
              <h3 className="text-base font-semibold text-slate-900">No projects yet</h3>
              <p className="mt-1 max-w-xs text-sm leading-relaxed text-slate-500">
                Anything you build is saved here automatically, so you can come back to it any time.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="brand-fill-text mt-5 inline-flex h-9 items-center rounded-lg bg-brand px-4 text-sm font-semibold text-white transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60"
              >
                Start building
              </button>
            </div>
          ) : visibleProjects.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 py-16 text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-400 dark:bg-white/[0.06]">
                <Search size={20} aria-hidden="true" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">No matching projects</h3>
              <p className="mt-1 text-sm text-slate-500">
                {trimmedQuery
                  ? <>Nothing matches &ldquo;{query.trim()}&rdquo;{filter !== 'all' && ` in ${FILTERS.find((f) => f.key === filter).label}`}.</>
                  : `No ${FILTERS.find((f) => f.key === filter).label.toLowerCase()} saved yet.`}
              </p>
              {isFiltered && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="mt-4 text-sm font-semibold text-indigo-600 hover:underline underline-offset-2"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <ul className="flex flex-col gap-2 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:gap-1" aria-label="Saved projects">
              {visibleProjects.map((project) => {
                const isCurrent = currentProjectId === project.id;
                const studio = STUDIO_ICONS[studioOf(project)];
                const versionCount = projectVersionCount(project) || 1;
                const isEditing = editingProjectId === project.id;
                const isRenaming = renamingProjectId === project.id;
                const name = project.name || 'Untitled App';

                return (
                  <li
                    key={project.id}
                    className={`group relative flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors max-sm:border max-sm:border-slate-200 max-sm:bg-surface max-sm:py-3 max-sm:shadow-[0_1px_2px_rgb(15_23_42/0.06),0_2px_8px_-2px_rgb(15_23_42/0.08)] max-sm:active:bg-slate-100 dark:max-sm:border-white/10 dark:max-sm:bg-white/[0.05] dark:max-sm:shadow-[0_2px_8px_-2px_rgb(0_0_0/0.6)] ${isCurrent && !isEditing ? 'max-sm:border-emerald-300 dark:max-sm:border-emerald-400/40' : ''} ${
                      isEditing
                        ? 'bg-slate-100 ring-1 ring-slate-200 dark:bg-white/[0.06] dark:ring-white/12'
                        : 'hover:bg-slate-100 focus-within:bg-slate-100 dark:hover:bg-white/[0.06] dark:focus-within:bg-white/[0.06]'
                    }`}
                  >
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ring-1 ${studio.tile}`}
                      title={`${studio.label} project`}
                    >
                      <studio.Icon size={18} aria-hidden="true" />
                    </div>

                    {isEditing ? (
                      /* In-place rename */
                      <form
                        className="flex min-w-0 flex-1 items-start gap-2"
                        onSubmit={(e) => { e.preventDefault(); submitProjectRename(project); }}
                      >
                        <div className="min-w-0 flex-1">
                          <input
                            autoFocus
                            type="text"
                            value={editingProjectName}
                            onChange={(e) => setEditingProjectName(e.target.value)}
                            onFocus={(e) => e.target.select()}
                            aria-label="Project name"
                            aria-invalid={renameNameTaken}
                            disabled={isRenaming}
                            className={`h-9 w-full rounded-lg border bg-surface px-3 text-sm font-medium text-slate-900 outline-none ring-2 dark:bg-black/40 ${renameNameTaken ? 'border-red-500 ring-red-500/20' : 'border-indigo-500 ring-indigo-500/20'}`}
                          />
                          {renameNameTaken && (
                            <p className="mt-1 text-xs text-red-600" role="alert">Another project already has this name.</p>
                          )}
                        </div>
                        <button
                          type="submit"
                          disabled={!editingProjectName.trim() || renameNameTaken || isRenaming}
                          aria-label="Save name"
                          title="Save (Enter)"
                          className="brand-fill-text inline-flex h-9 w-9 items-center justify-center rounded-lg bg-brand text-white transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Check size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={cancelProjectRename}
                          aria-label="Cancel rename"
                          title="Cancel (Esc)"
                          className={`${ICON_BTN} h-9 w-9 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white`}
                        >
                          <X size={16} />
                        </button>
                      </form>
                    ) : (
                      <>
                        {/* The whole row opens the project; the stretched
                            ::after makes the row the hit target while the
                            action buttons sit above it. */}
                        <button
                          type="button"
                          onClick={() => onLoadProject(project)}
                          className="min-w-0 flex-1 text-left after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-indigo-400/60"
                        >
                          <span className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold text-slate-900" title={name}>
                              {name}
                            </span>
                            {isCurrent && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-emerald-700">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                                Open
                              </span>
                            )}
                          </span>
                          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-slate-500">
                            <span>{studio.label}</span>
                            <span aria-hidden="true" className="text-slate-300 max-sm:hidden">·</span>
                            {studioOf(project) === 'agent' ? (() => {
                              const messages = (project.agent?.items || []).filter((item) => item.kind === 'user').length;
                              return (
                                <span className="inline-flex items-center gap-1 max-sm:hidden">
                                  <MessageSquare size={11} aria-hidden="true" />
                                  {messages} message{messages !== 1 ? 's' : ''}
                                </span>
                              );
                            })() : (
                              <span className="inline-flex items-center gap-1 max-sm:hidden">
                                <Layers size={11} aria-hidden="true" />
                                {versionCount} version{versionCount !== 1 ? 's' : ''}
                              </span>
                            )}
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="truncate" title={formatModifiedTime(project.lastModified)}>
                              Edited {formatRelativeTime(project.lastModified)}
                            </span>
                          </span>
                        </button>

                        <div className="relative z-10 flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                          <button
                            type="button"
                            onClick={() => startProjectRename(project)}
                            aria-label={`Rename ${name}`}
                            title="Rename"
                            className={`${ICON_BTN} max-sm:h-11 max-sm:w-11 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white`}
                          >
                            <Pencil size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setProjectToDelete(project)}
                            aria-label={`Delete ${name}`}
                            title="Delete"
                            className={`${ICON_BTN} max-sm:h-11 max-sm:w-11 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/15 dark:hover:text-red-400`}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                        <ChevronRight size={16} className="shrink-0 max-sm:hidden text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-slate-500" aria-hidden="true" />
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer: result count + keyboard hint */}
        {projects.length > 0 && (
          <div className="hidden sm:flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3 text-xs text-slate-500 dark:border-white/10 dark:bg-black/20">
            <span>
              {isFiltered
                ? <>Showing <span className="font-semibold text-slate-700">{visibleProjects.length}</span> of {projects.length}</>
                : <><span className="font-semibold text-slate-700">{projects.length}</span> project{projects.length !== 1 ? 's' : ''}</>}
            </span>
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              <kbd className="rounded border border-slate-200 bg-surface px-1.5 py-px font-mono text-[10px] text-slate-500 dark:border-white/15 dark:bg-white/[0.06]">Esc</kbd>
              to close
            </span>
          </div>
        )}
      </Modal>

      {projectToDelete && (
        <ConfirmModal
          title="Delete project"
          subtitle="This cannot be undone."
          onClose={() => setProjectToDelete(null)}
          onConfirm={confirmDeleteProject}
          confirmLabel="Delete"
          busyLabel="Deleting..."
          busy={deletingProjectId === projectToDelete.id}
          icon={Trash2}
          confirmClass={`inline-flex items-center gap-1.5 rounded-lg px-5 py-2 font-semibold transition-all ${
            deletingProjectId === projectToDelete.id
              ? 'bg-red-200 text-white cursor-not-allowed'
              : 'bg-danger text-white hover:bg-danger-hover'
          }`}
        >
          <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-slate-600 leading-relaxed">
            Delete <span className="font-bold text-slate-900">{projectToDelete.name || 'Untitled App'}</span> and all of its versions?
          </div>
          {currentProjectId === projectToDelete.id && (
            <p className="text-xs font-medium text-slate-500">
              This project is currently open. Deleting it will clear the current workspace.
            </p>
          )}
        </ConfirmModal>
      )}
    </>
  );
}

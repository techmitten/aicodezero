import { useCallback, useEffect, useRef, useState } from 'react';
import { BRIDGE_CHANNEL, BRIDGE_PROTOCOL_VERSION, externalLinkUrl, youTubeWatchUrl } from '../previewBridge/protocol';
import { PREVIEW_MODES } from '../lib/constants';
import { rasterizeDomSnapshot } from '../lib/attachments';
import { logWarn } from '../lib/errorLog';
import { confirmExternal } from '../lib/externalLinks';
import { findFontByStack } from '../lib/fonts';
import { previewReportRequest, requestAiImageReport } from '../lib/aiImageReport';

// --- Preview bridge ---
// The preview iframe is origin-isolated (no `allow-same-origin`), so the parent
// can no longer touch its document. The mobile touch-scroll simulation now runs
// inside the frame (src/previewBridge.js); this effect just drives it.

// Messages that change the project or open its editing UI (see onMessage).
const EDITING_MESSAGES = new Set([
  'element-selected', 'elements-selected', 'element-deselected', 'element-text-committed',
  'element-resized', 'inline-edit-started', 'inline-typography', 'inline-history',
  'inline-edit-ended', 'element-shortcut', 'element-drop', 'insert-menu', 'insert-menu-dismissed',
  'multi-select-changed',
]);
const ELEMENT_SHORTCUT_ACTIONS = new Set(['delete', 'duplicate', 'move-up', 'move-down', 'undo', 'redo']);

export default function usePreviewBridge({
  iframeRef,
  previewSrcDoc,
  previewToken,
  previewMode,
  // The live iframe element (null while none is mounted), kept in state by
  // the parent's callback ref. The handshake effect bails while there is no
  // frame and must re-run whenever a NEW element appears to bind its
  // listeners to that element's contentWindow: the Code tab remounts it, and
  // after a reload the frame mounts a commit or more after the preview
  // document exists. Keying on a boolean like "preview tab open" missed that
  // second case and left click-to-edit unattached until a Code/Preview toggle.
  frameElement = null,
  onRuntimeError,
  onReady,
  onStorageChange,
  editingEnabled = false,
  // Drag mode: a sub-mode of editing in which dragging moves elements and a
  // click selects without starting in-place text editing.
  dragEnabled = false,
  // Container lock: when enabled, resizing an image smaller than its container
  // shrinks the container to lock to the image.
  containerLock = false,
  imageContextMenu = false,
  // A build is running: the frame silences its sound (set-muted).
  muted = false,
  onElementSelected,
  onElementDeselected,
  onElementTextCommitted,
  onElementResized,
  onInlineEditStarted,
  onInlineTypography,
  onInlineEditEnded,
  onInlineHistory,
  onElementShortcut,
  onElementDrop,
  onInsertMenu,
  onNavigatePage,
  onRouteChange,
  // Puter calls from the page's stand-in `puter` (lib/puterHelper.js):
  // ({ method, args, onChunk }) => Promise of the result (lib/puterHost.js).
  onPuterCall,
}) {
  const onRuntimeErrorRef = useRef(onRuntimeError);
  const onReadyRef = useRef(onReady);
  const onStorageChangeRef = useRef(onStorageChange);
  const onElementSelectedRef = useRef(onElementSelected);
  const onElementDeselectedRef = useRef(onElementDeselected);
  const onElementTextCommittedRef = useRef(onElementTextCommitted);
  const onElementResizedRef = useRef(onElementResized);
  const onInlineEditStartedRef = useRef(onInlineEditStarted);
  const onInlineTypographyRef = useRef(onInlineTypography);
  const onInlineEditEndedRef = useRef(onInlineEditEnded);
  const onInlineHistoryRef = useRef(onInlineHistory);
  const onElementShortcutRef = useRef(onElementShortcut);
  const onElementDropRef = useRef(onElementDrop);
  const onInsertMenuRef = useRef(onInsertMenu);
  const onNavigatePageRef = useRef(onNavigatePage);
  const onRouteChangeRef = useRef(onRouteChange);
  const onPuterCallRef = useRef(onPuterCall);
  const recentTokensRef = useRef(new Set(previewToken ? [previewToken] : []));
  // The token of the document the iframe is navigating TO. `send` reads this
  // ref instead of closing over the prop so a `load` handler attached by a
  // PREVIOUS effect run still addresses the frame with the live token: a
  // srcdoc document can finish loading before passive effects re-attach (the
  // heavy commit when a generation completes is exactly that race), and a
  // configure pushed with a stale token is silently rejected by the new
  // document. The frame no longer NEEDS that push to boot configured (the
  // touch state is baked in at injection time -- see injectPreviewBridge),
  // but every push that does go out should be deliverable.
  const currentTokenRef = useRef(previewToken);
  // Set inside the effect below on every run, so requestScreenshot (called
  // imperatively, outside that effect) always addresses the live frame.
  const sendRef = useRef(() => {});
  const [navState, setNavState] = useState({ canGoBack: false, canGoForward: false });
  // Click-to-edit's select mode (touchscreens: every tap adds or removes an
  // element, as Shift+click does). The frame owns it and reports changes; a
  // new document starts with it off.
  const [multiSelect, setMultiSelectState] = useState(false);
  // Editing state is read via ref (not closure) inside push/teardown so the
  // main effect below does not need editingEnabled as a dependency -- a
  // toggle must not re-run the whole handshake effect.
  const editingEnabledRef = useRef(editingEnabled);
  const dragEnabledRef = useRef(dragEnabled);
  const containerLockRef = useRef(containerLock);
  const imageContextMenuRef = useRef(imageContextMenu);
  const mutedRef = useRef(muted);
  // requestId -> { resolve, reject, timeoutId }, for correlating the one
  // request/response pair in this otherwise push-only protocol.
  const pendingCapturesRef = useRef(new Map());

  useEffect(() => {
    onRuntimeErrorRef.current = onRuntimeError;
    onReadyRef.current = onReady;
    onStorageChangeRef.current = onStorageChange;
    onElementSelectedRef.current = onElementSelected;
    onElementDeselectedRef.current = onElementDeselected;
    onElementTextCommittedRef.current = onElementTextCommitted;
    onElementResizedRef.current = onElementResized;
    onInlineEditStartedRef.current = onInlineEditStarted;
    onInlineTypographyRef.current = onInlineTypography;
    onInlineEditEndedRef.current = onInlineEditEnded;
    onInlineHistoryRef.current = onInlineHistory;
    onElementShortcutRef.current = onElementShortcut;
    onElementDropRef.current = onElementDrop;
    onInsertMenuRef.current = onInsertMenu;
    onNavigatePageRef.current = onNavigatePage;
    onRouteChangeRef.current = onRouteChange;
    onPuterCallRef.current = onPuterCall;
    currentTokenRef.current = previewToken;
    editingEnabledRef.current = editingEnabled;
    dragEnabledRef.current = dragEnabled;
    containerLockRef.current = containerLock;
    imageContextMenuRef.current = imageContextMenu;
    mutedRef.current = muted;
  });

  // Reject any still-pending screenshot request on unmount so its promise
  // doesn't hang forever.
  useEffect(() => () => {
    pendingCapturesRef.current.forEach(({ reject, timeoutId }) => {
      clearTimeout(timeoutId);
      reject(new Error('Preview unmounted before the screenshot was captured.'));
    });
    pendingCapturesRef.current.clear();
  }, []);

  // Ensure the live token is registered synchronously to prevent race conditions
  // where the sandboxed frame loads and messages before effects commit.
  if (previewToken && !recentTokensRef.current.has(previewToken)) {
    recentTokensRef.current.add(previewToken);
    if (recentTokensRef.current.size > 10) {
      const oldestToken = recentTokensRef.current.values().next().value;
      recentTokensRef.current.delete(oldestToken);
    }
  }

  useEffect(() => {
    if (previewToken) {
      recentTokensRef.current.add(previewToken);
      if (recentTokensRef.current.size > 10) {
        const oldestToken = recentTokensRef.current.values().next().value;
        recentTokensRef.current.delete(oldestToken);
      }
    }
  }, [previewToken]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!frameElement || !iframe || !previewSrcDoc) return;

    const send = (type, payload, token = currentTokenRef.current) => {
      try {
        // targetOrigin '*' is required -- the frame's origin is opaque, so it
        // cannot know ours and we cannot address it by origin. Acceptable only
        // because no message in this protocol carries a secret. Do not add one.
        // token: see the currentTokenRef comment above -- a stale `load`
        // handler must address the frame with the CURRENT token or the
        // freshly-navigated document silently rejects the configure.
        iframe.contentWindow?.postMessage(
          { __orion: BRIDGE_CHANNEL, v: BRIDGE_PROTOCOL_VERSION, token, type, payload },
          '*'
        );
      } catch { /* frame torn down mid-send */ }
    };
    sendRef.current = send;

    // Everything the parent wants a freshly-navigated frame to know, in one
    // push: the device-mode configure AND the current editing state (a
    // srcdoc navigation wipes the frame, so after a version switch the new
    // document must be told the picker is still on).
    const push = () => {
      send('configure', { enabled: PREVIEW_MODES[previewMode].isTouchChrome });
      send('set-editing', {
        enabled: editingEnabledRef.current,
        drag: editingEnabledRef.current && dragEnabledRef.current,
        containerLock: editingEnabledRef.current && containerLockRef.current,
        imageContextMenu: imageContextMenuRef.current,
      });
      send('set-muted', { muted: mutedRef.current });
    };

    // Belt-and-braces against the same compositor staleness that DeviceMockup's
    // "never display: none" comment describes: after a srcDoc navigation
    // Chromium can leave the frame's embedded surface stale (blank) even though
    // the new document rendered. Promoting the iframe to its own compositor
    // layer and dropping it again forces a re-rasterize. translateZ(0) is an
    // identity transform -- it does not scale -- so unlike `transform: scale()`
    // on the zoomed `.device-*` ancestor (see App.css) it cannot reintroduce
    // GPU-stretch blur.
    //
    // The revert is deliberately TWO frames out. A revert inside a single
    // requestAnimationFrame runs before that frame is painted, so the browser
    // coalesces the set and the unset and may never composite the promoted
    // layer at all -- i.e. the nudge silently does nothing. Waiting one painted
    // frame guarantees the promotion actually happens.
    const forceRepaint = () => {
      const el = iframeRef.current;
      if (!el) return;
      el.style.transform = 'translateZ(0)';
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (iframeRef.current === el) el.style.transform = '';
        });
      });
    };

    const onMessage = (event) => {
      // The frame's opaque origin makes event.origin the string "null", which is
      // worthless for authorization -- any sandboxed frame produces it.
      // WindowProxy identity is the actual boundary.
      if (event.source !== iframe.contentWindow) return;
      const data = event.data;
      // The token only disambiguates a stale document from the current one. It is
      // NOT a secret: the generated app can read it out of its own DOM.
      if (!data || data.__orion !== BRIDGE_CHANNEL) return;
      if (!recentTokensRef.current.has(data.token)) return;
      // Old documents can leave queued messages behind during navigation.
      // Only their ready handshake is useful; mutations belong to the live
      // document.
      if (data.token !== currentTokenRef.current && data.type !== 'ready') return;

      if (data.type === 'ready') {
        if (data.token === currentTokenRef.current) setMultiSelectState(false);
        push();
        forceRepaint();
        if (onReadyRef.current) onReadyRef.current({ token: data.token });
      }
      else if (data.type === 'navigate-page') {
        // Untrusted href from the frame: the handler only acts on it if it
        // resolves to one of the project's own pages.
        const href = data.payload?.href;
        if (typeof href === 'string' && href.length < 500 && onNavigatePageRef.current) onNavigatePageRef.current(href);
      }
      else if (data.type === 'route-changed') {
        // Imported codebases: the router shim reports each client-side route.
        // Untrusted, so only a plain path of sane length is passed on.
        const path = data.payload?.path;
        if (typeof path === 'string' && path.length < 2000 && path.startsWith('/') && onRouteChangeRef.current) onRouteChangeRef.current(path);
      }
      else if (data.type === 'nav-state') {
        setNavState({ canGoBack: !!data.payload?.canGoBack, canGoForward: !!data.payload?.canGoForward });
      }
      else if (data.type === 'report-ai-image') {
        // Right-click or long press on an AI image in the preview. Untrusted:
        // only our own 512×512 JPEG and a Pollinations URL get through.
        const request = previewReportRequest(data.payload);
        if (request) requestAiImageReport(request);
      }
      else if (data.type === 'open-youtube') {
        // The preview's YouTube poster was clicked (the player itself can't
        // run in the sandbox). Opened from here, not from the frame: a popup
        // opened by the frame would inherit its sandbox and break YouTube too.
        // Untrusted payload, so only a validated id goes into a fixed URL.
        const url = youTubeWatchUrl(data.payload);
        if (url) confirmExternal({ url });
      }
      else if (data.type === 'open-link') {
        // An outside link clicked in the preview, opened from here for the
        // same reason: a tab opened by the sandboxed frame is sandboxed too,
        // and Google Maps and the like refuse to load in it.
        const url = externalLinkUrl(data.payload);
        if (url) confirmExternal({ url });
      }
      else if (data.type === 'puter-call') {
        // A Puter call from the page. Untrusted: the host only runs its own
        // allow-listed methods, inside this project's data (puterHost.js).
        // The answer goes to the document that asked, by its token; it holds
        // only what the page asked for, never Puter's session.
        const id = data.payload?.id;
        if (!onPuterCallRef.current || !Number.isSafeInteger(id)) return;
        const token = data.token;
        const reply = (type, payload) => send(type, { id, ...payload }, token);
        Promise.resolve()
          .then(() => onPuterCallRef.current({
            method: String(data.payload.method || ''),
            args: data.payload.args,
            onChunk: (chunk) => reply('puter-chunk', { chunk }),
          }))
          .then(
            (value) => reply('puter-result', { value, signedIn: true }),
            (err) => reply('puter-result', { error: { code: String(err?.code || 'failed'), message: String(err?.message || 'Puter couldn’t do that. Try again.') } }),
          );
      }
      else if (data.type === "error") logWarn('Preview bridge reported an error', data.payload?.message);
      else if (data.type === 'runtime_error' && onRuntimeErrorRef.current) onRuntimeErrorRef.current(data.payload);
      // Everything below edits the project or opens its editing UI. The
      // bridge only sends these while editing is on, but the token isn't a
      // secret (see above), so the generated page could send them itself:
      // outside editing they are dropped here, before any handler.
      else if (
        !editingEnabledRef.current
        && EDITING_MESSAGES.has(data.type)
        && !(imageContextMenuRef.current && ((data.type === 'insert-menu' && data.payload?.element?.role === 'image') || data.type === 'insert-menu-dismissed'))
      ) return;
      else if (data.type === 'element-selected' && onElementSelectedRef.current) onElementSelectedRef.current(data.payload);
      // Box select / Shift+click: several snapshots at once, handed on as one
      // group selection (see `selectedElement` in App.jsx).
      else if (data.type === 'elements-selected' && onElementSelectedRef.current) {
        const elements = Array.isArray(data.payload?.elements)
          ? data.payload.elements.filter((el) => el && typeof el === 'object').slice(0, 40)
          : [];
        if (elements.length > 1) onElementSelectedRef.current({ group: true, elements, truncated: !!data.payload.truncated });
        else if (elements.length === 1) onElementSelectedRef.current(elements[0]);
      }
      else if (data.type === 'element-deselected' && onElementDeselectedRef.current) onElementDeselectedRef.current();
      else if (data.type === 'multi-select-changed') setMultiSelectState(data.payload?.on === true);
      // Committed in-place text edit: payload is the element snapshot taken
      // BEFORE the typing (the match anchor) plus newText/editId/scroll.
      else if (data.type === 'element-text-committed' && onElementTextCommittedRef.current) onElementTextCommittedRef.current(data.payload);
      else if (data.type === 'element-resized' && onElementResizedRef.current) onElementResizedRef.current(data.payload);
      // In-place text session lifecycle, for the parent's text toolbar.
      else if (data.type === 'inline-edit-started' && onInlineEditStartedRef.current) onInlineEditStartedRef.current(data.payload);
      else if (data.type === 'inline-typography' && onInlineTypographyRef.current) onInlineTypographyRef.current(data.payload);
      else if (data.type === 'inline-history' && onInlineHistoryRef.current) onInlineHistoryRef.current(data.payload);
      else if (data.type === 'inline-edit-ended' && onInlineEditEndedRef.current) onInlineEditEndedRef.current();
      // Keyboard shortcut pressed inside the frame (structure edits on the
      // selection, undo/redo). Untrusted: only known actions pass.
      else if (data.type === 'element-shortcut' && onElementShortcutRef.current) {
        const action = data.payload?.action;
        if (ELEMENT_SHORTCUT_ACTIONS.has(action)) onElementShortcutRef.current(action);
      }
      // Drag-to-move: the dragged element's snapshot, a lite snapshot of the
      // element it was dropped against, and which side (or 'inside', for an
      // image dropped into an empty box). Untrusted shapes are
      // dropped here; the direct-edit engine re-validates the rest.
      else if (data.type === 'element-drop' && onElementDropRef.current) {
        const { element, target, position, preserveSize, cleanupWrapper } = data.payload || {};
        if (element && typeof element === 'object' && target && typeof target === 'object'
          && (position === 'before' || position === 'after' || position === 'inside')) {
          onElementDropRef.current({
            element,
            target,
            position,
            ...(preserveSize && typeof preserveSize === 'object' ? { preserveSize } : {}),
            ...(cleanupWrapper === true ? { cleanupWrapper: true } : {}),
          });
        }
      }
      // Right-click while editing: where to open the insert menu, the spot
      // (a lite snapshot + side) a new element goes beside, or null when
      // nothing there can take one, and the text or image under the pointer
      // (a full snapshot, or null) for cut / copy / duplicate / delete, and
      // off those, the block right-clicked (a lite snapshot) for Ask AI. The frame reports its own viewport
      // pixels; the device zoom scales them, so they are mapped onto the
      // iframe's on-screen box here.
      else if (data.type === 'insert-menu' && onInsertMenuRef.current) {
        const { x, y, viewportWidth, spot, element, container, scroll, link, textSelection, video, touch } = data.payload || {};
        if (![x, y, viewportWidth].every(Number.isFinite) || viewportWidth <= 0) return;
        const validSpot = spot && typeof spot === 'object' && spot.target && typeof spot.target === 'object'
          && (spot.position === 'before' || spot.position === 'after');
        const box = iframe.getBoundingClientRect();
        const scale = box.width / viewportWidth;
        onInsertMenuRef.current({
          x: box.left + x * scale,
          y: box.top + y * scale,
          spot: validSpot ? { target: spot.target, position: spot.position } : null,
          element: element && typeof element === 'object' && typeof element.tag === 'string' ? element : null,
          // Opened by a long press: the menu offers Select (select mode).
          touch: touch === true,
          // An AI image right-clicked, for Report image.
          aiImage: previewReportRequest(data.payload?.aiImage),
          // A YouTube embed (or its box) right-clicked, for Size: its inline
          // width, and whether the box uses the padding trick.
          video: video && typeof video === 'object'
            ? {
              width: typeof video.width === 'string' ? video.width.slice(0, 40) : '',
              paddingTrick: video.paddingTrick === true,
              // For Change video: the embed's address, and its <iframe> when
              // the box is the menu's subject.
              src: typeof video.src === 'string' ? video.src.slice(0, 1000) : '',
              frame: video.frame && typeof video.frame === 'object' && video.frame.tag === 'iframe' ? video.frame : null,
            }
            : null,
          container: container && typeof container === 'object' && typeof container.tag === 'string' ? container : null,
          scroll: scroll && Number.isFinite(scroll.x) && Number.isFinite(scroll.y) ? { x: scroll.x, y: scroll.y } : null,
          // Highlighted words under the pointer, for Add link.
          textSelection: textSelection && typeof textSelection === 'object'
            ? (textSelection.unsupported === true
              ? { unsupported: true }
              : (typeof textSelection.text === 'string' && textSelection.text.trim() && Number.isInteger(textSelection.occurrence)
                && textSelection.element && typeof textSelection.element === 'object' && typeof textSelection.element.tag === 'string'
                ? { text: textSelection.text.slice(0, 500), occurrence: textSelection.occurrence, element: textSelection.element }
                : null))
            : null,
          // The link under the pointer, for Navigate.
          link: link && typeof link.href === 'string' && link.href.trim()
            ? {
              href: link.href.slice(0, 500),
              text: typeof link.text === 'string' ? link.text.slice(0, 80) : '',
              newTab: link.target === '_blank',
              element: link.element && typeof link.element === 'object' && typeof link.element.tag === 'string' ? link.element : null,
            }
            : null,
        });
      }
      else if (data.type === 'insert-menu-dismissed' && onInsertMenuRef.current) onInsertMenuRef.current(null, { reason: data.payload?.reason });
      else if (
        (data.type === 'storage_set' || data.type === 'storage_remove' || data.type === 'storage_clear') &&
        onStorageChangeRef.current
      ) {
        onStorageChangeRef.current(data.type, data.payload);
      }
      else if (data.type === 'dom-snapshot' || data.type === 'screenshot-error') {
        const requestId = data.payload?.requestId;
        const pending = pendingCapturesRef.current.get(requestId);
        if (!pending) return;
        pendingCapturesRef.current.delete(requestId);
        clearTimeout(pending.timeoutId);
        if (data.type === 'screenshot-error') {
          pending.reject(new Error(data.payload?.message || 'Screenshot capture failed.'));
          return;
        }
        // The frame only clones markup + collects CSS text (see
        // previewBridge.js's module header for why); rasterizing that into a
        // canvas happens here, in this unsandboxed parent window.
        rasterizeDomSnapshot(data.payload)
          .then((dataUrl) => pending.resolve({ dataUrl }))
          .catch(pending.reject);
      }
    };

    const handleLoad = () => {
      push();
      forceRepaint();
      if (onReadyRef.current) onReadyRef.current({ token: previewToken });
    };

    window.addEventListener('message', onMessage);
    // Three-way handshake: answer `ready`, re-push on load, and push once eagerly
    // for an already-loaded frame. Any one is sufficient; together they close the
    // race from both directions. `ready` and `load` each also nudge a repaint --
    // see forceRepaint above -- since a device-mode switch is otherwise the only
    // thing in the app that happens to force one.
    iframe.addEventListener('load', handleLoad);
    push();

    return () => {
      window.removeEventListener('message', onMessage);
      iframe.removeEventListener('load', handleLoad);
      // A new document went to the other frame (DeviceMockup's double
      // buffer). This one stays on screen as-is until the swap and is then
      // unloaded, so tearing its setup down would only make it visibly
      // change (scrollbars, outlines) while it covers. Reading the ref's
      // value at cleanup time is the point: it is the frame now live.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      if (iframeRef.current && iframeRef.current !== iframe) return;
      // Toggling previewMode does NOT reload the frame -- React reconciles the
      // iframe in place -- so this message is what actually tears down the
      // listeners, injected styles and cursor inside it.
      send('configure', { enabled: false });
      send('set-editing', { enabled: false });
    };
  }, [previewSrcDoc, previewToken, previewMode, frameElement, iframeRef]);

  // Editing toggles are delivered as their own push so flipping the picker on
  // or off does not re-run (and thus does not disturb) the main handshake
  // effect above. A disabled picker also clears any live selection.
  useEffect(() => {
    sendRef.current('set-editing', {
      enabled: editingEnabled,
      drag: editingEnabled && dragEnabled,
      containerLock: editingEnabled && containerLock,
      imageContextMenu,
    });
  }, [editingEnabled, dragEnabled, containerLock, imageContextMenu]);

  // Builds start and end without reloading the frame, so the mute is its own
  // push too. A build that brings new code loads a fresh document, which
  // gets the current value in its handshake.
  useEffect(() => {
    sendRef.current('set-muted', { muted });
  }, [muted]);

  // Imperative request/response wrapper on top of the otherwise push-only
  // protocol -- see the pendingCapturesRef/onMessage handling above for the
  // response half.
  const requestScreenshot = useCallback((timeoutMs = 15000) => {
    return new Promise((resolve, reject) => {
      const iframe = iframeRef.current;
      if (!iframe || !iframe.contentWindow) {
        reject(new Error('Preview is not ready.'));
        return;
      }
      const requestId = 'cap-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const timeoutId = setTimeout(() => {
        pendingCapturesRef.current.delete(requestId);
        reject(new Error('Screenshot capture timed out.'));
      }, timeoutMs);
      pendingCapturesRef.current.set(requestId, { resolve, reject, timeoutId });
      sendRef.current('capture-screenshot', { requestId });
    });
  }, [iframeRef]);

  // Website-studio picker controls: walk the current selection up or down
  // ancestors (to reach containers/backgrounds from their children and return
  // to the child) or clear it. Both are fire-and-forget; the frame answers
  // with a fresh element-selected / element-deselected.
  const selectParentElement = useCallback((steps = 1) => {
    const count = typeof steps === 'number' && Number.isFinite(steps) && steps > 1 ? Math.floor(steps) : 1;
    sendRef.current('select-parent', { steps: count });
  }, []);

  const selectChildElement = useCallback((steps = 1) => {
    const count = typeof steps === 'number' && Number.isFinite(steps) && steps > 1 ? Math.floor(steps) : 1;
    sendRef.current('select-child', { steps: count });
  }, []);

  const startSelectedInlineEdit = useCallback(() => {
    sendRef.current('start-inline-edit', {});
  }, []);

  const deselectElement = useCallback(() => {
    sendRef.current('deselect', {});
  }, []);

  // Select mode on or off (the editor bar's Select more), and the edit
  // menu's Select: select mode, starting with what was pressed.
  const setMultiSelect = useCallback((on) => {
    sendRef.current('set-multi-select', { on: !!on });
  }, []);
  const selectFromMenu = useCallback(() => {
    sendRef.current('insert-select', {});
  }, []);

  // The insert menu closed: take its insertion line out of the page.
  const clearInsertSpot = useCallback(() => {
    sendRef.current('insert-clear', {});
  }, []);

  // The menu's Navigate: the frame follows the link it was opened on.
  const followMenuLink = useCallback(() => {
    sendRef.current('insert-navigate', {});
  }, []);

  // Verdict on a committed in-place text edit (editId echoes the committed
  // payload so the frame restores exactly the right element when several
  // edits are in flight). ok=false (or a bridge-side timeout) reverts the
  // typing in the frame; ok=true keeps the live edit in place (syncing the
  // frame's source positions when provided) without reloading the frame.
  const replyInlineEditResult = useCallback((ok, editId, sourceSync = null) => {
    sendRef.current('inline-edit-result', {
      ok: !!ok,
      editId: editId == null ? null : editId,
      ...(sourceSync ? { sourceSync } : {}),
    });
  }, []);

  const replyImageResizeResult = useCallback((ok, editId, sourceSync = null) => {
    sendRef.current('image-resize-result', {
      ok: !!ok,
      editId: editId == null ? null : editId,
      ...(sourceSync ? { sourceSync } : {}),
    });
  }, []);

  const applyImageSizeInFrame = useCallback((size) => {
    sendRef.current('apply-image-size', { size });
  }, []);

  const autoSizeContainerInFrame = useCallback((srcId) => {
    sendRef.current('auto-size-container', { srcId });
  }, []);

  const applyImageEditInFrame = useCallback((edit) => {
    sendRef.current('apply-image-edit', edit);
  }, []);

  // Text toolbar -> live editing session. `format` previews styles on the
  // element being typed in (and reports them with the commit); `hold` keeps
  // the session open while focus is on the toolbar; `finish` is the Done /
  // Cancel keys.
  const formatInlineText = useCallback((styles) => {
    const font = styles?.fontFamily ? findFontByStack(styles.fontFamily) : null;
    sendRef.current('inline-format', {
      styles,
      ...(font?.google ? { fontGoogle: font.google } : {}),
    });
  }, []);
  const holdInlineText = useCallback((hold) => {
    sendRef.current('inline-hold', { hold: !!hold });
  }, []);
  const undoInlineText = useCallback(() => sendRef.current('inline-undo', {}), []);
  const redoInlineText = useCallback(() => sendRef.current('inline-redo', {}), []);
  const finishInlineText = useCallback((commit) => {
    sendRef.current('inline-finish', { commit: !!commit });
  }, []);

  // Put a reloaded frame back where the user was (used after direct edits
  // that reload the document from the edited source).
  const restoreScroll = useCallback((x, y) => {
    sendRef.current('restore-scroll', { x: x || 0, y: y || 0 });
  }, []);

  const scrollToHash = useCallback((hash) => sendRef.current('scroll-to-hash', { hash }), []);
  const goBack = useCallback(() => sendRef.current('nav-back', {}), []);
  const goForward = useCallback(() => sendRef.current('nav-forward', {}), []);

  return {
    requestScreenshot, selectParentElement, selectChildElement, startSelectedInlineEdit, deselectElement, clearInsertSpot, followMenuLink,
    multiSelect: editingEnabled && multiSelect, setMultiSelect, selectFromMenu,
    replyInlineEditResult, replyImageResizeResult, applyImageSizeInFrame, applyImageEditInFrame, autoSizeContainerInFrame, restoreScroll,
    formatInlineText, holdInlineText, finishInlineText, undoInlineText, redoInlineText,
    navState, goBack, goForward, scrollToHash,
  };
}

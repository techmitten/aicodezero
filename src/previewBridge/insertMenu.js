// Preview bridge source, part 9 of 18. The right-click insert menu.
//
// Plain text, not a module of its own: ./index.js joins every part in order
// into one IIFE that runs inside the preview frame, so all parts share one
// closure scope (a var or function here is visible in the others). Same rules
// as the rest of the bridge: ES5-ish, no backtick, no "</", and no "${" except
// the protocol constants in the prelude.
export default `  // ------------------------------------------------------------------
  // Insert menu: a right-click while editing asks the parent for its menu
  // (add a text container, image or video, paste, and on text, an image or
  // a YouTube embed: cut, copy, duplicate, delete, and for the embed, Size) instead of the browser's own. The spot is
  // resolved like a drop (resolveDrop with a stand-in paragraph that is
  // never in the page) and marked with the drag's insertion line while the
  // menu is open; the text or image under the pointer is outlined and
  // reported with it. This side only reports; the parent writes the change
  // into the source and the page reloads from it.
  // ------------------------------------------------------------------
  var insertLine = null;
  var insertSubject = null;
  // What the open menu is about (for its Select), outlined or not.
  var insertMenuSubjectEl = null;
  var insertMenuOpen = false;
  // The link (or link button) right-clicked, which the menu's Navigate
  // follows. followingLink lets that one click past click-to-edit's own
  // click handling (editOnClick, onLinkClick) so it behaves like a click
  // with editing off: another page, a #section, or a new tab.
  var menuLinkEl = null;
  var followingLink = false;

  function menuLinkAt(target) {
    var a = null;
    try { a = target && target.closest ? target.closest('a[href], area[href], button[href], [role="button"][href]') : null; } catch (linkErr) { a = null; }
    if (!a || isBridgeNode(a)) return null;
    var raw = (a.getAttribute('href') || '').trim();
    if (!raw || /^javascript:/i.test(raw)) return null;
    return a;
  }

  // Highlighted plain text right-clicked, for Add link: the words, which
  // occurrence of them they are in their block (counted text node by text
  // node, as directEdits.js counts the source's text runs) and the block.
  // { unsupported: true } when the highlight crosses other markup or sits
  // in a link already; null when there is no highlight under the pointer.
  function textSelectionAt(x, y) {
    var sel = null;
    try { sel = window.getSelection(); } catch (selErr) { return null; }
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    var range = sel.getRangeAt(0);
    var under = false;
    try {
      var rects = range.getClientRects();
      for (var r = 0; r < rects.length && !under; r++) {
        under = x >= rects[r].left - 2 && x <= rects[r].right + 2 && y >= rects[r].top - 2 && y <= rects[r].bottom + 2;
      }
    } catch (rectErr) { under = false; }
    if (!under || !String(range.toString()).trim()) return null;
    // The one text node the highlight covers. A drag to the end of a line,
    // or up to a link, often ends the range on the parent element instead
    // of the text, so the covered text nodes are counted rather than the
    // range's two containers compared; whitespace-only ones at the edges
    // don't count.
    var root = range.commonAncestorContainer;
    if (root.nodeType === 3) root = root.parentNode;
    var node = null;
    var start = 0;
    var end = 0;
    var tw = document.createTreeWalker(root, 4, null);
    for (var tn = tw.nextNode(); tn; tn = tw.nextNode()) {
      if (!range.intersectsNode(tn)) continue;
      var s0 = tn === range.startContainer ? range.startOffset : 0;
      var e0 = tn === range.endContainer ? range.endOffset : tn.data.length;
      if (!tn.data.slice(s0, e0).trim()) continue;
      if (node) return { unsupported: true };
      node = tn;
      start = s0;
      end = e0;
    }
    if (!node || !node.parentElement) return { unsupported: true };
    var parent = node.parentElement;
    if (isBridgeNode(parent) || (parent.closest && parent.closest('a[href]'))) return { unsupported: true };
    var block = promoteToBlock(parent);
    if (!isMovable(block) || !INSERT_SUBJECT_ROLES[detectRole(block)] || detectRole(block) === 'image') return { unsupported: true };
    var data = node.data;
    while (start < end && /\\s/.test(data.charAt(start))) start++;
    while (end > start && /\\s/.test(data.charAt(end - 1))) end--;
    var words = data.slice(start, end);
    if (!words) return null;
    var count = 0;
    var walker = document.createTreeWalker(block, 4, null);
    for (var t = walker.nextNode(); t; t = walker.nextNode()) {
      if (t.parentElement && isBridgeNode(t.parentElement)) continue;
      var at = t.data.indexOf(words);
      while (at !== -1 && (t !== node || at < start)) {
        count++;
        at = t.data.indexOf(words, at + words.length);
      }
      if (t === node) break;
    }
    return { block: block, text: words, occurrence: count };
  }

  function followMenuLink() {
    var a = menuLinkEl;
    menuLinkEl = null;
    if (!a || !document.body || !document.body.contains(a)) return;
    followingLink = true;
    try { a.click(); } catch (clickErr) { /* the page's handler threw */ }
    followingLink = false;
  }
  // What the menu's Cut / Copy / Duplicate / Delete act on: text and images,
  // not the containers around them.
  var INSERT_SUBJECT_ROLES = { text: 1, heading: 1, image: 1 };

  function clearInsertSpot() {
    insertMenuOpen = false;
    if (insertLine && insertLine.parentNode) insertLine.parentNode.removeChild(insertLine);
    insertLine = null;
    if (insertSubject && !isPicked(insertSubject)) restoreOutline(insertSubject);
    insertSubject = null;
    insertMenuSubjectEl = null;
    syncMoveHandle();
  }

  function containerAt(x, y) {
    var hit = null;
    try { hit = document.elementFromPoint(x, y); } catch (hitErr) { hit = null; }
    if (!hit || isBridgeNode(hit)) return null;
    var el = promoteToBlock(hit);
    return isMovable(el) ? el : null;
  }

  function insertSubjectAt(x, y) {
    var hit = null;
    try { hit = document.elementFromPoint(x, y); } catch (hitErr) { hit = null; }
    if (!hit || isBridgeNode(hit)) return null;
    var el = promoteToBlock(hit);
    return isMovable(el) && INSERT_SUBJECT_ROLES[detectRole(el)] ? el : null;
  }

  // The menu sits over the page; using the page again closes it. A scroll
  // says so (reason), so the parent can keep a panel the user is working in.
  function dismissInsertMenu(reason) {
    if (!insertMenuOpen) return;
    clearInsertSpot();
    post('insert-menu-dismissed', { reason: reason || 'pointer' });
  }

  function editOnContextMenu(e) {
    if (drag || marquee || pendingCommits.length) return;
    var picked = editingActive ? textSelectionAt(e.clientX, e.clientY) : null;
    // Text being typed keeps the browser's own menu (spelling, paste),
    // unless words are highlighted in a session with nothing typed yet:
    // that session ends so the menu opens, with Add link (or, for a
    // highlight it can't link, the reason why).
    if (inlineEdit && inlineEdit.el.contains(e.target)) {
      if (!picked || !inlineEditUntouched(inlineEdit)) return;
      abortInlineEdit();
    }
    var subject = insertSubjectAt(e.clientX, e.clientY);
    menuLinkEl = menuLinkAt(e.target);
    if (!editingActive && !(imageContextMenuActive && subject && detectRole(subject) === 'image')) return;
    e.preventDefault();
    e.stopPropagation();
    showInsertMenu(e.clientX, e.clientY, subject, picked);
  }

  // A YouTube embed is shown as a poster in a nested frame (youtube.js), so
  // a right-click on it lands in that frame's document, which reports it
  // here. The embed's box (or the bare embed) is the menu's subject, so
  // Cut / Delete take the box with it, offered with its sizes.
  function openVideoMenu(frame, x, y) {
    if (!editingActive || drag || marquee || pendingCommits.length) return;
    if (!isMovable(frame)) return;
    var subject = videoBoxFor(frame);
    menuLinkEl = null;
    showInsertMenu(x, y, subject, null, {
      width: String(subject.style.width || ''),
      // The old padding trick (height 0, padding-bottom 56.25%) makes a
      // box's height from its column's width, so resizing it clears that.
      paddingTrick: subject !== frame && usesPaddingTrick(subject),
      // For Change video: the embed's address, and the <iframe> itself when
      // the box is the subject (its src is what gets rewritten).
      src: String(frame.getAttribute('src') || '').slice(0, 1000),
      frame: subject !== frame ? buildElementDescription(frame) : null
    });
  }

  function usesPaddingTrick(box) {
    try {
      var cs = window.getComputedStyle(box);
      var padded = parseFloat(cs.paddingBottom) > 0 || parseFloat(cs.paddingTop) > 0;
      return padded && parseFloat(cs.height) === 0;
    } catch (csErr) { return false; }
  }

  // The box an embed sits alone in (Add Video's 16:9 box, or the aspect
  // wrapper most generated embeds use): that is what gets sized, with the
  // player filling it. A frame with anything beside it is sized itself.
  var VIDEO_BOX_TAGS = { DIV: 1, FIGURE: 1, SPAN: 1 };
  function videoBoxFor(frame) {
    var box = frame.parentElement;
    if (!box || !VIDEO_BOX_TAGS[upperTag(box)] || !isMovable(box)) return frame;
    var kids = 0;
    for (var c = box.firstElementChild; c; c = c.nextElementSibling) {
      if (!isBridgeNode(c)) kids++;
    }
    if (kids !== 1) return frame;
    if (String(box.textContent || '').trim()) return frame;
    return box;
  }

  function showInsertMenu(x, y, subject, picked, video) {
    clearInsertSpot();
    clearHover();
    var spot = null;
    try { spot = resolveDrop(x, y, document.createElement('p')); } catch (spotErr) { spot = null; }
    if (spot) {
      var lr = lineRect(spot);
      insertLine = dragChrome('z-index:2147483647;background:rgb(57,135,208);border-radius:2px;box-shadow:0 0 0 2px rgba(255,255,255,0.9);', 'line');
      placeBox(insertLine, lr.left, lr.top, lr.width, lr.height);
    }
    var area = subject ? null : containerAt(x, y);
    var subjectReport = subject ? buildElementDescription(subject) : null;
    // Outlined while the menu is open, so it's clear what Cut or Delete hits.
    if (subject && !isPicked(subject)) {
      paintHover(subject);
      insertSubject = subject;
    }
    insertMenuOpen = true;
    insertMenuSubjectEl = subject || null;
    post('insert-menu', {
      // Opened by a finger: the menu offers Select (see select mode).
      touch: !!lastPointerTouch,
      x: x,
      y: y,
      viewportWidth: window.innerWidth || document.documentElement.clientWidth,
      spot: spot ? { target: describeLite(spot.el), position: spot.position } : null,
      element: subjectReport,
      // An AI-made image right-clicked: what Report image sends.
      aiImage: subject && detectRole(subject) === 'image' ? aiImageReportFor(subject, true) : null,
      // A YouTube embed right-clicked: offered with its sizes.
      video: video || null,
      // Off text and images: the block right-clicked (a card, a section),
      // so Ask AI can name the area by its source.
      container: area ? describeLite(area) : null,
      // A link or link button under the pointer, for Navigate and Edit
      // link (which rewrites it in the source, so it is fully described).
      textSelection: picked ? (picked.unsupported ? { unsupported: true } : {
        element: buildElementDescription(picked.block),
        text: picked.text.slice(0, 500),
        occurrence: picked.occurrence
      }) : null,
      link: menuLinkEl ? {
        element: buildElementDescription(menuLinkEl),
        target: String(menuLinkEl.getAttribute('target') || ''),
        href: String(menuLinkEl.getAttribute('href') || '').trim().slice(0, 500),
        text: String(menuLinkEl.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
      } : null,
      scroll: { x: window.pageXOffset || 0, y: window.pageYOffset || 0 }
    });
  }

  function insertOnPointerDown(e) {
    if (e.button === 2) return;
    dismissInsertMenu();
  }

  // --- Long press (touchscreens) -------------------------------------------
  // A touchscreen has no right-click. Chrome on Android turns a long press
  // into a contextmenu event, but Safari on iPhone and iPad never does, so
  // the bridge times the press itself and, once the finger has been still
  // long enough, sends the page a contextmenu at that point. Every menu
  // listener (the edit menu above, AI image reports, YouTube posters) then
  // works the same for a finger as for a right-click. Whichever comes first
  // wins: a native long-press contextmenu cancels the timer, and the native
  // one that may follow ours is swallowed. The tap that a long press can
  // still end in is swallowed too, so it doesn't select what is under it.
  // Inside a live text session the browser keeps its own long press
  // (caret, word selection, paste).
  var LONG_PRESS_MS = 500;
  var LONG_PRESS_SLOP = 10;
  var longPress = null;
  var longPressFired = 0;
  var longPressSwallowClick = false;
  var dispatchingLongPress = false;

  function cancelLongPress() {
    if (longPress && longPress.timer) clearTimeout(longPress.timer);
    longPress = null;
  }

  function longPressWanted(target) {
    if (!target || target.nodeType !== 1 || isBridgeNode(target)) return false;
    if (editingActive) {
      if (inlineEdit && inlineEdit.el.contains(target)) return false;
      return true;
    }
    // Editing off: only an AI image has a menu of ours (Report image);
    // everywhere else the page keeps its own long press.
    return !!aiImageIn(target, false);
  }

  function fireLongPress() {
    var lp = longPress;
    longPress = null;
    if (!lp) return;
    if (drag || marquee || resize) return;
    var target = null;
    try { target = document.elementFromPoint(lp.x, lp.y); } catch (hitErr) { target = null; }
    if (!target || !longPressWanted(target)) return;
    longPressFired = Date.now();
    longPressSwallowClick = true;
    // A word the browser started selecting under the finger is not the
    // highlight Add link means.
    try {
      var sel = window.getSelection();
      if (sel && !(inlineEdit && inlineEdit.el.contains(sel.anchorNode))) sel.removeAllRanges();
    } catch (selErr) { /* nothing selected */ }
    var ev;
    try {
      ev = new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: lp.x, clientY: lp.y, screenX: lp.sx, screenY: lp.sy, button: 2, buttons: 0
      });
    } catch (evErr) { return; }
    dispatchingLongPress = true;
    try { target.dispatchEvent(ev); } finally { dispatchingLongPress = false; }
    // A light tick where the device supports it, as native long presses do.
    if (ev.defaultPrevented) {
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (vibErr) { /* not allowed */ }
    }
  }

  window.addEventListener('pointerdown', function (e) {
    longPressSwallowClick = false;
    cancelLongPress();
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    if (!longPressWanted(e.target)) return;
    longPress = {
      id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.screenX, sy: e.screenY,
      timer: setTimeout(fireLongPress, LONG_PRESS_MS)
    };
  }, true);
  window.addEventListener('pointermove', function (e) {
    if (!longPress || e.pointerId !== longPress.id) return;
    var dx = e.clientX - longPress.x;
    var dy = e.clientY - longPress.y;
    if (dx * dx + dy * dy > LONG_PRESS_SLOP * LONG_PRESS_SLOP) cancelLongPress();
  }, true);
  window.addEventListener('pointerup', function (e) {
    if (longPress && e.pointerId === longPress.id) cancelLongPress();
    // The tap a long press ends in follows its pointerup at once; if none
    // comes, a later click (from a key, say) must not be swallowed.
    if (longPressSwallowClick) setTimeout(function () { longPressSwallowClick = false; }, 400);
  }, true);
  window.addEventListener('pointercancel', function (e) {
    if (longPress && e.pointerId === longPress.id) cancelLongPress();
  }, true);
  window.addEventListener('scroll', cancelLongPress, true);
  window.addEventListener('contextmenu', function (e) {
    if (dispatchingLongPress || !e.isTrusted) return;
    if (longPress) {
      // The browser's own long press came first: it is the one that counts.
      cancelLongPress();
      longPressFired = Date.now();
      longPressSwallowClick = true;
      return;
    }
    if (longPressFired && Date.now() - longPressFired < 1500 && longPressSwallowClick) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener('click', function (e) {
    if (!longPressSwallowClick) return;
    longPressSwallowClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

`;

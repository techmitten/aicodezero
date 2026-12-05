import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, Check, ChevronLeft, ChevronRight, ClipboardPaste, Copy, CopyPlus, FileText, Flag, FolderOpen, Globe, ImagePlus, Images, Link2, Loader2, Lock, Maximize2, Navigation, Scissors, Search, Sparkles, Trash2, Type, Upload, Video, Wand2,
  BoxSelect,
} from 'lucide-react';
import { searchPhotoLibrary, photoThumbnail } from '../lib/unsplash';
import { AI_IMAGE_ASPECTS, aiImageProviderName, aiImageProvidersWithKey, aspectForRect } from '../lib/aiImages';
import useGalleryThumbnails from '../hooks/useGalleryThumbnails';
import { useAiImageGenerator } from '../hooks/useAiImageGenerator';
import { requestAiImageReport } from '../lib/aiImageReport';
import { parseYouTubeUrl, VIDEO_SIZES, videoSizeOf, youTubeWatchUrl } from '../lib/youtube';

const EDGE = 8;

const SUBJECT_LABELS = { heading: 'Heading', text: 'Text', image: 'Image' };

// Click-to-edit's right-click menu. On text or an image (`menu.element`):
// cut, copy, duplicate or delete it, Move (turns drag mode on so it can
// be dragged; already on, it just closes the menu), or on an image, toggle
// Container lock (shrinking an image smaller than its container shrinks the
// container with it), or, when the server has the photo library, Replace
// with Unsplash: search Unsplash, pick one of the results, then replace. With
// the AI Images extension set up (`aiImages`), Replace with AI image on an image
// and Add AI image elsewhere: describe it, generate, then replace or add (the
// image also goes into My images). Anywhere: Ask AI (a request for this spot, which App
// quotes from the source), or paste what was copied, or add
// a text container, a YouTube video (Add Video: paste its link) or an
// uploaded image, at the spot the frame marked with
// its insertion line. Opens at the pointer (screen coordinates from
// usePreviewBridge), portaled to <body> so the device zoom and the preview
// pane's clipping don't reach it. Using the page again closes it from the
// frame's side (insert-menu-dismissed).
export default function InsertMenu({
  menu, canPaste = false, clipboardLabel = '', containerLock = false, onElementAction, onAskAI, onNavigate, onSelect, onEditLink, onAddLink, linkPages = [], onAddText, onAddVideo, onVideoSize, onVideoUrl, onAddImage, onReplaceImage, galleryImages = [], galleryBytesVersion = 0, onPickGalleryImage, onAddGalleryImage, photoLibrary = false, onPickPhoto, onAddPhoto, aiImages = null, onAddAiImage, onReplaceWithAiImage, onPinnedChange, onClose,
}) {
  const [mode, setMode] = useState('menu');
  const [text, setText] = useState('');
  const [aiText, setAiText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });
  const rootRef = useRef(null);
  const firstRef = useRef(null);
  const textRef = useRef(null);
  const fileRef = useRef(null);
  const canAdd = Boolean(menu.spot);
  const subject = menu.element;
  // A right-clicked YouTube embed is reported as a container; it's named
  // (and resized) as a video.
  const subjectLabel = menu.video ? 'Video' : (SUBJECT_LABELS[subject?.role] || 'Element');
  const currentVideoSize = menu.video ? videoSizeOf(menu.video.width) : null;

  // Kept on screen: flipped to the pointer's other side when it would run
  // off the right or bottom edge, and placed again whenever it changes size
  // (the photo picker grows when its results arrive).
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const place = () => {
      const { width, height } = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = menu.x + width > vw - EDGE ? menu.x - width : menu.x;
      let top = menu.y + height > vh - EDGE ? menu.y - height : menu.y;
      left = Math.max(EDGE, Math.min(left, vw - width - EDGE));
      top = Math.max(EDGE, Math.min(top, vh - height - EDGE));
      setPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
    };
    place();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [menu.x, menu.y, mode, error]);

  // The Unsplash pickers and the AI image panels stay open while the page scrolls.
  const isPicker = ['photos', 'add-photo', 'ai-image', 'add-ai-image', 'my-images', 'add-my-images'].includes(mode);
  useEffect(() => {
    onPinnedChange?.(isPicker);
  }, [isPicker, onPinnedChange]);
  useEffect(() => () => onPinnedChange?.(false), [onPinnedChange]);

  // Focus moves out of the frame so Escape and the arrow keys reach the menu.
  useEffect(() => {
    if (['text', 'video', 'video-url', 'ai', 'photos', 'add-photo', 'link', 'add-link', 'ai-image', 'add-ai-image'].includes(mode)) {
      textRef.current?.focus();
      // Change video opens on the current link, selected so a paste replaces it.
      if (mode === 'video-url') textRef.current?.select?.();
    }
    else firstRef.current?.focus();
  }, [mode]);

  useEffect(() => {
    const onDown = (e) => {
      if (!rootRef.current?.contains(e.target)) onClose();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const submitText = () => {
    if (!text.trim() || busy) return;
    const result = onAddText(text);
    if (result?.error) setError(result.error);
  };

  const handleFile = async (file) => {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const result = await onAddImage(file);
      if (result?.error) setError(result.error);
    } finally {
      setBusy(false);
    }
  };

  const runAction = (action) => {
    if (busy) return;
    setError(null);
    const result = onElementAction(action);
    if (result?.error) setError(result.error);
  };

  const item = (action, Icon, label, { disabled = false, danger = false, focus = false } = {}) => (
    <button
      ref={focus ? firstRef : undefined}
      type="button"
      role="menuitem"
      className={`insert-menu-item${danger ? ' insert-menu-danger' : ''}`}
      disabled={disabled || busy}
      onClick={() => runAction(action)}
    >
      <Icon size={15} />
      <span>{label}</span>
    </button>
  );

  const onMenuKeyDown = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...rootRef.current.querySelectorAll('[role^="menuitem"]:not(:disabled)')];
    const at = items.indexOf(document.activeElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };

  return createPortal(
    <div
      ref={rootRef}
      className={`insert-menu${mode !== 'menu' ? ' insert-menu-text' : ''}${mode === 'ai' ? ' insert-menu-ai' : ''}${isPicker ? ' insert-menu-photos' : ''}${mode === 'link' || mode === 'add-link' ? ' insert-menu-link' : ''}`}
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      {mode === 'menu' ? (
        <div role="menu" aria-label={subject ? 'Edit or add to the page' : 'Add to the page'} onKeyDown={onMenuKeyDown}>
          {menu.textSelection && onAddLink && (
            <>
              <button
                ref={menu.link ? undefined : firstRef}
                type="button"
                role="menuitem"
                className="insert-menu-item"
                disabled={busy || menu.textSelection.unsupported}
                title={menu.textSelection.unsupported ? 'Highlight words inside one piece of plain text, without bold, italics or a link in between.' : undefined}
                onClick={() => { setError(null); setMode('add-link'); }}
              >
                <Link2 size={15} />
                <span>Add link</span>
                {!menu.textSelection.unsupported && <span className="insert-menu-item-meta">“{menu.textSelection.text}”</span>}
              </button>
              {menu.textSelection.unsupported && (
                <p className="insert-menu-note">To add a link, highlight words inside one piece of plain text, without bold, italics or a link in between.</p>
              )}
              {!menu.link && <div className="insert-menu-divider" role="separator" />}
            </>
          )}
          {menu.link && (
            <>
              <button
                ref={firstRef}
                type="button"
                role="menuitem"
                className="insert-menu-item"
                title={menu.link.href}
                onClick={() => onNavigate?.()}
              >
                <Navigation size={15} />
                <span>Navigate</span>
                <span className="insert-menu-item-meta">{menu.link.href}</span>
              </button>
              {menu.link.element && onEditLink && (
                <button
                  type="button"
                  role="menuitem"
                  className="insert-menu-item"
                  disabled={busy}
                  onClick={() => { setError(null); setMode('link'); }}
                >
                  <Link2 size={15} />
                  <span>Edit link</span>
                </button>
              )}
              <div className="insert-menu-divider" role="separator" />
            </>
          )}
          {subject && (
            <>
              <div className="insert-menu-heading">{subjectLabel}</div>
              {item('cut', Scissors, 'Cut', { focus: !menu.link && !menu.textSelection })}
              {item('copy', Copy, 'Copy')}
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="insert-menu-item"
            disabled={!canPaste || !canAdd || busy}
            title={canPaste && clipboardLabel ? `Paste the ${clipboardLabel}` : undefined}
            onClick={() => runAction('paste')}
          >
            <ClipboardPaste size={15} />
            <span>Paste</span>
          </button>
          {subject && (
            <>
              {item('duplicate', CopyPlus, 'Duplicate')}
              {menu.touch && onSelect && (
                <button
                  type="button"
                  role="menuitem"
                  className="insert-menu-item"
                  disabled={busy}
                  title="Pick several elements: after this, each tap adds or removes one"
                  onClick={() => onSelect()}
                >
                  <BoxSelect size={15} />
                  <span>Select</span>
                </button>
              )}
              {menu.video && onVideoUrl && (
                <button
                  type="button"
                  role="menuitem"
                  className="insert-menu-item"
                  disabled={busy}
                  onClick={() => { setError(null); setMode('video-url'); }}
                >
                  <Link2 size={15} />
                  <span>Change video</span>
                </button>
              )}
              {menu.video && onVideoSize && (
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  className="insert-menu-item"
                  disabled={busy}
                  onClick={() => { setError(null); setMode('video-size'); }}
                >
                  <Maximize2 size={15} />
                  <span>Size</span>
                  <ChevronRight size={14} className="insert-menu-item-meta" aria-hidden="true" />
                </button>
              )}
              {subject.role === 'image' && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    className="insert-menu-item"
                    disabled={busy}
                    onClick={() => { setError(null); setMode('replace'); }}
                  >
                    <ImagePlus size={15} />
                    <span>Replace Image</span>
                    <ChevronRight size={14} className="insert-menu-item-meta" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={containerLock}
                    className={`insert-menu-item${containerLock ? ' insert-menu-item-active' : ''}`}
                    disabled={busy}
                    onClick={() => runAction('container-lock')}
                  >
                    <Lock size={15} />
                    <span>Container lock</span>
                    {containerLock && <Check size={14} className="insert-menu-check" aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="insert-menu-item"
                    disabled={busy}
                    title="Size the container to fit the image, or all the images in it"
                    onClick={() => runAction('container-auto')}
                  >
                    <Lock size={15} />
                    <span>Container lock: Auto</span>
                  </button>
                  {menu.aiImage && (
                    <button
                      type="button"
                      role="menuitem"
                      className="insert-menu-item"
                      onClick={() => { const request = menu.aiImage; onClose(); requestAiImageReport(request); }}
                    >
                      <Flag size={15} />
                      <span>Report image</span>
                    </button>
                  )}
                </>
              )}
              {item('delete', Trash2, 'Delete', { danger: true })}
            </>
          )}
          <div className="insert-menu-divider" role="separator" />
          <button
            ref={subject || menu.link || menu.textSelection ? undefined : firstRef}
            type="button"
            role="menuitem"
            className="insert-menu-item"
            disabled={busy}
            onClick={() => { setError(null); setMode('ai'); }}
          >
            <Sparkles size={15} />
            <span>Ask AI</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="insert-menu-item"
            disabled={!canAdd || busy}
            onClick={() => { setError(null); setMode('text'); }}
          >
            <Type size={15} />
            <span>Add text container</span>
          </button>
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            className="insert-menu-item"
            disabled={!canAdd || busy}
            onClick={() => { setError(null); setMode('add'); }}
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <ImagePlus size={15} />}
            <span>{busy ? 'Adding image…' : 'Add Image'}</span>
            {!busy && <ChevronRight size={14} className="insert-menu-item-meta" aria-hidden="true" />}
          </button>
          {onAddVideo && (
            <button
              type="button"
              role="menuitem"
              className="insert-menu-item"
              disabled={!canAdd || busy}
              onClick={() => { setError(null); setMode('video'); }}
            >
              <Video size={15} />
              <span>Add Video</span>
            </button>
          )}
          {!canAdd && <p className="insert-menu-note">Nothing can be added or pasted at this spot. Right-click next to some text or an image.</p>}
        </div>
      ) : mode === 'replace' ? (
        <div role="menu" aria-label="Replace image" onKeyDown={onMenuKeyDown}>
          <div className="insert-menu-heading">Replace Image</div>
          <button ref={firstRef} type="button" role="menuitem" className="insert-menu-item" onClick={() => onReplaceImage?.()}>
            <Upload size={15} />
            <span>From device</span>
          </button>
          {galleryImages.length > 0 && onPickGalleryImage && (
            <button type="button" role="menuitem" className="insert-menu-item" onClick={() => { setError(null); setMode('my-images'); }}>
              <FolderOpen size={15} />
              <span>My Images</span>
            </button>
          )}
          {photoLibrary && (
            <button type="button" role="menuitem" className="insert-menu-item" onClick={() => { setError(null); setMode('photos'); }}>
              <Images size={15} />
              <span>Unsplash</span>
            </button>
          )}
          {aiImages && (
            <button type="button" role="menuitem" className="insert-menu-item" onClick={() => { setError(null); setMode('ai-image'); }}>
              <Wand2 size={15} />
              <span>AI image</span>
            </button>
          )}
          <div className="insert-menu-divider" role="separator" />
          <button type="button" role="menuitem" className="insert-menu-item" onClick={() => setMode('menu')}>
            <ChevronLeft size={15} />
            <span>Back</span>
          </button>
        </div>
      ) : mode === 'video-size' ? (
        <div role="menu" aria-label="Video size" onKeyDown={onMenuKeyDown}>
          <div className="insert-menu-heading">Video size</div>
          {VIDEO_SIZES.map((size, i) => (
            <button
              key={size.id}
              ref={(currentVideoSize ? currentVideoSize === size.id : i === 0) ? firstRef : undefined}
              type="button"
              role="menuitemradio"
              aria-checked={currentVideoSize === size.id}
              className={`insert-menu-item${currentVideoSize === size.id ? ' insert-menu-item-active' : ''}`}
              onClick={() => {
                setError(null);
                const result = onVideoSize(size.id);
                if (result?.error) setError(result.error);
              }}
            >
              {currentVideoSize === size.id
                ? <Check size={15} aria-hidden="true" />
                : <span className="flex-none w-3.75" aria-hidden="true" />}
              <span>{size.label}</span>
              <span className="insert-menu-item-meta">{size.detail}</span>
            </button>
          ))}
          <p className="insert-menu-note">Never wider than its column; the height keeps the 16:9 shape.</p>
          <div className="insert-menu-divider" role="separator" />
          <button type="button" role="menuitem" className="insert-menu-item" onClick={() => setMode('menu')}>
            <ChevronLeft size={15} />
            <span>Back</span>
          </button>
        </div>
      ) : mode === 'add' ? (
        <div role="menu" aria-label="Add image" onKeyDown={onMenuKeyDown}>
          <div className="insert-menu-heading">Add Image</div>
          <button ref={firstRef} type="button" role="menuitem" className="insert-menu-item" onClick={() => fileRef.current?.click()}>
            <Upload size={15} />
            <span>From device</span>
          </button>
          {galleryImages.length > 0 && onAddGalleryImage && (
            <button type="button" role="menuitem" className="insert-menu-item" onClick={() => { setError(null); setMode('add-my-images'); }}>
              <FolderOpen size={15} />
              <span>My Images</span>
            </button>
          )}
          {photoLibrary && (
            <button type="button" role="menuitem" className="insert-menu-item" onClick={() => { setError(null); setMode('add-photo'); }}>
              <Images size={15} />
              <span>Unsplash</span>
            </button>
          )}
          {aiImages && (
            <button type="button" role="menuitem" className="insert-menu-item" onClick={() => { setError(null); setMode('add-ai-image'); }}>
              <Wand2 size={15} />
              <span>AI image</span>
            </button>
          )}
          <div className="insert-menu-divider" role="separator" />
          <button type="button" role="menuitem" className="insert-menu-item" onClick={() => setMode('menu')}>
            <ChevronLeft size={15} />
            <span>Back</span>
          </button>
        </div>
      ) : mode === 'add-my-images' ? (
        <MyImagesPicker
          adding
          images={galleryImages}
          bytesVersion={galleryBytesVersion}
          onPick={onAddGalleryImage}
          onCancel={onClose}
          setError={setError}
        />
      ) : mode === 'my-images' ? (
        <MyImagesPicker
          images={galleryImages}
          bytesVersion={galleryBytesVersion}
          onPick={onPickGalleryImage}
          onCancel={onClose}
          setError={setError}
        />
      ) : mode === 'photos' ? (
        <PhotoPicker
          inputRef={textRef}
          element={subject}
          onPick={onPickPhoto}
          onCancel={onClose}
          setError={setError}
        />
      ) : mode === 'add-link' ? (
        <LinkEditor
          heading={`Link “${menu.textSelection.text.length > 40 ? `${menu.textSelection.text.slice(0, 40)}…` : menu.textSelection.text}” to`}
          link={{ href: '', newTab: false }}
          pages={linkPages}
          inputRef={textRef}
          onSave={onAddLink}
          onCancel={onClose}
          setError={setError}
        />
      ) : mode === 'link' ? (
        <LinkEditor
          link={menu.link}
          pages={linkPages}
          inputRef={textRef}
          onSave={onEditLink}
          onCancel={onClose}
          setError={setError}
        />
      ) : mode === 'add-photo' ? (
        <PhotoPicker
          adding
          inputRef={textRef}
          element={null}
          onPick={onAddPhoto}
          onCancel={onClose}
          setError={setError}
        />
      ) : mode === 'ai-image' || mode === 'add-ai-image' ? (
        <AiImagePanel
          adding={mode === 'add-ai-image'}
          inputRef={textRef}
          element={mode === 'ai-image' ? subject : null}
          aiImages={aiImages}
          onApply={mode === 'ai-image' ? onReplaceWithAiImage : onAddAiImage}
          onCancel={onClose}
          setError={setError}
        />
      ) : mode === 'video' ? (
        <VideoForm inputRef={textRef} onAdd={onAddVideo} onCancel={onClose} setError={setError} />
      ) : mode === 'video-url' ? (
        <VideoForm
          inputRef={textRef}
          heading="Change YouTube video"
          initialUrl={youTubeWatchUrl(menu.video?.src)}
          submitLabel="Save"
          onAdd={onVideoUrl}
          onCancel={onClose}
          setError={setError}
        />
      ) : mode === 'ai' ? (
        <form
          className="insert-menu-form"
          onSubmit={(e) => { e.preventDefault(); if (aiText.trim()) onAskAI(aiText, { run: true }); }}
        >
          <label className="insert-menu-label" htmlFor="insert-menu-ai">
            {subject ? `Ask AI to change this ${subjectLabel.toLowerCase()}` : 'Ask AI to change this spot'}
          </label>
          <textarea
            id="insert-menu-ai"
            ref={textRef}
            className="element-bar-input insert-menu-textarea"
            rows={3}
            maxLength={2000}
            placeholder={subject ? 'e.g. make it bigger and centred' : 'e.g. add a signup button here'}
            value={aiText}
            onChange={(e) => setAiText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (aiText.trim()) onAskAI(aiText, { run: true });
              }
            }}
          />
          <p className="insert-menu-hint">The AI is told exactly where this is in your page.</p>
          <div className="insert-menu-actions">
            <button type="button" className="nav-btn nav-btn-secondary element-bar-btn ml-auto" onClick={() => onAskAI(aiText, { run: false })}>Add to chat</button>
            <button type="submit" className="nav-btn brand-fill-text preview-key bg-brand hover:bg-brand-hover text-white border border-transparent shadow-2xs element-bar-btn disabled:opacity-50 disabled:cursor-not-allowed" disabled={!aiText.trim()}>
              <Sparkles size={14} />
              <span>Ask AI</span>
            </button>
          </div>
        </form>
      ) : (
        <form
          className="insert-menu-form"
          onSubmit={(e) => { e.preventDefault(); submitText(); }}
        >
          <label className="insert-menu-label" htmlFor="insert-menu-text">New text</label>
          <textarea
            id="insert-menu-text"
            ref={textRef}
            className="element-bar-input insert-menu-textarea"
            rows={3}
            maxLength={2000}
            placeholder="Type your text…"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submitText();
              }
            }}
          />
          <div className="insert-menu-actions">
            <span className="insert-menu-hint">Shift+Enter for a new line</span>
            <button type="button" className="nav-btn nav-btn-secondary element-bar-btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="nav-btn brand-fill-text preview-key bg-brand hover:bg-brand-hover text-white border border-transparent shadow-2xs element-bar-btn disabled:opacity-50 disabled:cursor-not-allowed" disabled={!text.trim()}>Add</button>
          </div>
        </form>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          handleFile(file);
        }}
      />
      {error && (
        <p className="insert-menu-error" role="alert">
          <AlertTriangle size={14} className="flex-none" />
          <span>{error}</span>
        </p>
      )}
    </div>,
    document.body,
  );
}

// Add Video, and Change video on an embed (prefilled with its link): a
// YouTube link (watch, youtu.be, Shorts, live, embed or a playlist), checked
// as it's typed and shown as a thumbnail once it names a video.
function VideoForm({ inputRef, heading = 'Add YouTube video', initialUrl = '', submitLabel = 'Add', onAdd, onCancel, setError }) {
  const [url, setUrl] = useState(initialUrl);
  const target = parseYouTubeUrl(url);
  const invalid = Boolean(url.trim()) && !target;

  const submit = () => {
    if (!target) {
      setError(url.trim() ? 'That isn’t a YouTube video link.' : 'Paste a YouTube video link.');
      return;
    }
    setError(null);
    const result = onAdd?.(url);
    if (result?.error) setError(result.error);
  };

  return (
    <form
      className="insert-menu-form"
      onSubmit={(e) => { e.preventDefault(); submit(); }}
    >
      <label className="insert-menu-label" htmlFor="insert-menu-video">{heading}</label>
      <input
        id="insert-menu-video"
        ref={inputRef}
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        className="element-bar-input"
        maxLength={500}
        placeholder="https://www.youtube.com/watch?v=…"
        value={url}
        aria-invalid={invalid || undefined}
        onChange={(e) => { setUrl(e.target.value); setError(null); }}
      />
      {target?.kind === 'video' ? (
        <img
          className="insert-menu-video-thumb"
          src={`https://i.ytimg.com/vi/${target.id}/mqdefault.jpg`}
          alt=""
          width="320"
          height="180"
        />
      ) : null}
      <p className="insert-menu-hint">
        {invalid
          ? 'Paste a link to a YouTube video or playlist.'
          : target?.kind === 'list'
            ? 'A playlist: the whole list plays in one player.'
            : 'The preview shows a poster; the video plays once the site is published.'}
      </p>
      <div className="insert-menu-actions">
        <button type="button" className="nav-btn nav-btn-secondary element-bar-btn ml-auto" onClick={onCancel}>Cancel</button>
        <button type="submit" className="nav-btn brand-fill-text preview-key bg-brand hover:bg-brand-hover text-white border border-transparent shadow-2xs element-bar-btn disabled:opacity-50 disabled:cursor-not-allowed" disabled={!target}>{submitLabel}</button>
      </div>
    </form>
  );
}

// The image's shape on the page, so the search favours photos that fit it.
const orientationOf = (rect) => {
  const ratio = rect?.width && rect?.height ? rect.width / rect.height : 0;
  if (!ratio) return null;
  if (ratio > 1.25) return 'landscape';
  if (ratio < 0.8) return 'portrait';
  return 'squarish';
};

// "Replace with Unsplash" and "Add Unsplash image" (`adding`): searches the
// photo library (when replacing, starting from the image's alt text), shows
// the results as thumbnails with their credits, and changes the page only
// once one is picked and confirmed.
function PhotoPicker({ adding = false, inputRef, element, onPick, onCancel, setError }) {
  const initial = String(element?.attributes?.alt || '').trim().slice(0, 100);
  const [query, setQuery] = useState(initial);
  const [photos, setPhotos] = useState(null);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState(null);
  const [applying, setApplying] = useState(false);
  const abortRef = useRef(null);
  const orientation = orientationOf(element?.rect);

  const runSearch = async (words) => {
    if (!String(words).trim()) {
      setError('Type a few words describing the photo.');
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setSearching(true);
    setPicked(null);
    try {
      const result = await searchPhotoLibrary(words, { orientation, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (result.error) {
        setError(result.error);
        setPhotos(null);
      } else {
        setPhotos(result.photos);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') setError('The photo search failed. Try again.');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setSearching(false);
      }
    }
  };

  // Starts from the alt text, when the image has one.
  useEffect(() => {
    if (initial) runSearch(initial);
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = async (photo = picked) => {
    if (!photo || applying) return;
    setPicked(photo);
    setApplying(true);
    setError(null);
    try {
      const result = await onPick?.(photo);
      if (result?.error) setError(result.error);
    } finally {
      setApplying(false);
    }
  };

  return (
    <form
      className="insert-menu-form"
      onSubmit={(e) => { e.preventDefault(); runSearch(query); }}
    >
      <label className="insert-menu-label" htmlFor="insert-menu-photos">{adding ? 'Add Unsplash image' : 'Replace with Unsplash'}</label>
      <div className="insert-menu-photo-search">
        <input
          id="insert-menu-photos"
          ref={inputRef}
          type="search"
          className="element-bar-input"
          maxLength={100}
          placeholder="e.g. bakery counter with bread"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="submit"
          className="nav-btn nav-btn-secondary element-bar-btn"
          disabled={searching || !query.trim()}
          aria-label="Search photos"
        >
          {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
        </button>
      </div>
      {photos && !photos.length && !searching && (
        <p className="insert-menu-note">No photos matched. Try other words.</p>
      )}
      {photos?.length > 0 && (
        <div className={`insert-menu-photo-grid${searching ? ' is-loading' : ''}`} role="radiogroup" aria-label="Photos">
          {photos.map((photo) => (
            <button
              key={photo.id}
              type="button"
              role="radio"
              aria-checked={picked?.id === photo.id}
              aria-label={photo.description || `Photo by ${photo.photographer}`}
              title={photo.description || undefined}
              className={`insert-menu-photo${picked?.id === photo.id ? ' is-picked' : ''}`}
              style={photo.color ? { backgroundColor: photo.color } : undefined}
              onClick={() => setPicked(photo)}
              onDoubleClick={() => apply(photo)}
            >
              <img src={photoThumbnail(photo.url)} alt="" loading="lazy" draggable={false} />
              {picked?.id === photo.id && <Check size={14} className="insert-menu-photo-check" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
      {picked ? (
        <p className="insert-menu-hint insert-menu-photo-credit">
          Photo by <a href={picked.photographerUrl} target="_blank" rel="noopener noreferrer">{picked.photographer}</a>
          {' '}on <a href={picked.unsplashUrl} target="_blank" rel="noopener noreferrer">Unsplash</a>
        </p>
      ) : photos?.length > 0 ? (
        <p className="insert-menu-hint">{`Pick a photo, then select ${adding ? 'Add' : 'Replace'}.`} Photos from Unsplash.</p>
      ) : null}
      <div className="insert-menu-actions">
        <button type="button" className="nav-btn nav-btn-secondary element-bar-btn ml-auto" onClick={onCancel}>Cancel</button>
        <button
          type="button"
          className="nav-btn brand-fill-text preview-key bg-brand hover:bg-brand-hover text-white border border-transparent shadow-2xs element-bar-btn disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={!picked || applying}
          onClick={() => apply()}
        >
          {applying && <Loader2 size={14} className="animate-spin" />}
          <span>{adding ? 'Add' : 'Replace'}</span>
        </button>
      </div>
    </form>
  );
}

// "My Images" under Replace Image: the project's My images library as a grid;
// pick one, then Replace (double-click does both).
function MyImagesPicker({ adding = false, images, bytesVersion, onPick, onCancel, setError }) {
  const thumbs = useGalleryThumbnails(images, bytesVersion);
  const [picked, setPicked] = useState(null);
  const [applying, setApplying] = useState(false);

  const apply = async (image = picked) => {
    if (!image || applying) return;
    setPicked(image);
    setApplying(true);
    setError(null);
    try {
      const result = await onPick?.(image);
      if (result?.error) setError(result.error);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div>
      <div className="insert-menu-label">{adding ? 'Add from My Images' : 'Replace with My Images'}</div>
      {picked && thumbs[picked.hash] && (
        <figure className="insert-menu-image-preview">
          <img src={thumbs[picked.hash]} alt={`Preview of ${picked.name}`} draggable={false} />
          <figcaption>
            <span className="insert-menu-image-preview-name">{picked.name}</span>
            {picked.width && picked.height ? <span>{picked.width} × {picked.height}</span> : null}
          </figcaption>
        </figure>
      )}
      <div className="insert-menu-photo-grid insert-menu-my-images-grid" role="radiogroup" aria-label="My images">
        {images.map((image) => (
          <button
            key={image.hash}
            type="button"
            role="radio"
            aria-checked={picked?.hash === image.hash}
            aria-label={image.name}
            title={image.name}
            className={`insert-menu-photo${picked?.hash === image.hash ? ' is-picked' : ''}`}
            onClick={() => setPicked(image)}
            onDoubleClick={() => apply(image)}
          >
            {thumbs[image.hash] && <img src={thumbs[image.hash]} alt="" draggable={false} />}
            {picked?.hash === image.hash && <Check size={14} className="insert-menu-photo-check" aria-hidden="true" />}
          </button>
        ))}
      </div>
      <p className="insert-menu-hint">Pick an image to preview it, then select {adding ? 'Add' : 'Replace'}.</p>
      <div className="insert-menu-actions">
        <button type="button" className="nav-btn nav-btn-secondary element-bar-btn ml-auto" onClick={onCancel}>Cancel</button>
        <button
          type="button"
          className="nav-btn brand-fill-text preview-key bg-brand hover:bg-brand-hover text-white border border-transparent shadow-2xs element-bar-btn disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={!picked || applying}
          onClick={() => apply()}
        >
          {applying && <Loader2 size={14} className="animate-spin" />}
          <span>{adding ? 'Add' : 'Replace'}</span>
        </button>
      </div>
    </div>
  );
}

// "Replace with AI image" and "Add AI image" (`adding`): describe the image
// (when replacing, starting from its alt text, in its on-page shape), make it
// with the AI Images extension's provider, look at it, then replace or add. The
// page changes only on that click; generating again replaces the preview.
function AiImagePanel({ adding = false, inputRef, element, aiImages, onApply, onCancel, setError }) {
  const providers = aiImageProvidersWithKey(aiImages);
  const [prompt, setPrompt] = useState(String(element?.attributes?.alt || '').trim().slice(0, 300));
  const [provider, setProvider] = useState(aiImages.defaultProvider || providers[0]?.id || '');
  const [aspect, setAspect] = useState(() => (element?.rect ? aspectForRect(element.rect) : '16:9'));
  const [applying, setApplying] = useState(false);
  const { result, generating, error, generate, cancel } = useAiImageGenerator();

  useEffect(() => { setError(error || null); }, [error, setError]);

  const run = () => {
    if (generating || !prompt.trim()) return;
    setError(null);
    generate({ provider, prompt, aspect });
  };

  const apply = async () => {
    if (!result || applying) return;
    setApplying(true);
    setError(null);
    try {
      const alt = prompt.replace(/\s+/g, ' ').trim().slice(0, 125);
      const outcome = await onApply?.({ file: result.file, note: result.note, alt });
      if (outcome?.error) setError(outcome.error);
    } finally {
      setApplying(false);
    }
  };

  return (
    <form className="insert-menu-form" onSubmit={(e) => { e.preventDefault(); run(); }}>
      <label className="insert-menu-label" htmlFor="insert-menu-ai-image">{adding ? 'Add AI image' : 'Replace with AI image'}</label>
      <textarea
        id="insert-menu-ai-image"
        ref={inputRef}
        className="element-bar-input insert-menu-textarea"
        rows={3}
        maxLength={2000}
        placeholder="e.g. a cozy bakery counter with fresh bread, warm light, photo"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            run();
          }
        }}
      />
      <div className="insert-menu-ai-image-options">
        {providers.length > 1 && (
          <select className="element-bar-input" aria-label="Provider" value={provider} onChange={(e) => setProvider(e.target.value)} disabled={generating}>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <select className="element-bar-input" aria-label="Shape" value={aspect} onChange={(e) => setAspect(e.target.value)} disabled={generating}>
          {AI_IMAGE_ASPECTS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
        </select>
        {generating
          ? <button type="button" className="nav-btn nav-btn-secondary element-bar-btn" onClick={cancel}>Stop</button>
          : (
            <button type="submit" className="nav-btn nav-btn-secondary element-bar-btn" disabled={!prompt.trim()}>
              <Wand2 size={14} />
              <span>{result ? 'Again' : 'Generate'}</span>
            </button>
          )}
      </div>
      {generating && (
        <p className="insert-menu-hint" role="status">
          <Loader2 size={12} className="animate-spin inline-block align-[-2px] mr-1" />
          {`${aiImageProviderName(provider)} is making your image. This can take up to a minute.`}
        </p>
      )}
      {result && !generating && (
        <img className="insert-menu-ai-image-preview" src={result.url} alt={prompt} />
      )}
      <p className="insert-menu-hint">
        {result ? `Made with ${aiImageProviderName(result.provider)}. It will also be saved to My images.` : 'Billed to your own key. The image is also saved to My images.'}
      </p>
      <div className="insert-menu-actions">
        <button type="button" className="nav-btn nav-btn-secondary element-bar-btn ml-auto" onClick={onCancel}>Cancel</button>
        <button
          type="button"
          className="nav-btn brand-fill-text preview-key bg-brand hover:bg-brand-hover text-white border border-transparent shadow-2xs element-bar-btn disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={!result || generating || applying}
          onClick={apply}
        >
          {applying && <Loader2 size={14} className="animate-spin" />}
          <span>{adding ? 'Add' : 'Replace'}</span>
        </button>
      </div>
    </form>
  );
}

// The page an href points at, when it is one of the site's pages
// ("about.html", "./about.html#team"), else ''.
const pageOfHref = (href, pages) => {
  const path = String(href || '').trim().replace(/^\.\//, '').split(/[?#]/)[0];
  return pages.some((p) => p.value === path) ? path : '';
};
const isWebAddress = (href) => /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(String(href || '').trim());

// A typed web address as an href: kept as written when it names its scheme
// (https:, mailto:, tel:), otherwise read as a site name ("example.com").
// -> the href, or null when it can't be one.
const normalizeWebAddress = (value) => {
  const text = String(value || '').trim();
  if (!text || /\s/.test(text)) return null;
  if (/^javascript:/i.test(text)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return text;
  if (text.startsWith('//')) return `https:${text}`;
  return /^[^/]+\.[^/]+/.test(text) ? `https://${text}` : null;
};

// Edit link / Add link: points the right-clicked link (or the highlighted
// words) at one of the site's pages or at a web address, and sets whether it
// opens in a new tab.
function LinkEditor({ heading = 'Link to', link, pages, inputRef, onSave, onCancel, setError }) {
  const currentPage = pageOfHref(link.href, pages);
  const [kind, setKind] = useState(currentPage || !isWebAddress(link.href) ? 'page' : 'web');
  const [page, setPage] = useState(currentPage);
  const [address, setAddress] = useState(isWebAddress(link.href) ? link.href : '');
  const [newTab, setNewTab] = useState(Boolean(link.newTab));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving) return;
    let href;
    if (kind === 'page') {
      if (!page) { setError('Pick a page.'); return; }
      href = page;
    } else {
      href = normalizeWebAddress(address);
      if (!href) { setError('Enter a web address, like https://example.com.'); return; }
    }
    setError(null);
    setSaving(true);
    try {
      const result = await onSave?.({ href, newTab });
      if (result?.error) setError(result.error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="insert-menu-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <span className="insert-menu-label">{heading}</span>
      <div className="nav-segmented-group insert-menu-link-kinds" role="radiogroup" aria-label="Link to">
        {[['page', FileText, 'A page'], ['web', Globe, 'A web address']].map(([value, Icon, label]) => (
          <button
            key={value}
            ref={value === kind ? inputRef : undefined}
            type="button"
            role="radio"
            aria-checked={kind === value}
            className={`nav-segmented-btn${kind === value ? ' nav-segmented-btn-active' : ''}`}
            onClick={() => { setKind(value); setError(null); }}
          >
            <Icon size={14} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      {kind === 'page' ? (
        <div className="insert-menu-link-pages" role="radiogroup" aria-label="Pages">
          {pages.map((p) => (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={page === p.value}
              className={`insert-menu-item${page === p.value ? ' insert-menu-item-active' : ''}`}
              onClick={() => { setPage(p.value); setError(null); }}
            >
              <FileText size={15} />
              <span>{p.label}{p.current ? ' (this page)' : ''}</span>
              {p.title && p.title.toLowerCase() !== p.label.toLowerCase() && <span className="insert-menu-item-meta">{p.title}</span>}
              {page === p.value && <Check size={14} className="insert-menu-check" aria-hidden="true" />}
            </button>
          ))}
          {pages.length <= 1 && <p className="insert-menu-note">This site has one page. Ask the AI to add more pages.</p>}
        </div>
      ) : (
        <input
          type="text"
          inputMode="url"
          className="element-bar-input"
          aria-label="Web address"
          placeholder="https://example.com"
          spellCheck={false}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          autoFocus
        />
      )}
      <label className="insert-menu-switch">
        <input type="checkbox" checked={newTab} onChange={(e) => setNewTab(e.target.checked)} />
        <span>Open in a new tab</span>
      </label>
      <div className="insert-menu-actions">
        <button type="button" className="nav-btn nav-btn-secondary element-bar-btn ml-auto" onClick={onCancel}>Cancel</button>
        <button
          type="submit"
          className="nav-btn brand-fill-text preview-key bg-brand hover:bg-brand-hover text-white border border-transparent shadow-2xs element-bar-btn disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={saving || (kind === 'page' ? !page : !address.trim())}
        >
          {saving && <Loader2 size={14} className="animate-spin" />}
          <span>Apply</span>
        </button>
      </div>
    </form>
  );
}

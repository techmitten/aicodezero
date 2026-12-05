// YouTube addresses for the right-click menu's Add Video: which video (or
// playlist) a pasted link points at, and the embed markup written into the
// page. The preview frame shows the embed as a poster (previewBridge/youtube.js);
// the published page plays it.

const YT_HOSTS = new Set([
  'www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com',
  'www.youtube-nocookie.com', 'youtube-nocookie.com',
]);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LIST_ID = /^[A-Za-z0-9_-]{2,64}$/;

// "90", "90s", "1m30s", "1h2m3s" → seconds; anything else → 0.
const parseStart = (value) => {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Number(raw);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw);
  if (!m || !(m[1] || m[2] || m[3])) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
};

/**
 * What a YouTube link points at: a video (`watch?v=`, `youtu.be/`, `/embed/`,
 * `/shorts/`, `/live/`, `/v/`) with its start time, or a playlist
 * (`/playlist?list=`). A bare 11-character video id works too.
 * @param {string} input
 * @returns {{ kind: 'video', id: string, start: number } | { kind: 'list', id: string } | null}
 */
export const parseYouTubeUrl = (input) => {
  const text = String(input ?? '').trim();
  if (!text) return null;
  if (VIDEO_ID.test(text)) return { kind: 'video', id: text, start: 0 };
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  let id = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    id = /^\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1] || null;
  } else if (YT_HOSTS.has(host)) {
    const path = /^\/(embed|shorts|live|v)\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
    if (path) id = path[2];
    else if (/^\/watch\/?$/.test(url.pathname)) id = url.searchParams.get('v');
    const list = url.searchParams.get('list') || '';
    if ((!id || id === 'videoseries' || /^\/playlist\/?$/.test(url.pathname)) && LIST_ID.test(list)) {
      return { kind: 'list', id: list };
    }
  } else {
    return null;
  }
  if (!id || !VIDEO_ID.test(id)) return null;
  const start = parseStart(url.searchParams.get('t') || url.searchParams.get('start'));
  return { kind: 'video', id, start };
};

/**
 * The embed address for a parsed target, or null when it isn't valid.
 * @param {{ kind: string, id: string, start?: number }} target
 */
export const youTubeEmbedUrl = (target) => {
  if (target?.kind === 'video' && VIDEO_ID.test(String(target.id))) {
    const start = Number.isInteger(target.start) && target.start > 0 ? `?start=${target.start}` : '';
    return `https://www.youtube.com/embed/${target.id}${start}`;
  }
  if (target?.kind === 'list' && LIST_ID.test(String(target.id))) {
    return `https://www.youtube.com/embed/videoseries?list=${target.id}`;
  }
  return null;
};

/**
 * The sizes offered when an embedded video is right-clicked: a width, never
 * wider than its column, and the 16:9 shape kept by the height.
 */
export const VIDEO_SIZES = [
  { id: 'small', label: 'Small', detail: '320 px', width: '320px' },
  { id: 'medium', label: 'Medium', detail: '560 px', width: '560px' },
  { id: 'large', label: 'Large', detail: '854 px', width: '854px' },
  { id: 'full', label: 'Full width', detail: '100%', width: '100%' },
];

/** The inline style changes for one of VIDEO_SIZES, or null for an unknown id. */
export const videoSizeStyle = (id) => {
  const size = VIDEO_SIZES.find((s) => s.id === id);
  return size ? { width: size.width, maxWidth: '100%', height: 'auto', aspectRatio: '16 / 9' } : null;
};

/** Which of VIDEO_SIZES an embed's inline width is, or null. */
export const videoSizeOf = (width) => VIDEO_SIZES.find((s) => s.width === String(width ?? '').trim())?.id ?? null;

// Which video or playlist a link points at, as a link someone can paste and
// edit (the watch / playlist address), for the Change video form.
export const youTubeWatchUrl = (input) => {
  const target = parseYouTubeUrl(input);
  if (!target) return '';
  if (target.kind === 'list') return `https://www.youtube.com/playlist?list=${target.id}`;
  return `https://www.youtube.com/watch?v=${target.id}${target.start ? `&t=${target.start}` : ''}`;
};

// Parameters that say which video or where it starts: replaced, not kept.
const TARGET_PARAMS = new Set(['v', 'list', 'start', 't', 'si', 'index']);

/**
 * The new embed address when an embed is pointed at another video or
 * playlist (`target`, from parseYouTubeUrl). The embed's own player settings
 * (autoplay, mute, controls, loop…) and its privacy-enhanced host are kept;
 * a loop's `playlist=` (which must name the video itself) follows the new id.
 * Null when `target` isn't valid.
 * @param {string} oldSrc
 * @param {{ kind: 'video' | 'list', id: string, start?: number }} target
 */
export const replaceYouTubeVideo = (oldSrc, target) => {
  const base = youTubeEmbedUrl(target);
  if (!base) return null;
  const next = new URL(base);
  let old = null;
  try { old = new URL(String(oldSrc ?? ''), 'https://www.youtube.com'); } catch { old = null; }
  if (old && /(^|\.)youtube-nocookie\.com$/i.test(old.hostname)) next.hostname = 'www.youtube-nocookie.com';
  if (old) {
    const oldVideo = parseYouTubeUrl(old.href);
    for (const [key, value] of old.searchParams) {
      if (TARGET_PARAMS.has(key) || next.searchParams.has(key)) continue;
      if (key === 'playlist') {
        // The loop trick: playlist=<the video's own id>.
        if (target.kind === 'video' && oldVideo?.kind === 'video' && value === oldVideo.id) next.searchParams.set('playlist', target.id);
        else if (target.kind === 'video' && oldVideo?.kind !== 'video') continue;
        else if (target.kind === 'list') continue;
        else next.searchParams.set('playlist', value);
        continue;
      }
      if (!/^[A-Za-z0-9_.-]{1,40}$/.test(key) || String(value).length > 200) continue;
      next.searchParams.set(key, value);
    }
  }
  return next.href;
};

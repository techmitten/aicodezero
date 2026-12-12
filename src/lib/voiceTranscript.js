// Cleans up what Whisper hears before it goes into the prompt. Besides
// speech, Whisper writes down sounds as tags: "[MUSIC]", "[BLANK_AUDIO]" (for
// pauses and silent recordings), "[Clears throat]", "(laughs)", "*sighs*",
// and music notes ("♪"). None of that is something the user said, so it is
// taken out, along with the spacing around it, and a recording that was only
// sounds gives no text at all.

// A tag is short and on one line; longer brackets are left alone in case
// they really are part of what was said.
const SOUND_TAG = /[ \t]*(?:(?:\[[^\]\n]{1,60}\]|\([^)\n]{1,60}\)|\*[^*\n]{1,60}\*|[♪♫♬♩]+)[ \t]*)+/gu;
// After a tag, a following punctuation mark or space keeps its place without
// an extra space; otherwise one space keeps the words on each side apart.
const JOINS_WITHOUT_SPACE = /[.,!?;:…。，、！？\s]/u;

export function cleanTranscript(text) {
  if (!text) return '';
  const cleaned = text
    .replace(SOUND_TAG, (tag, offset) => {
      const next = text[offset + tag.length] ?? '';
      const before = offset > 0 ? text[offset - 1] : '';
      if (!next || !before) return '';
      return JOINS_WITHOUT_SPACE.test(next) ? '' : ' ';
    })
    // Punctuation a removed tag left behind at the start ("[Music]. Hi").
    .replace(/^[\s.,!?;:…。，、！？-]+/u, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  // Nothing but punctuation means nothing was said.
  return /[\p{L}\p{N}]/u.test(cleaned) ? cleaned : '';
}

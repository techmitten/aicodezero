// Emoji reactions on chat messages. Each turn (one version) can carry two:
// `aiReaction`, the AI's reaction to the person's prompt, and `userReaction`,
// the person's reaction to the AI's reply. Both show as a small badge tagged
// onto the message they react to, never as a message of their own.
//
// The AI reacts by starting its conversational reply with a tag such as
// `[react:🎉]` (REACTION_NOTE). The tag is taken out of the reply text, both
// while it streams (splitReaction) and when the turn is saved.

// One palette for both sides, so the picker and the AI offer the same choices.
export const REACTION_EMOJIS = ['👍', '❤️', '😂', '🎉', '🔥', '👀', '🙏', '💡'];

const TAG = '[react:';
const LEADING_TAG_RE = /^\s*\[react:\s*([^\]\n]{0,16}?)\s*\]\s*/i;
const ANY_TAG_RE = /\[react:[^\]\n]{0,16}\]\s?/gi;
const HISTORY_NOTE_RE = /\s*\[The user reacted to this reply with [^\]\n]{0,16}\]/gi;
// Variation selectors differ between models (❤ vs ❤️), so compare without them.
const bare = (emoji) => String(emoji || '').replace(/[︎️]/g, '').trim();

// The palette emoji `value` names, or null.
export function normalizeReaction(value) {
  const key = bare(value);
  if (!key) return null;
  return REACTION_EMOJIS.find((emoji) => bare(emoji) === key) || null;
}

// Splits a reply (whole or still streaming) into its reaction and the text to
// show. While only the start of a tag has arrived ("[rea"), the text is held
// back so the tag never flashes in the chat.
export function splitReaction(reply) {
  const raw = String(reply ?? '');
  const head = raw.trimStart().toLowerCase();
  const partialTag = head.length < TAG.length
    ? head && TAG.startsWith(head)
    : head.startsWith(TAG) && head.length < TAG.length + 18 && !/[\]\n]/.test(head.slice(TAG.length));
  if (partialTag) return { reaction: null, text: '' };
  const match = raw.match(LEADING_TAG_RE);
  const reaction = match ? normalizeReaction(match[1]) : null;
  // A model that copied a history note (historyReply) doesn't get it shown.
  const text = (match ? raw.slice(match[0].length) : raw).replace(ANY_TAG_RE, '').replace(HISTORY_NOTE_RE, '');
  return { reaction, text };
}

// A past reply as the AI reads it in the chat history: the person's reaction,
// if any, rides along as a note on the reply it reacted to. It is never a
// message of its own, so it reaches the AI only with the next request's
// history, and doesn't start a turn.
export function historyReply(text, reaction) {
  const emoji = normalizeReaction(reaction);
  if (!emoji) return text;
  return `${text ? `${text}\n\n` : ''}[The user reacted to this reply with ${emoji}]`;
}

// Added to the system prompt of every conversational reply to a person's
// message (the build acknowledgement and Ask answers).
export const REACTION_NOTE = `

REACTION: Like a friend in a chat, you may react to the user's message with one emoji. Do it only when their message carries some feeling (thanks, praise, excitement, a joke, frustration, a milestone), not for an ordinary request. To react, begin your reply with the tag [react:EMOJI] using exactly one of ${REACTION_EMOJIS.join(' ')}, then write your reply as usual. The app shows the tag as a reaction on their message and removes it from your text. If you don't react, write no tag. Never mention the reaction in your text. A note like [The user reacted to this reply with ❤️] on an earlier reply is added by the app: it tells you how they felt about that reply, which you may take into account, but never write such a note yourself.`;

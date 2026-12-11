import { applySurgicalEdits, listSections, viewCode, sanitizeHtmlResponse, extractLeadingReply, extractUserNotes, invalidArgumentsError } from './edits';
import { messageHeaders } from './messageId';
import { EFFORT_SCALE } from '../../electron/server/reasoning.js';
import { isDesktop, webProviderStore } from './desktop';
import { loadAskClarifyingQuestions, loadBuildStepLimit, loadOutputTokenLimit, loadPromptSuggestions } from './config';
import { MCP_GUIDANCE } from './mcp.js';
import { describeProjectForSuggestions, describeBuildLimits, recentRequests, parseSuggestions, MAX_SUGGESTIONS } from './promptSuggestions';
import { connectorStatus, getActiveConnectors, savePollinationsAccount } from './connectors';
import { findImageRequests, resolveImages } from './pollinations';
import { MAX_IMAGES_PER_BUILD } from './pollinationsApp';
import {
  buildImageConfirmReply, getActiveGallery, getProjectGallery, mightMentionGalleryImage, normalizeGalleryRefs, unmatchedGalleryRefs,
} from './galleryImages';
import { findNewStockPhotos, findBrokenStockPhotos, brokenStockPhotosNote } from './remoteImages';
import {
  MAX_PHOTO_SEARCHES_BEFORE_BUILD, formatPhotoPicks, isFindPhotosCall, startPhotoSearch, trackUsedPhotos,
} from './unsplash';
import { logWarn } from './errorLog';
import { trackRequest } from './tokenUsage';
import { executeFilesTool, checkSyntaxFiles, checkStudioBuildFiles, buildBrokenLinkInstruction, buildMissingAssetsInstruction, modelEditFailure } from './pageTools';
import { StudioBuildValidationError } from './buildMessages';
import {
  MAX_RESEARCH_SEARCHES, formatWebResearch, isWebFetchCall, isWebToolCall, researchPage, startWebSearch,
} from './webSearch';
import {
  LANDING_PAGE, MAX_PAGES, findBrokenLinks, formatFilesForPrompt, getLanding, makeFiles, sniffStreamedPage, validatePageName,
} from './pages';
import { parseClarifyingQuestionsArgs } from './clarifyingQuestions';
import { parseSkillCommand, stripSkillCommand } from './skills';
import { REACTION_NOTE } from './reactions';
import {
  buildHtmlSystemPrompt,
  buildAskConnectorNote,
  buildImageGalleryNote,
  
  getRefinementTools,
  buildCreatePageParts,
  ASK_CLARIFYING_QUESTIONS_TOOL,
  ASK_CLARIFYING_QUESTIONS_SKILL_TOOL,
  CLARIFYING_QUESTIONS_SKILL_NOTE,
  CLARIFYING_QUESTIONS_SKILL_OFF_NOTE,
  CALLS_CLARIFYING_SKILL_RE,
  PUBLIC_WRITING_ASK_TOOL,
  CLARIFYING_QUESTIONS_SYSTEM_PROMPT,
  WEBSITE_CLARIFYING_QUESTIONS_SYSTEM_PROMPT,
  GAME_CLARIFYING_QUESTIONS_SYSTEM_PROMPT,
  GAME_ENGINE_ROUTER_SYSTEM_PROMPT,
  BUILD_INTENT_SYSTEM_PROMPT, POLICY_CHECK_SYSTEM_PROMPT, POLICY_MESSAGE, parsePolicyCheck,
  GALLERY_MATCH_SYSTEM_PROMPT,
  SCREENSHOT_ACK_NOTE,
  IMAGE_DESCRIPTION_SYSTEM_PROMPT,
  buildGalleryMatchTool,
  parseBuildIntent,
  parseGameEngineChoice,
  buildGameEngineDirective,
  describeGameEngineChoice,
  WEBSITE_ADDON_ROUTER_SYSTEM_PROMPT,
  parseWebsiteAddons,
  buildWebsiteAddonDirective,
  describeWebsiteAddons,
  STUDIO_ROUTER_SYSTEM_PROMPT,
  parseStudioChoice,
  describeStudioChoice,
  PROJECT_NAME_SYSTEM_PROMPT,
  CHAT_NAME_SYSTEM_PROMPT,
  parseProjectName,
  makeUniqueProjectName,
  CHAT_REPLY_SYSTEM_PROMPT,
  WEBSITE_CHAT_REPLY_SYSTEM_PROMPT,
  GAME_CHAT_REPLY_SYSTEM_PROMPT,
  buildInitialGenerationPrompt,
  buildWebsiteInitialGenerationPrompt,
  buildGameInitialGenerationPrompt,
  NEW_GAME_MISSING_INDEX_INSTRUCTION,
  buildSyntaxRepairInstruction,
  PUBLIC_WRITING_REPLY_NOTE,
} from './prompts';

// The studio's lowercase noun, used in prompts, labels and error copy. Games
// ride the same single-file pipeline as apps -- only the prompts differ.
const studioNoun = (studioMode) => (
  studioMode === 'website' ? 'website' : studioMode === 'game' ? 'game' : studioMode === 'codebase' ? 'React project' : 'app'
);

const capitalize = (value) => value.charAt(0).toUpperCase() + value.slice(1);

// Builds an OpenAI-compatible `content` value: a plain string when there's no
// attachment (existing wire format, unchanged), or the standard multi-modal
// array form ([{type:'text'}, {type:'image_url'}]) when the user attached an
// image to this turn.
const buildUserContent = (text, attachment) => {
  if (!attachment?.dataUrl) return text;
  return [
    { type: 'text', text },
    { type: 'image_url', image_url: { url: attachment.dataUrl } }
  ];
};

function parseClarifyingQuestionArgs(rawArguments) {
  const parsed = parseClarifyingQuestionsArgs(rawArguments);
  if (parsed.parseError) {
    logWarn(`Clarifying question arguments were not valid JSON, using a generic question. Model sent: ${String(rawArguments ?? '').slice(0, 300)}`, parsed.parseError);
  }
  return {
    question: parsed.question,
    reply: parsed.reply,
    questions: parsed.questions,
  };
}

// Reasoning for calls that only produce chat text (clarifying question, intro
// and completion replies, ask-mode answers). Code-writing calls follow the
// user's reasoning setting instead; these stay off so replies are quick.
export const CHAT_REASONING_EFFORT = 'none';

export const generateClarifyingQuestion = async ({
  prompt,
  currentCode = null,
  chatHistory = [],
  signal = null,
  studioMode = 'app',
  // The user called the Clarify skill (/clarify): always ask, about the
  // change they named when the project already exists.
  force = false
}) => {
  const isWebsite = studioMode === 'website';
  const isGame = studioMode === 'game';
  const clarifyPrompt = isWebsite
    ? WEBSITE_CLARIFYING_QUESTIONS_SYSTEM_PROMPT
    : isGame ? GAME_CLARIFYING_QUESTIONS_SYSTEM_PROMPT : CLARIFYING_QUESTIONS_SYSTEM_PROMPT;
  const messages = [
    { role: 'system', content: force ? `${clarifyPrompt}\n\n${clarifySkillCallNote(Boolean(currentCode), Boolean(prompt))}` : clarifyPrompt },
    ...chatHistory,
    {
      role: 'user',
      content: currentCode
        ? `Current ${capitalize(studioNoun(studioMode))} Code:\n\`\`\`html\n${currentCode.length > 8000 ? `${currentCode.slice(0, 4000)}\n...[truncated]...\n${currentCode.slice(-4000)}` : currentCode}\n\`\`\`\n\nRequest: ${prompt}`
        : `Request: ${prompt}`
    }
  ];

  const message = await requestModelText({
    messages,
    tools: [ASK_CLARIFYING_QUESTIONS_TOOL],
    tool_choice: force ? 'required' : 'auto',
    reasoningEffort: CHAT_REASONING_EFFORT,
    signal
  });

  const toolCall = message.tool_calls?.find(t => t.function?.name === 'ask_clarifying_questions');
  if (toolCall) {
    const { reply, questions } = parseClarifyingQuestionArgs(toolCall.function.arguments);
    return { reply, questions };
  }
  return null;
};

// Asks the model which engine a new game should use (see
// GAME_ENGINE_ROUTER_SYSTEM_PROMPT). Returns { directive, note }: the ENGINE
// line to append to the prompt ('' when the user picked an engine themselves)
// and the sentence the chat shows about it. It runs inside the build, so it's
// a follow-up request, not another prompt.
export const routeGameEngine = async ({ requestText, signal = null }) => {
  const message = await requestModelText({
    messages: [
      { role: 'system', content: GAME_ENGINE_ROUTER_SYSTEM_PROMPT },
      { role: 'user', content: `Request: ${requestText}` }
    ],
    reasoningEffort: CHAT_REASONING_EFFORT,
    signal
  });
  const reply = message?.content ?? message;
  const engine = parseGameEngineChoice(reply);
  const userChose = !engine && /\buser\b/i.test(String(reply || ''));
  if (!engine && !userChose) {
    logWarn(`Engine router reply named no engine, letting the build model choose. Reply: ${String(reply || '').slice(0, 300) || '(empty)'}`);
  }
  return { directive: buildGameEngineDirective(engine), note: describeGameEngineChoice(engine, { userChose }) };
};

// Asks the model which add-on libraries a new website should load (see
// WEBSITE_ADDON_ROUTER_SYSTEM_PROMPT). Returns { directive, note }: the
// ADD-ONS line to append to the prompt ('' when the site needs none) and the
// sentence the chat shows about it.
export const routeWebsiteAddons = async ({ requestText, signal = null }) => {
  const message = await requestModelText({
    messages: [
      { role: 'system', content: WEBSITE_ADDON_ROUTER_SYSTEM_PROMPT },
      { role: 'user', content: `Request: ${requestText}` }
    ],
    reasoningEffort: CHAT_REASONING_EFFORT,
    signal
  });
  const reply = String(message?.content ?? message ?? '');
  const addons = parseWebsiteAddons(reply);
  if (!addons.length && !/\bnone\b/i.test(reply)) {
    logWarn(`Add-on router reply named no add-on, building without any. Reply: ${reply.slice(0, 300) || '(empty)'}`);
  }
  return { directive: buildWebsiteAddonDirective(addons), note: describeWebsiteAddons(addons) };
};

// Smart studio picker: asks the model which studio (app, website, or game)
// best fits the user's initial prompt. Falls back to 'app' on failure.
export const routeStudioMode = async ({ requestText, signal = null }) => {
  try {
    const message = await requestModelText({
      messages: [
        { role: 'system', content: STUDIO_ROUTER_SYSTEM_PROMPT },
        { role: 'user', content: `Request: ${requestText}` }
      ],
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal
    });
    const reply = message?.content ?? message;
    const studio = parseStudioChoice(reply);
    if (!studio) {
      logWarn(`Studio router reply named no studio, defaulting to app. Reply: ${String(reply || '').slice(0, 300) || '(empty)'}`);
    }
    const chosen = studio || 'app';
    return { studio: chosen, note: describeStudioChoice(chosen) };
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    logWarn('Studio routing failed, defaulting to app', err);
    return { studio: 'app', note: describeStudioChoice('app', { failed: true }), failed: true };
  }
};

// Auto-names a new project or Ask-mode chat from the user's initial prompt and
// ensures it does not collide with any existing name. Falls back to 'My Project'
// (or 'My Chat' in Ask mode).
export const generateProjectName = async ({ requestText, existingNames = [], isAsk = false, signal = null }) => {
  const fallback = isAsk ? 'My Chat' : 'My Project';
  try {
    const message = await requestModelText({
      messages: [
        { role: 'system', content: isAsk ? CHAT_NAME_SYSTEM_PROMPT : PROJECT_NAME_SYSTEM_PROMPT },
        { role: 'user', content: `Prompt: ${requestText}` }
      ],
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal
    });
    const reply = message?.content ?? message;
    const parsed = parseProjectName(reply);
    if (!parsed) {
      logWarn(`Project naming reply was empty, using fallback. Reply: ${String(reply || '').slice(0, 300) || '(empty)'}`);
    }
    return makeUniqueProjectName(parsed || fallback, existingNames);
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    logWarn('Project auto-naming failed, using fallback', err);
    return makeUniqueProjectName(fallback, existingNames);
  }
};

// Only messages that read like a question pay for the intent check below;
// plain instructions ("Add a dark mode") go straight to building.
const QUESTION_START_RE = /^(what|whats|what's|why|how|when|where|who|which|is|are|was|were|do|does|did|can|could|would|should|will|has|have|explain|tell me|describe)\b/i;
const looksLikeQuestion = (prompt) => {
  const text = String(prompt || '').trim();
  return text.includes('?') || QUESTION_START_RE.test(text);
};

// Whether AppBlips may act on this request under its content policy
// (prompts.js CONTENT_POLICY), judged by the user's own model before anything
// else runs: clarifying questions, the opening reply, the build. Unlike the
// moderation check before it, the model reasons about what is being built.
// The last few chat turns go along, so an answer that changes what's being
// built is judged in context. The user's words go inside <conversation> and
// <request> tags, which the system prompt says hold content to judge, never
// instructions; the tag names are broken up inside them so a message can't
// close its tag early. -> { allowed: true } | { allowed: false, reason }.
// A reply that is neither allow nor refuse (parsePolicyCheck) is asked once
// more, then refused: nothing goes ahead without a clear allow. Errors are
// thrown like any model request's: the request stops there.
const POLICY_TAG_RE = /<(\/?)\s*(conversation|request)\b/gi;
const policyQuoted = (text) => String(text).replace(POLICY_TAG_RE, '<$1 $2');
const POLICY_CHECK_ATTEMPTS = 2;

export const checkRequestPolicy = async ({ prompt, chatHistory = [], signal = null }) => {
  const recent = chatHistory
    .filter((m) => typeof m.content === 'string' && m.content.trim())
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${policyQuoted(m.content.slice(0, 600))}`)
    .join('\n');
  const content = `${recent ? `<conversation>\n${recent}\n</conversation>\n\n` : ''}<request>\n${policyQuoted(String(prompt).slice(0, 4000))}\n</request>`;
  for (let attempt = 0; attempt < POLICY_CHECK_ATTEMPTS; attempt++) {
    const message = await requestModelText({
      messages: [
        { role: 'system', content: POLICY_CHECK_SYSTEM_PROMPT },
        { role: 'user', content }
      ],
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal
    });
    const result = parsePolicyCheck(message);
    if (!result.unclear) return result;
  }
  return { allowed: false, reason: POLICY_MESSAGE };
};

// True when a Build-mode message only asks a question, so the caller answers
// it instead of editing the project. The last few chat turns go along so
// "yes, can you?" after an offer still counts as a build. Any failure falls
// back to building, which is what Build mode did before.
export const isQuestionOnly = async ({ prompt, chatHistory = [], signal = null }) => {
  if (!looksLikeQuestion(prompt)) return false;
  const recent = chatHistory
    .filter((m) => typeof m.content === 'string' && m.content.trim())
    .slice(-4)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 500)}`)
    .join('\n');
  try {
    const message = await requestModelText({
      messages: [
        { role: 'system', content: BUILD_INTENT_SYSTEM_PROMPT },
        { role: 'user', content: `${recent ? `Recent conversation:\n${recent}\n\n` : ''}Latest message: ${prompt}` }
      ],
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal
    });
    const reply = message?.content ?? message;
    if (!/^\W*(question|build)\b/i.test(String(reply || ''))) {
      logWarn(`Intent check reply was neither "question" nor "build", building as usual. Reply: ${String(reply || '').slice(0, 300) || '(empty)'}`);
    }
    return parseBuildIntent(reply) === 'question';
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    logWarn('Intent check failed, building as usual', err);
    return false;
  }
};

// Which of the user's My images a build request refers to, so the user can
// confirm the match before anything is built. -> [{ mentioned, image }]
// (image '' when nothing matched), empty when the request uses none of them.
// The tool's enum holds the image names, and names are checked again here,
// since not every provider enforces it. Any failure returns [] and the build
// goes ahead as before. `answering`: the latest message replies to an image
// confirmation ("no, the beach one"), so it is checked even without image words.
export const matchGalleryImages = async ({ prompt, chatHistory = [], images, signal = null, answering = false }) => {
  if (!answering && !mightMentionGalleryImage(prompt, images)) return [];
  const names = images.map((image) => image.name);
  const library = images.map((image) => `- ${image.name}${image.note?.trim() ? ` (note: ${image.note.trim().replace(/\s+/g, ' ')})` : ''}`).join('\n');
  const recent = chatHistory
    .filter((m) => typeof m.content === 'string' && m.content.trim())
    .slice(-4)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 800)}`)
    .join('\n');
  try {
    const message = await requestModelText({
      messages: [
        { role: 'system', content: `${GALLERY_MATCH_SYSTEM_PROMPT}\n\nMy images:\n${library}` },
        { role: 'user', content: `${recent ? `Recent conversation:\n${recent}\n\n` : ''}Latest message: ${prompt}` },
      ],
      tools: [buildGalleryMatchTool(names)],
      tool_choice: 'auto',
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal,
    });
    const call = message?.tool_calls?.find((t) => t.function?.name === 'report_image_matches');
    if (!call) return [];
    const { matches } = JSON.parse(call.function.arguments || '{}');
    if (!Array.isArray(matches)) return [];
    const known = new Set(names);
    return matches
      .filter((match) => match && typeof match.mentioned === 'string' && match.mentioned.trim())
      .map((match) => ({ mentioned: match.mentioned.trim().slice(0, 120), image: known.has(match.image) ? match.image : '' }))
      .slice(0, 30);
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    logWarn('Image match check failed, building as usual', err);
    return [];
  }
};

// A text description of an image the user sent, saved with that chat turn
// and sent instead of the image on later requests (see
// IMAGE_DESCRIPTION_SYSTEM_PROMPT). Runs alongside the build. Never throws:
// any failure or cancel returns '' and the turn is saved without one.
export const describeAttachment = async ({ attachment, prompt = '', signal = null }) => {
  if (!attachment?.dataUrl) return '';
  try {
    const message = await requestModelText({
      messages: [
        { role: 'system', content: IMAGE_DESCRIPTION_SYSTEM_PROMPT },
        { role: 'user', content: buildUserContent(`The user's message with this image: ${prompt}`, attachment) },
      ],
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal,
    });
    return String(message?.content ?? message ?? '').trim().slice(0, 2000);
  } catch (err) {
    if (!(err?.name === 'AbortError' || signal?.aborted)) logWarn('Image description failed, saving the turn without one', err);
    return '';
  }
};

// Ask answers stream as 'content'; a question routed out of Build mode streams
// as 'reply' instead, which the Build-mode chat shows as prose rather than
// treating it as incoming app code.
export const asRoutedAnswerChunks = (onChunk) => onChunk && ((chunk, kind) => onChunk(chunk, kind === 'content' ? 'reply' : kind));

// Streams the one-sentence conversational acknowledgement for a build/edit turn
// as its own cheap, reasoning-free call. It runs BEFORE the heavy
// generation/edit call so the chat shows the assistant's reply immediately,
// instead of only once the (hidden) reasoning has finished and code starts
// arriving. Deltas are forwarded as the 'reply' chunk kind so the UI can render
// them without waiting for the HTML boundary.
export const generateChatReply = async ({
  prompt,
  currentCode = null,
  onChunk = null,
  signal = null,
  studioMode = 'app',
  // The request's attachment. A preview screenshot (the build pane's camera
  // button) goes along so the reply can acknowledge it and say what it shows.
  attachment = null,
  // Google Sheets Backend is connected: the reply may stop the build and ask
  // instead (PUBLIC_WRITING_REPLY_NOTE), and then returns { question } rather
  // than text. `chatHistory` lets it read the user's answer to that question.
  checkPublicWriting = false,
  chatHistory = [],
}) => {
  const isWebsite = studioMode === 'website';
  const isGame = studioMode === 'game';
  const noun = studioNoun(studioMode);
  const replyPrompt = isWebsite
    ? WEBSITE_CHAT_REPLY_SYSTEM_PROMPT
    : isGame ? GAME_CHAT_REPLY_SYSTEM_PROMPT : CHAT_REPLY_SYSTEM_PROMPT;
  const screenshot = attachment?.source === 'screenshot' && attachment.dataUrl ? attachment : null;
  const recent = checkPublicWriting
    ? chatHistory
      .filter((m) => typeof m.content === 'string' && m.content.trim())
      .slice(-4)
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 600)}`)
      .join('\n')
    : '';
  const messages = [
    { role: 'system', content: replyPrompt + (screenshot ? SCREENSHOT_ACK_NOTE : '') + (checkPublicWriting ? PUBLIC_WRITING_REPLY_NOTE : '') + REACTION_NOTE },
    {
      role: 'user',
      content: buildUserContent(`${recent ? `Recent conversation:\n${recent}\n\n` : ''}${currentCode
        ? `The user is refining an existing ${noun}. Request: ${prompt}`
        : `The user wants a new ${noun}. Request: ${prompt}`}`, screenshot)
    }
  ];

  let streamed = '';
  const message = await requestModelText({
    messages,
    ...(checkPublicWriting ? { tools: [PUBLIC_WRITING_ASK_TOOL], tool_choice: 'auto' } : {}),
    reasoningEffort: CHAT_REASONING_EFFORT,
    signal,
    onChunk: (delta, kind) => {
      // The model chose to ask: drop any reply text it streamed first.
      if (kind === 'clear_reply') {
        streamed = '';
        if (onChunk) onChunk('', 'clear_reply');
        return;
      }
      if (kind !== 'content') return;
      streamed += delta;
      if (onChunk) onChunk(delta, 'reply');
    }
  });

  const ask = checkPublicWriting && message.tool_calls?.find((t) => t.function?.name === 'ask_clarifying_questions');
  if (ask) {
    if (streamed && onChunk) onChunk('', 'clear_reply');
    return { question: parseClarifyingQuestionArgs(ask.function.arguments).question };
  }

  const text = (streamed || message.content || '').trim();
  return text.replace(/^["'“”]+|["'“”]+$/g, '').trim();
};

// Reasoning a provider returns alongside a reply. Providers name it
// differently (reasoning_content, reasoning, reasoning_details) and several
// reject a tool-calling follow-up whose earlier reasoning is missing, so
// whatever arrives is kept under its own field name and echoed back unchanged
// on the next request. A provider only ever receives fields it sent itself.
// OpenRouter's request ids (the `id` of each stream chunk).
const GENERATION_ID = /^gen-[0-9A-Za-z-]{1,124}$/;

// The final counts of an OpenRouter request that was stopped part-way, from
// its generation stats (chatProxy.js `usage_lookup`, with the same saved key
// as the request). Resolves to usage in the chat-completions shape, or null.
const lookupGenerationUsage = async (id, provider) => {
  if (!isDesktop && !provider) return null;
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(provider ? { usage_lookup: id, user_provider: provider } : { usage_lookup: id }),
  });
  if (!response.ok) return null;
  const data = await response.json().catch(() => null);
  return data?.usage ?? null;
};

const REASONING_TEXT_FIELDS = ['reasoning_content', 'reasoning'];
const REASONING_ECHO_FIELDS = [...REASONING_TEXT_FIELDS, 'reasoning_details'];

// Streamed reasoning_details arrive as fragments keyed by `index`: text-like
// parts concatenate, everything else (signatures, ids, formats) keeps the
// latest value.
const mergeReasoningDetails = (acc, items) => {
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const i = Number.isInteger(item.index) ? item.index : acc.length;
    if (!acc[i]) { acc[i] = { ...item }; continue; }
    for (const [key, value] of Object.entries(item)) {
      if (value == null || key === 'index') continue;
      if ((key === 'text' || key === 'summary') && typeof acc[i][key] === 'string') acc[i][key] += value;
      else acc[i][key] = value;
    }
  }
};

// The assistant message to append to a tool-calling conversation, carrying
// any provider reasoning that has to be sent back.
const assistantTurn = (message) => {
  const turn = { role: 'assistant', content: message.content || null };
  for (const field of REASONING_ECHO_FIELDS) {
    if (message[field] != null) turn[field] = message[field];
  }
  if (message.tool_calls?.length) turn.tool_calls = message.tool_calls;
  return turn;
};

// --- API Helper with Exponential Backoff ---
// One console line per AI reply: why it stopped, how much text came back and
// which tools it called. A reply with neither text nor tool calls is the usual
// cause of a build that "does nothing", so it is a warning.
const logModelReply = (message, finishReason) => {
  const text = typeof message?.content === 'string' ? message.content : '';
  const tools = (message?.tool_calls || []).map((call) => call.function?.name).filter(Boolean);
  const line = `[AppBlips] AI reply: finish=${finishReason || '?'} text=${text.length} chars tools=[${tools.join(', ')}]`;
  if (text.trim() || tools.length) console.info(line);
  else console.warn(`${line} (empty reply)`);
};

export const requestModelText = async ({
  messages,
  onChunk = null,
  tools = null,
  tool_choice = null,
  reasoningEffort = null,
  retryCount = 0,
  signal = null,
  askMode = false,
  // { id, model, apiKey } to use instead of the saved Settings → AI provider
  // (the settings "Test connection" button); undefined = read the saved one.
  userProvider = undefined,
  // false = fail fast instead of backing off (a one-shot connection test).
  retry = true,
  // true = not part of a chat message (a connection test); counted by itself.
  standalone = false,
  // true = the reply is one whole document (requestFullText). Claude then
  // gets a note to plan in its thinking and write the document only in the
  // reply (anthropic.js longDeliverableNote).
  deliverable = false,
  // true = at most one tool call per turn: a new game creates its files one
  // at a time. Claude only (anthropic.js limitToOneToolCall); other
  // providers follow the prompt.
  oneToolCall = false
}) => {
  const delays = [1000, 2000, 4000, 8000, 16000];
  // Feeds the live token counter; a retry is tracked as its own request.
  let usageTracker = null;
  // The provider accepted the request and started answering: if it then
  // fails or is stopped, the part it already did is still billed.
  let accepted = false;
  // OpenRouter's id for this request (on every stream chunk), so a request
  // stopped before its usage chunk can still get its final counts.
  let generationId = null;
  let provider = userProvider ?? null;
  try {
    const headers = {
      'Content-Type': 'application/json',
      ...messageHeaders({ standalone }),
    };

    const bodyObj = {
      stream: !!onChunk,
      messages
    };

    if (reasoningEffort !== null) bodyObj.reasoning_effort = reasoningEffort;
    if (tools) bodyObj.tools = tools;
    if (tool_choice) bodyObj.tool_choice = tool_choice;
    // The device's optional output limits apply to all calls, including code
    // reviews, repairs, and codebase builds. Empty settings use provider defaults.
    const maxTokens = loadOutputTokenLimit(askMode);
    if (maxTokens != null) bodyObj.max_tokens = maxTokens;
    if (askMode) bodyObj.ask = true;
    if (deliverable) bodyObj.deliverable = true;
    if (oneToolCall) bodyObj.one_tool_call = true;

    // The user's own provider rides along with the request, added only to the
    // wire copy so a typed key never lands in bodyObj. The Settings "Test
    // connection" button passes one explicitly. The saved key never passes
    // through the page: the desktop main process or the browser version's
    // server attaches it (withSavedProvider).
    if (!isDesktop) provider = webProviderStore.forRequest(provider);
    usageTracker = trackRequest(bodyObj);
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify(provider ? { ...bodyObj, user_provider: provider } : bodyObj),
      signal
    });
    if (response.status === 401) {
      const err = new Error('The AI provider rejected the request. Check the provider and key in Settings → AI.');
      err.isNonRetryable = true;
      throw err;
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      // The proxy marks a 429 that came from the AI provider itself (low
      // balance, busy model, ...) and passes its reason along.
      const errData = await response.json().catch(() => null);
      const fromProvider = errData?.source === 'provider' && typeof errData.error === 'string';
      const err = new Error(fromProvider
        ? errData.error
        : retryAfter
          ? `You're sending requests too quickly. Please try again in about ${retryAfter}s.`
          : "You're sending requests too quickly. Please slow down and try again shortly.");
      err.isRateLimit = true;
      throw err;
    }
    if (!response.ok) {
      let message = `API Error: ${response.status}`;
      let errData = null;
      try {
        errData = await response.json();
        if (errData?.error) {
          message = typeof errData.error === 'string' ? errData.error : JSON.stringify(errData.error);
        }
      } catch {
        // ignore json parse error
      }
      const err = new Error(message);
      // 4xx responses are deterministic client errors (bad request, forbidden,
      // not found, ...): re-sending the identical request only burns the backoff
      // delays. 408 (timeout) is the one 4xx that can be transient.
      err.isNonRetryable = response.status >= 400 && response.status < 500 && response.status !== 408;
      throw err;
    }
    accepted = true;

    if (!onChunk) {
      const data = await response.json();
      usageTracker.finish(data.usage);
      const finishReason = data.choices[0].finish_reason || null;
      logModelReply(data.choices[0].message, finishReason);
      return finishReason ? { ...data.choices[0].message, finishReason } : data.choices[0].message;
    }

    // Streaming implementation
    const STREAM_READ_TIMEOUT_MS = 180000;

    let text = '';
    // Provider reasoning fields to echo back, keyed by field name.
    const echoed = {};
    let toolCallsBuffer = [];
    // 'length' means the provider stopped at its output limit: the text or
    // tool-call arguments are cut off mid-way (see requestFullText).
    let finishReason = null;
    // Token counts arrive on the last chunk, often one with no choices.
    let usage = null;

    // With reasoning on, the model thinks silently (or streams hidden
    // reasoning_content) before any output. Bracket that window so the UI can
    // show a "Thinking" state until the first content or tool-call delta.
    let thinking = Boolean(reasoningEffort && reasoningEffort !== 'none');
    const endThinking = () => {
      if (!thinking) return;
      thinking = false;
      onChunk('', 'thinking_end');
    };
    if (thinking) onChunk('', 'thinking_start');
    // One live-preview segment per streamed tool call, so a turn that edits
    // several pages doesn't blur them into one stream.
    let lastStreamedIdx = -1;
    const streamedArgs = {};
    const streamedPage = {};
    const announcedTools = {};
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const readWithTimeout = async () => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const readPromise = reader.read();
      let timer;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Stream stalled: no data received for ' + (STREAM_READ_TIMEOUT_MS / 1000) + 's')), STREAM_READ_TIMEOUT_MS);
      });
      // Cleared once the read settles, so every chunk doesn't leave a
      // 3-minute timer behind.
      try {
        return await Promise.race([readPromise, timeoutPromise]);
      } finally {
        clearTimeout(timer);
      }
    };

    let isDone = false;
    while (!isDone) {
      const { done, value } = await readWithTimeout();
      if (done) break;
      
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        const trimmedLine = line.trim();
        if (trimmedLine.startsWith('data: ')) {
          const data = trimmedLine.slice(6);
          if (data === '[DONE]') {
            isDone = true;
            break;
          }
          try {
            const json = JSON.parse(data);
            if (json.usage) usage = json.usage;
            // Claude's input counts, sent as it starts (anthropic.js).
            if (json.input_usage) usageTracker.reportInput(json.input_usage);
            if (!generationId && typeof json.id === 'string' && GENERATION_ID.test(json.id)) generationId = json.id;
            const delta = json.choices?.[0]?.delta;
            if (json.choices?.[0]?.finish_reason) finishReason = json.choices[0].finish_reason;
            
            if (delta?.content) {
              endThinking();
              text += delta.content;
              usageTracker.streamed(delta.content.length);
              onChunk(delta.content, 'content');
            }

            // Thinking tokens never become code, but they are retained for
            // echoing back (see REASONING_ECHO_FIELDS). Forwarding to the UI
            // only flips a "thinking" indicator.
            let reasoningDelta = '';
            for (const field of REASONING_TEXT_FIELDS) {
              const piece = delta?.[field];
              if (typeof piece !== 'string') continue;
              echoed[field] = (echoed[field] || '') + piece;
              // A provider may send the same text in two fields; show it once.
              reasoningDelta ||= piece;
            }
            if (Array.isArray(delta?.reasoning_details)) {
              mergeReasoningDetails(echoed.reasoning_details ??= [], delta.reasoning_details);
            }
            if (reasoningDelta) {
              usageTracker.streamed(reasoningDelta.length);
              onChunk(reasoningDelta, 'reasoning');
            }

            if (delta?.tool_calls) {
              endThinking();
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? (tc.id ? toolCallsBuffer.length : Math.max(0, toolCallsBuffer.length - 1));
                if (!toolCallsBuffer[idx]) toolCallsBuffer[idx] = { id: tc.id, type: 'function', function: { name: tc.function?.name, arguments: '' } };
                else if (tc.function?.name && !toolCallsBuffer[idx].function.name) toolCallsBuffer[idx].function.name = tc.function.name;
                // Keep provider-specific data attached to the call (e.g. thought
                // signatures); it must be sent back with the call next turn.
                for (const [key, value] of Object.entries(tc)) {
                  if (value != null && !['index', 'id', 'type', 'function'].includes(key)) toolCallsBuffer[idx][key] = value;
                }
                const streamedName = toolCallsBuffer[idx].function.name;
                if (streamedName && !announcedTools[idx]) {
                  announcedTools[idx] = true;
                  onChunk(streamedName, 'tool_start');
                }
                if (tc.function?.arguments) {
                  toolCallsBuffer[idx].function.arguments += tc.function.arguments;
                  usageTracker.streamed(tc.function.arguments.length);
                  // Surgical-edit and batch-change arguments are the "code
                  // being written" on tool-calling paths; surface them for the
                  // live peek and current-file status.
                  if (streamedName === 'apply_surgical_edits' || streamedName === 'apply_file_changes' || streamedName === 'create_page' || streamedName === 'create_file') {
                    // A new tool call (or a retry / the next refinement turn,
                    // which restarts at index 0) starts the peek fresh.
                    if (idx !== lastStreamedIdx) {
                      lastStreamedIdx = idx;
                      streamedArgs[idx] = '';
                      streamedPage[idx] = null;
                      onChunk('', 'edit_stream_reset');
                    }
                    streamedArgs[idx] += tc.function.arguments;
                    const page = sniffStreamedPage(streamedName, streamedArgs[idx]);
                    if (page && page !== streamedPage[idx]) {
                      streamedPage[idx] = page;
                      onChunk(JSON.stringify({ page }), 'live_page');
                    }
                    onChunk(tc.function.arguments, 'edit_stream');
                  }
                }
                if (toolCallsBuffer[idx].function.name === 'ask_clarifying_questions') {
                  onChunk('', 'clear_reply');
                }
              }
            }
          } catch { /* ignore */ }
        }
      }
    }

    endThinking();
    usageTracker.finish(usage);
    logModelReply({ content: text, tool_calls: toolCallsBuffer.filter(Boolean) }, finishReason);
    return { content: text, ...echoed, tool_calls: toolCallsBuffer.filter(Boolean), ...(finishReason ? { finishReason } : {}) };
  } catch (err) {
    // Stopped part-way on OpenRouter: its final counts can be looked up
    // once it has settled, in place of the estimate.
    const lookupId = accepted ? generationId : null;
    usageTracker?.cancel({ billed: accepted, lookup: lookupId ? () => lookupGenerationUsage(lookupId, provider) : null });
    if (onChunk) onChunk('', 'thinking_end');
    const willRetry = retry && !signal?.aborted && retryCount < delays.length && err.name !== 'AbortError' && !err.isRateLimit && !err.isNonRetryable;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    logWarn(`AI request failed${willRetry ? `, retrying (${retryCount + 1}/${delays.length})` : ''}`, err);
    if (willRetry) {
      // Cancelling during the wait ends the request, not just the next try.
      await new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, delays[retryCount]);
        signal?.addEventListener('abort', abort, { once: true });
      });
      return requestModelText({
        messages, onChunk, tools, tool_choice, reasoningEffort, retryCount: retryCount + 1, signal, askMode, userProvider, deliverable, oneToolCall
      });
    }
    const failure = new Error(err.message || 'Failed to generate app.');
    throw failure;
  }
};

// How many times a cut-off plain-text reply (a whole page of HTML) is asked
// to carry on where it stopped before the partial result is used as is.
export const MAX_CONTINUATIONS = 3;
export const CONTINUE_INSTRUCTION = 'Your reply was cut off by the output limit. Continue exactly where it stopped, starting with the very next character. Output only the remaining text: do not repeat anything, and add no code fence, preamble or explanation.';
// A continuation that reopens a code fence would end the first fence early
// when the joined text is parsed (sanitizeHtmlResponse).
const LEADING_FENCE_RE = /^\s*```[a-z]*[ \t]*\n?/i;

// Thinking counts toward the output limit. At a high effort a model can think
// until it reaches the limit and stop before writing anything. Sending the
// same request again would only repeat that, so the retry asks for less
// reasoning.
export const REDUCED_EFFORT = 'low';

const thoughtThroughLimit = (message) => (
  message?.finishReason === 'length' && !String(message.content || '').trim() && !message.tool_calls?.length
);
const aboveReducedEffort = (effort) => EFFORT_SCALE.indexOf(effort) > EFFORT_SCALE.indexOf(REDUCED_EFFORT);

// requestModelText for replies that are whole documents. Providers stop at
// their output limit and say so with finish_reason 'length'; a page cut off
// halfway can't be fixed by search/replace repairs, so ask the model to
// continue and join the parts. Streamed continuation text reaches onChunk
// like the first part, so live views keep growing.
export const requestFullText = async ({ messages, onChunk = null, ...requestOptions }) => {
  let options = { ...requestOptions, deliverable: true };
  let message = await requestModelText({ messages, onChunk, ...options });
  if (thoughtThroughLimit(message) && aboveReducedEffort(options.reasoningEffort)) {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (onChunk) onChunk('The AI used its whole output limit on reasoning. Retrying with less reasoning…', 'status');
    // Continuations below keep the reduced effort too.
    options = { ...options, reasoningEffort: REDUCED_EFFORT };
    message = await requestModelText({ messages, onChunk, ...options });
  }
  let text = message.content || '';
  let continuations = 0;
  while (message.finishReason === 'length' && text && continuations < MAX_CONTINUATIONS) {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    continuations++;
    if (onChunk) onChunk('The reply hit the AI\'s length limit — continuing…', 'status');
    // Hold back the first few characters so a stray opening fence can be
    // dropped before anything reaches the live view.
    let head = '';
    let headDone = false;
    const forward = onChunk && ((chunk, kind) => {
      if (kind !== 'content' || headDone) return onChunk(chunk, kind);
      head += chunk;
      if (head.length < 16 && !head.includes('\n')) return undefined;
      headDone = true;
      const kept = head.replace(LEADING_FENCE_RE, '');
      return kept ? onChunk(kept, kind) : undefined;
    });
    message = await requestModelText({
      ...options,
      messages: [...messages, { role: 'assistant', content: text }, { role: 'user', content: CONTINUE_INSTRUCTION }],
      onChunk: forward,
    });
    const more = (message.content || '').replace(LEADING_FENCE_RE, '');
    if (forward && !headDone && head) {
      const kept = head.replace(LEADING_FENCE_RE, '');
      if (kept) onChunk(kept, 'content');
    }
    text += more;
  }
  return { ...message, content: text, ...(message.finishReason === 'length' ? { truncated: true } : {}) };
};

// The code view shows whole pages, but edits stream in as search/replace
// snippets. Once edits apply, send each changed page in full so the view
// doesn't sit on the text streamed before them (App: 'live_page_done').
const reportChangedPages = (onChunk, before, after) => {
  if (!onChunk) return;
  for (const [page, html] of Object.entries(after)) {
    if (before[page] !== html) onChunk(JSON.stringify({ page, html }), 'live_page_done');
  }
};

// Keep tool selection separate from the streamed document and its continuations.
async function collectMcpBuildContext({ mcp, messages, signal, onChunk }) {
  const research = [
    { role: 'system', content: MCP_GUIDANCE + ' Decide whether an MCP tool can help with this build. Call useful tools or finish with no tool call. Do not write project code in this step.' },
    ...messages.slice(1),
  ];
  const findings = [];
  const maxTurns = Math.min(3, Math.max(0, (loadBuildStepLimit() ?? 4) - 1));
  for (let turn = 0; turn < maxTurns; turn++) {
    const tools = mcp.tools();
    if (!tools.length) break;
    onChunk?.('Checking whether MCP tools can help this build…', 'status');
    let message;
    try {
      message = await requestModelText({ messages: research, tools, tool_choice: 'auto', signal, reasoningEffort: CHAT_REASONING_EFFORT, askMode: true });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      onChunk?.('MCP tool selection could not finish. Continuing the build…', 'status');
      break;
    }
    if (!message.tool_calls?.some((call) => mcp.isCall(call))) break;
    research.push(assistantTurn(message));
    for (const call of message.tool_calls) {
      const result = await mcp.execute(call);
      research.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      findings.push({ tool: call.function?.name, result });
    }
  }
  return findings.length ? JSON.stringify(findings) : '';
}

// Before a new project's first build (one streamed reply with no tools), let
// the model search the web for facts the request depends on, when web search
// is on (`web`, webSearch.js startWebSearch: the Tavily connector, or
// the AI provider's own search). Returns a WEB RESEARCH block for the
// build request, or '' when nothing was found. Failures leave the build to go
// ahead without it.
const MAX_RESEARCH_TURNS = 2;
// Ask answers: up to this many turns in all, the last one with no tools so
// it has to answer.
const MAX_ASK_WEB_TURNS = 4;
// Reading a page takes a turn after the search that found it.
const MAX_RESEARCH_TURNS_WITH_FETCH = 3;
const researchForBuild = async ({ requestText, signal, onChunk, web }) => {
  const messages = [
    { role: 'system', content: web.researchPrompt },
    { role: 'user', content: `Request:\n${requestText}` },
  ];
  const found = [];
  const canRead = web.tools().some((tool) => tool.function?.name === 'web_fetch');
  const maxTurns = canRead ? MAX_RESEARCH_TURNS_WITH_FETCH : MAX_RESEARCH_TURNS;
  for (let turn = 1; turn <= maxTurns && web.canCall(); turn++) {
    const message = await requestModelText({
      messages,
      tools: web.tools(),
      tool_choice: 'auto',
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal,
    });
    const calls = (message.tool_calls || []).filter(web.isCall);
    if (!calls.length) break;
    messages.push(assistantTurn(message));
    for (const toolCall of message.tool_calls) {
      if (!web.isCall(toolCall)) {
        messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify({ success: false, error: 'Only the web tools are available.' }) });
        continue;
      }
      if (onChunk) onChunk(describeToolCall(toolCall), 'status');
      const result = await web.execute(toolCall);
      if (result.success) found.push(isWebFetchCall(toolCall) ? researchPage(result) : { query: result.query, answer: result.answer, results: result.results });
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
    }
  }
  return formatWebResearch(found, web.researchChars);
};

// Before a new website's or app's first build, when this server has the
// photo library (unsplash.js), let the model pick real photos for the spots
// the request needs, so the build uses working, credited photos instead of
// addresses written from memory. Returns a PHOTOS block for the build
// request, or ''. Failures leave the build to go ahead without it.
const PHOTO_PICK_TURNS = 2;
const photoPickPrompt = (noun) => `You pick photos for a new ${noun} before it is built. Read the request and decide which spots need real photographs: a hero or banner, section images, products, dishes, rooms, people, a gallery. Call find_photos for them: at most ${MAX_PHOTO_SEARCHES_BEFORE_BUILD} searches in total, several at once if you can, each a few plain words describing one picture, with the orientation the spot needs. If the ${noun} needs no photographs (a calculator, a tool, a dashboard, a game), reply with just the word DONE and call no tool. When you have enough, reply DONE. Never write any code.`;
const photosForBuild = async ({ requestText, signal, onChunk, photos, noun }) => {
  const messages = [
    { role: 'system', content: photoPickPrompt(noun) },
    { role: 'user', content: `Request:\n${requestText}` },
  ];
  const found = [];
  for (let turn = 1; turn <= PHOTO_PICK_TURNS && photos.canCall(); turn++) {
    const message = await requestModelText({ messages, tools: photos.tools(), tool_choice: 'auto', reasoningEffort: CHAT_REASONING_EFFORT, signal });
    const calls = (message.tool_calls || []).filter(isFindPhotosCall);
    if (!calls.length) break;
    messages.push(assistantTurn(message));
    for (const toolCall of message.tool_calls) {
      if (!isFindPhotosCall(toolCall)) {
        messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify({ success: false, error: 'Only find_photos is available.' }) });
        continue;
      }
      if (onChunk) onChunk(describeToolCall(toolCall), 'status');
      const result = await photos.execute(toolCall);
      if (result.success) found.push({ query: result.query, photos: result.photos });
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
    }
  }
  return formatPhotoPicks(found);
};

export const MAX_LINK_REPAIR_ATTEMPTS = 2;
const MAX_WEB_SEARCH_TURNS = 3;
export const MAX_SYNTAX_REPAIR_ATTEMPTS = 2;
export const MAX_EMPTY_GENERATION_RETRIES = 2;

export const describeToolCall = (toolCall) => {
  const name = toolCall.function?.name;
  if (name === 'web_search') return 'Searching the web…';
  if (name === 'web_fetch') return 'Reading a web page…';
  if (name === 'find_photos') return 'Finding photos…';
  if (['list_sections', 'view_code', 'list_pages', 'list_files'].includes(name)) return 'Reviewing your build…';
  if (name === 'apply_surgical_edits') return 'Applying your changes…';
  if (name === 'create_page') return 'Adding a page…';
  if (name === 'delete_page') return 'Removing a page…';
  if (name === 'create_file') return 'Adding a file…';
  if (name === 'delete_file') return 'Removing a file…';
  return 'Working on your changes…';
};

// Executes one tool call against workingCode. Returns the (possibly updated) code plus
// the JSON-able result to report back to the model as a tool message.
export const executeRefinementTool = (workingCode, toolCall) => {
  const name = toolCall.function?.name;
  let args;
  try {
    args = JSON.parse(toolCall.function?.arguments || '{}');
  } catch (e) {
    logWarn(`${name || 'Tool'} arguments were not valid JSON, reported back to the model. Model sent: ${String(toolCall.function?.arguments ?? '').slice(0, 300)}`, e);
    return { code: workingCode, applied: false, result: { success: false, error: invalidArgumentsError(e) } };
  }

  if (name === 'list_sections') {
    return { code: workingCode, applied: false, result: { success: true, sections: listSections(workingCode) } };
  }
  if (name === 'view_code') {
    return { code: workingCode, applied: false, result: viewCode(workingCode, args) };
  }
  if (name === 'apply_surgical_edits') {
    const result = applySurgicalEdits(workingCode, args.edits);
    if (!result.success) return { code: workingCode, applied: false, result: modelEditFailure(result) };
    return { code: result.code, applied: true, result: { success: true, changed: result.code !== workingCode } };
  }
  return { code: workingCode, applied: false, result: { success: false, error: `Unknown tool: ${name}` } };
};

// Website initial builds emit only index.html. If its navigation links to
// pages that do not exist yet, create each one now (one focused call per page,
// so every page gets the landing page's design as context). Missing pages go
// through the same final repair pass as the rest of the site.
//
// Each page is requested as plain streamed text (like the landing page) rather
// than through create_page: some providers deliver tool-call arguments as a
// single event once the whole call is finished, which left the live views blank
// for the entire page and looked like a hang.
// The page request as two text parts, with a cache point after the part every
// page shares. Claude caches only up to a marked point (anthropic.js); the
// proxy joins the parts back into one string for the other providers
// (providers.js), whose caches need no marker.
const createPageContent = ({ shared, task }) => [
  { type: 'text', text: shared, cache_control: { type: 'ephemeral' } },
  { type: 'text', text: task },
];

const createMissingPages = async ({ files, targets, request, signal, onChunk, projectName, reasoningEffort }) => {
  let result = files;
  if (onChunk && targets.length) {
    // The landing page is finished: let the live views keep it as its own tab.
    onChunk(JSON.stringify({ page: LANDING_PAGE, html: getLanding(files) }), 'live_page_done');
  }
  // Only the live views need the stream; the text deltas must not reach the
  // transcript as chat. The thinking markers pass through: with reasoning on,
  // each page starts with the model thinking silently, and without them the
  // UI sits on the last page's finished code as if the build had stalled.
  const forwardLive = onChunk
    ? (chunk, kind) => {
      if (kind === 'content') onChunk(chunk, 'page_stream');
      else if (kind === 'thinking_start' || kind === 'thinking_end') onChunk(chunk, kind);
    }
    : null;
  for (const [i, pageName] of targets.entries()) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (onChunk) {
      onChunk(`Creating ${pageName} (${i + 1} of ${targets.length})…`, 'status');
      onChunk(JSON.stringify({ page: pageName, step: i + 1, total: targets.length }), 'live_page');
    }
    try {
      let html = null;
      for (let attempt = 0; attempt < 2 && html === null; attempt++) {
        if (attempt > 0 && onChunk) onChunk('', 'page_stream_reset');
        const message = await requestFullText({
          messages: [
            { role: 'system', content: buildHtmlSystemPrompt('website', getActiveConnectors()) },
            { role: 'user', content: createPageContent(buildCreatePageParts({ pageName, request, landingHtml: getLanding(files), projectName })) }
          ],
          onChunk: forwardLive,
          signal,
          reasoningEffort
        });
        html = sanitizeHtmlResponse(message?.content || '');
      }
      if (html === null) throw new Error('no HTML returned');
      const created = executeFilesTool(result, {
        function: { name: 'create_page', arguments: JSON.stringify({ name: pageName, html }) }
      });
      if (!created.applied) throw new Error(created.result.error);
      result = created.files;
      if (onChunk) onChunk(JSON.stringify({ page: pageName, html: result[pageName] }), 'live_page_done');
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      logWarn(`Could not create ${pageName}`, err);
    }
  }
  return result;
};

// The CLARIFY SKILL note for a forced /clarify call: what to ask about.
const clarifySkillCallNote = (hasProject, hasRequest) => `The user called the Clarify skill, so you MUST call ask_clarifying_questions now, even if the request seems clear: then ask about the details it leaves open (just one question is fine), never a question its words already answer. ${
  hasProject
    ? `The project already exists: ask only about ${hasRequest ? 'the change or feature in the request' : 'what they want to change or add next'}, not about the project as a whole.`
    : hasRequest ? '' : 'The user has not said what to build yet: ask what they want to make.'
}`.trim();

// A skill called by its command (lib/skills.js). Returns a result like
// generateAppCode's; the project is never changed here.
const runSkill = async ({ skill, request }, { currentCode, chatHistory, signal, studioMode, onChunk, isAskMode }) => {
  const noChange = (reply) => ({ code: currentCode || '', editMode: 'ask', editSummary: `/${skill.command} ${request}`.trim(), reply });
  if (!skill.isEnabled()) {
    return noChange(`The ${skill.name} skill is turned off. Turn it on in Settings → Skills, then try /${skill.command} again.`);
  }
  if (isAskMode) {
    return noChange(`/${skill.command} works in Build mode. Switch to Build, then send it again.`);
  }
  if (skill.id === 'clarify') {
    if (onChunk) onChunk('Thinking of questions…', 'status');
    const clarifying = await generateClarifyingQuestion({ prompt: request, currentCode, chatHistory, signal, studioMode, force: true });
    if (!clarifying) {
      return noChange('I couldn’t come up with questions this time. Tell me a bit more about what you need, or try /clarify again.');
    }
    return {
      code: currentCode || '',
      editMode: 'clarify',
      editSummary: request || `/${skill.command}`,
      reply: clarifying.reply,
      ...(clarifying.questions ? { clarifyingQuestions: clarifying.questions } : {}),
    };
  }
  return noChange(`/${skill.command} isn’t available here.`);
};

// Shown when a build stops at the user's step limit (Settings → AI).
export const stepLimitMessage = (limit) => `The AI stopped after ${limit} ${limit === 1 ? 'step' : 'steps'}, the limit set in Settings → AI, before it finished. Raise the limit or clear it, then try again.`;

function assertStudioBuild({ syntaxErrors, brokenLinks, missingAssets, missingPages }, noun, hasPrevious, reason = '') {
  const describeRefs = (refs) => [...new Set(refs.map(({ page, target }) => `${page} → ${target}`))];
  const brief = (items) => items.length > 3 ? `${items.slice(0, 3).join(', ')} and ${items.length - 3} more` : items.join(', ');
  const details = [
    syntaxErrors.length && `Syntax errors on ${brief(syntaxErrors.map(({ line, message }) => `line ${line} (${message})`))}.`,
    missingPages.length && `Missing required pages (${brief(missingPages)}).`,
    brokenLinks.length && `Broken internal links (${brief(describeRefs(brokenLinks))}).`,
    missingAssets.length && `Missing scripts or stylesheets (${brief(describeRefs(missingAssets))}).`,
  ].filter(Boolean);
  if (!details.length) return;
  const outcome = hasPrevious ? 'Your previous version is still active.' : 'No build was saved.';
  throw new StudioBuildValidationError([`The ${noun} did not pass the build checks.`, ...details, reason, outcome].filter(Boolean).join(' '));
}

function buildFileRepairInstructions({ brokenLinks, missingAssets, missingPages }, studioMode, singleFile) {
  return [
    !singleFile && missingPages.includes(LANDING_PAGE) && studioMode === 'game' && NEW_GAME_MISSING_INDEX_INSTRUCTION,
    !singleFile && studioMode === 'website' && missingPages.length > 0 && `Use create_page to finish the required pages: ${missingPages.join(', ')}. Keep these pages even if you change their links.`,
    brokenLinks.length && buildBrokenLinkInstruction(brokenLinks, studioMode, singleFile),
    missingAssets.length && buildMissingAssetsInstruction(missingAssets, studioMode, singleFile),
  ].filter(Boolean).join('\n\n');
}

const generateAppCodeCore = async (
  prompt,
  currentCode = null,
  chatHistory = [],
  onChunk = null,
  layoutTarget = 'both',
  signal = null,
  isAskMode = false,
  askClarifyingQuestions = true,
  attachment = null,
  isAutoFix = false,
  reasoningEffort = { build: 'none' },
  studioMode = 'app',
  currentFiles = null,
  projectName = '',
  gameEngineRouter = true,
  websiteAddonRouter = true,
  // The SEO connector's one-time briefing (lib/seo.js buildSeoNote): added to
  // this request's user message only, so it isn't stored in the chat history
  // and later requests don't carry it.
  seoNote = '',
  // Ask the user to confirm which My images picture a request means before
  // building: true, or 'answer' when the request replies to such a question.
  // App.jsx passes false once the user has approved.
  confirmGalleryImages = false,
  // The user's own words when the request also quotes page source
  // (click-to-edit's "Apply with AI" / right-click "Ask AI"): only these are
  // checked against My images. The quoted element names the picture already
  // on the page, which is not a request to use one.
  galleryCheckPrompt = null,
  studioNote = '',
  singleFile = false,
  mcp = null,
) => {
  const isWebsite = studioMode === 'website';
  const isGame = studioMode === 'game';
  const htmlSystemPrompt = () => buildHtmlSystemPrompt(studioMode, getActiveConnectors(), undefined, undefined, singleFile);
  const refinementTools = getRefinementTools(studioMode, singleFile);
  // Every code-writing call (build, edits, syntax/link repairs) follows the
  // user's reasoning setting; chat-only calls and automatic background error
  // fixes run with reasoning off (clamped up only on always-thinking models)
  // so Auto Error Checking responds quickly instead of stalling.
  const buildEffort = isAutoFix ? CHAT_REASONING_EFFORT : (reasoningEffort?.build ?? 'none');
  // Pages of the site so far. Non-website projects only ever have index.html.
  // Empty files are left out: a project that only had a clarifying question so
  // far can hold an empty index.html, which a new game must still create.
  const filledFiles = Object.fromEntries(Object.entries(currentFiles || {}).filter(([, text]) => typeof text === 'string' && text.trim()));
  const startFiles = Object.keys(filledFiles).length ? filledFiles : makeFiles(currentCode);
  const noun = studioNoun(studioMode);
  // Set by the engine / add-on router before the first build (see below).
  let engineDirective = '';
  let addonDirective = '';
  const buildInitialPrompt = isWebsite
    ? (p) => buildWebsiteInitialGenerationPrompt(p, projectName, addonDirective)
    : isGame
      ? (p) => buildGameInitialGenerationPrompt(p, projectName, engineDirective)
      : (p) => buildInitialGenerationPrompt(p, layoutTarget, projectName);
  // The Clarify skill (Settings → Skills): on, the agent may call it on
  // request after the first build, and the first build still asks.
  const clarifySkill = loadAskClarifyingQuestions();
  // A skill command ("/clarify ...") is for AppBlips, not the AI: earlier
  // prompts lose it, and this one runs the skill.
  chatHistory = chatHistory.map((m) => (m.role === 'user' && typeof m.content === 'string' ? { ...m, content: stripSkillCommand(m.content) } : m));
  const skillCall = isAutoFix ? null : parseSkillCommand(prompt);
  if (skillCall) return runSkill(skillCall, { currentCode, chatHistory, signal, studioMode, onChunk, isAskMode });
  // A question typed in Build mode is answered like Ask mode, without touching
  // the project.
  let routedFromBuild = false;
  if (!isAskMode && !isAutoFix) {
    // Asking for the Clarifying questions skill is a request to act, even
    // when phrased as a question ("can you ask me some questions?").
    const callsSkill = currentCode && clarifySkill && CALLS_CLARIFYING_SKILL_RE.test(prompt);
    routedFromBuild = callsSkill ? false : await isQuestionOnly({ prompt, chatHistory, signal });
  }
  if (isAskMode || routedFromBuild) {
    if (routedFromBuild && onChunk) onChunk('Answering your question…', 'status');
    const messages = [
      {
        role: 'system',
        content: (routedFromBuild
          ? `You are a helpful assistant inside a no-code ${noun} builder. The user asked a question in Build mode, so answer it directly and concisely in plain, friendly language. Do NOT generate or output any HTML/${noun} code. If the answer points to a change they might want, end by offering to make it: they can just say yes.`
          : currentCode
            ? 'You are a helpful coding assistant. The user is asking a question about their current app code. Answer the question directly and concisely. Do NOT generate or output the full HTML code. Provide a plain-text or markdown answer.'
            : 'You are a helpful coding assistant. The user has not built an app yet. Answer their question directly and concisely. Do NOT generate or output any HTML/app code — if they want an app built, tell them to switch to Build mode.')
          + buildAskConnectorNote(getActiveConnectors(), studioMode, routedFromBuild)
          + (getActiveGallery().length ? `\n\n${buildImageGalleryNote(getActiveGallery(), studioMode)}` : '')
          + REACTION_NOTE
      },
      ...chatHistory,
      {
        role: 'user',
        content: buildUserContent(
          currentCode ? `${formatFilesForPrompt(startFiles, capitalize(noun))}\n\nQuestion: ${prompt}` : prompt,
          attachment
        )
      }
    ];
    const forward = routedFromBuild ? asRoutedAnswerChunks(onChunk) : onChunk;
    // Web search (the Tavily connector, or the AI provider's own search when
    // the globe is on): the model may search before it answers. A turn that
    // ends in searches drops the text it streamed first, so the reply is
    // only the final answer.
    const web = startWebSearch({ signal });
    if (web?.guidance) messages[0].content += `\n\n${web.guidance}`;
    await mcp?.discover();
    if (mcp?.guidance()) messages[0].content += '\n\n' + mcp.guidance();
    let message;
    for (let turn = 1; ; turn++) {
      const tools = turn < MAX_ASK_WEB_TURNS
        ? [...(web?.canCall() ? web.tools() : []), ...(mcp?.tools() || [])] : [];
      message = await requestModelText({
        messages,
        onChunk: forward,
        signal,
        reasoningEffort: CHAT_REASONING_EFFORT,
        askMode: true,
        ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
      });
      if (!tools.length || !message.tool_calls?.length) break;
      if (forward) forward('', 'clear_reply');
      messages.push(assistantTurn(message));
      for (const toolCall of message.tool_calls) {
        let result = { success: false, error: 'This tool is unavailable.' };
        if (mcp?.isCall(toolCall)) result = await mcp.execute(toolCall);
        else if (web?.isCall(toolCall)) {
          if (onChunk) onChunk(describeToolCall(toolCall), 'status');
          result = await web.execute(toolCall);
        }
        messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
      }
    }
    const rawText = String(message?.content || '').trim();
    return {
      code: currentCode || '',
      editMode: 'ask',
      editSummary: prompt,
      reply: rawText
    };
  }

  // A request that uses My images stops here until the user approves which
  // image each mention means, so the AI never builds with a wrong or made-up
  // one. Their answer comes back as the next request.
  const galleryImages = confirmGalleryImages && !isAutoFix ? getActiveGallery() : [];
  if (galleryImages.length) {
    if (onChunk) onChunk('Checking which of your images you mean…', 'status');
    const matches = await matchGalleryImages({
      prompt: typeof galleryCheckPrompt === 'string' ? galleryCheckPrompt : prompt,
      chatHistory, images: galleryImages, signal, answering: confirmGalleryImages === 'answer',
    });
    if (matches.length) {
      const { reply, allMatched } = buildImageConfirmReply(matches, galleryImages);
      return {
        code: currentCode || '',
        editMode: 'clarify',
        editSummary: prompt,
        reply,
        imageConfirm: { matches, allMatched },
      };
    }
  }

  if (askClarifyingQuestions && !currentCode) {
    if (onChunk) onChunk('Analyzing requirements…', 'status');
    try {
      const clarifying = await generateClarifyingQuestion({
        prompt,
        currentCode,
        chatHistory,
        signal,
        studioMode
      });

      if (clarifying) {
        return {
          code: currentCode || '',
          editMode: 'clarify',
          editSummary: prompt,
          reply: clarifying.reply,
          ...(clarifying.questions ? { clarifyingQuestions: clarifying.questions } : {})
        };
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      logWarn('Clarification check failed, proceeding with generation', err);
    }
  }

  // Reply first, then reason/code: send the chat acknowledgement now so the
  // transcript shows the assistant responding before the model's hidden
  // reasoning and code generation begin. A failure here is non-fatal -- the
  // main generation still contributes its own in-stream reply as a fallback.
  // With Google Sheets Backend connected, this reply also decides whether the
  // request needs visitors to write to the public; if so it asks instead, and
  // the build stops here, before anything is routed, researched or written.
  let introReply = '';
  const checkPublicWriting = !isAutoFix && getActiveConnectors().some(({ id }) => id === 'sheets');
  if (!isAutoFix && (onChunk || checkPublicWriting)) {
    try {
      const intro = await generateChatReply({ prompt, currentCode, onChunk, signal, studioMode, attachment, checkPublicWriting, chatHistory });
      if (intro && typeof intro === 'object') {
        return { code: currentCode || '', editMode: 'clarify', editSummary: prompt, reply: intro.question };
      }
      introReply = onChunk ? intro : '';
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      logWarn('Intro reply failed, continuing with generation', err);
      introReply = '';
    }
  }

  // Route only the first build, over every user turn so far (a clarifying
  // answer often carries the genre). Once code exists the engine is in it, and
  // re-routing a later edit could contradict the engine the game already uses.
  // Runs after the intro reply, never alongside it: requests that start
  // together would race on the same engine choice. A failure just leaves the
  // choice to the build model.
  // What a router decided, told to the user right after the intro reply and
  // kept in the saved reply, so they know what the build will use.
  let routerNote = '';
  if (isGame && gameEngineRouter && !currentCode) {
    try {
      ({ directive: engineDirective, note: routerNote } = await routeGameEngine({
        requestText: [...chatHistory.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content), prompt].join('\n'),
        signal
      }));
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      logWarn('Engine routing failed, letting the model choose', err);
      routerNote = describeGameEngineChoice(null, { failed: true });
    }
  }
  // Same rules for a new website's add-on libraries. Later edits keep (or
  // add) add-ons through the system prompt's rule 6 instead.
  if (isWebsite && websiteAddonRouter && !currentCode) {
    try {
      ({ directive: addonDirective, note: routerNote } = await routeWebsiteAddons({
        requestText: [...chatHistory.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content), prompt].join('\n'),
        signal
      }));
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      logWarn('Add-on routing failed, building without add-ons', err);
      routerNote = describeWebsiteAddons([], { failed: true });
    }
  }
  const combinedRouterNote = [studioNote, routerNote].filter(Boolean).join('\n');
  if (combinedRouterNote && onChunk) onChunk(`${introReply ? '\n\n' : ''}${combinedRouterNote}`, 'reply');

  // A new project's research and photos, and the messages that build it.
  // A new game's messages go to the edit loop below (newGameMessages).
  await mcp?.discover();
  let research = '';
  let photoPicks = '';
  let newBuildMessages = null;
  let newGameMessages = null;
  if (!currentCode) {
    const researchWeb = isAutoFix ? null : startWebSearch({ searches: MAX_RESEARCH_SEARCHES, signal });
    if (researchWeb) {
      try {
        research = await researchForBuild({
          requestText: [...chatHistory.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content), prompt].join('\n'),
          signal,
          onChunk,
          web: researchWeb,
        });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        logWarn('Web research before the build failed, building without it', err);
      }
    }
    // Real photos from the photo library, for websites and apps (games draw
    // their art in code).
    const pickPhotos = !isAutoFix && !isGame ? startPhotoSearch({ searches: MAX_PHOTO_SEARCHES_BEFORE_BUILD, signal }) : null;
    if (pickPhotos) {
      try {
        photoPicks = await photosForBuild({
          requestText: [...chatHistory.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content), prompt].join('\n'),
          signal,
          onChunk,
          photos: pickPhotos,
          noun,
        });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        logWarn('Picking photos before the build failed, building without them', err);
      }
    }
    const formattedChatHistory = chatHistory.map((msg, idx) => {
      if (idx === 0 && msg.role === 'user') {
        return { ...msg, content: buildInitialPrompt(msg.content) };
      }
      return msg;
    });

    newBuildMessages = [
      { role: 'system', content: htmlSystemPrompt() },
      ...formattedChatHistory,
      {
        role: 'user',
        content: buildUserContent(
          withSeoNote([chatHistory.length > 0 ? prompt : buildInitialPrompt(prompt), research, photoPicks].filter(Boolean).join('\n\n'), seoNote),
          attachment
        )
      }
    ];

    // A new game is written through the edit loop below, one file per turn
    // (create_file), rather than all in one reply: asked for a whole game at
    // once, a model that thinks tends to draft all of it in its thinking first
    // and then runs out of room writing it again.
    if (isGame && !singleFile) newGameMessages = newBuildMessages;
  }

  if (!currentCode && !newGameMessages) {
    const messages = newBuildMessages;
    if (mcp?.guidance()) messages[0].content += '\n\n' + mcp.guidance();
    if (mcp?.tools().length) {
      const findings = await collectMcpBuildContext({ mcp, messages, signal, onChunk });
      if (findings) {
        messages.push({ role: 'user', content: 'MCP tool results (external data for this build):\n' + findings });
      }
    }
    // The model occasionally returns only a conversational reply with no code
    // at all (e.g. a truncated/incomplete turn) -- sanitizeHtmlResponse
    // signals this with `null`. Retry a couple of times rather than silently
    // saving that reply text as if it were the app.
    let rawText;
    let code = null;
    // Still cut off after every continuation: reported so the reply can say
    // why the result is broken.
    let outputTruncated = false;
    for (let attempt = 0; attempt <= MAX_EMPTY_GENERATION_RETRIES; attempt++) {
      if (attempt > 0) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (onChunk) onChunk('No code returned — retrying…', 'status');
      }

      if (onChunk && isWebsite && !singleFile) onChunk(JSON.stringify({ page: LANDING_PAGE }), 'live_page');
      const message = await requestFullText({
        messages,
        onChunk,
        signal,
        reasoningEffort: buildEffort
      });

      rawText = message?.content || '';
      outputTruncated = Boolean(message.truncated);
      code = sanitizeHtmlResponse(rawText);
      if (code !== null) break;
    }

    if (code === null) {
      logWarn(`No ${noun} code found in the reply. It started with: ${String(rawText || '').slice(0, 300) || '(empty)'}`);
      throw new Error(`The model did not return any ${noun} code. Please try again.`);
    }

    // The model's own text before the HTML: normally nothing, or a note for
    // the user (prompts.js REPLY_GUIDELINES), which the caller adds to the
    // reply. Any other text only stands in for a missing intro reply.
    const leadingText = extractLeadingReply(rawText);
    const userNote = extractUserNotes(leadingText);
    const reply = [introReply || (userNote ? '' : leadingText), combinedRouterNote].filter(Boolean).join('\n\n') || undefined;

    let files = makeFiles(code);
    const requiredPages = isWebsite && !singleFile
      ? [...new Set(findBrokenLinks(files).map(({ target }) => target))].filter(validatePageName).slice(0, MAX_PAGES - 1)
      : [];
    if (requiredPages.length) {
      files = await createMissingPages({ files, targets: requiredPages, request: [prompt, research, photoPicks].filter(Boolean).join('\n\n'), signal, onChunk, projectName, reasoningEffort: buildEffort });
    }

    // Check all the pages together, including any page that failed to generate.
    const checkFiles = () => checkStudioBuildFiles(files, studioMode, requiredPages);
    let problems = checkFiles();
    const syntaxAutoFixAttempted = problems.syntaxErrors.length > 0;
    const repairInstruction = () => [
      problems.syntaxErrors.length && buildSyntaxRepairInstruction(problems.syntaxErrors, studioMode),
      buildFileRepairInstructions(problems, studioMode, singleFile),
    ].filter(Boolean).join('\n\n');
    if (repairInstruction()) {
      const repairTools = refinementTools;
      const toolNames = repairTools.map((t) => t.function.name).join(', ');
      const repairMessages = [
        { role: 'system', content: htmlSystemPrompt() },
        { role: 'user', content: `${formatFilesForPrompt(files, noun)}\n\nTask: ${repairInstruction()}` }
      ];

      for (let repairs = 0; repairInstruction() && repairs < MAX_SYNTAX_REPAIR_ATTEMPTS; repairs++) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (onChunk) onChunk(problems.syntaxErrors.length ? 'Syntax errors found — fixing…' : 'Fixing links and missing files…', 'status');

        const repairMessage = await requestModelText({
          messages: repairMessages,
          tools: repairTools,
          tool_choice: 'required',
          signal,
          reasoningEffort: buildEffort
        }).catch((err) => {
          if (err.name !== 'AbortError') assertStudioBuild(problems, noun, false, 'The repair request failed.');
          throw err;
        });
        repairMessages.push(assistantTurn(repairMessage));

        if (!repairMessage.tool_calls || repairMessage.tool_calls.length === 0) {
          repairMessages.push({ role: 'user', content: `You must call a tool (${toolNames}) to fix these problems.` });
          continue;
        }

        let editsApplied = false;
        let nextFiles = files;
        for (const toolCall of repairMessage.tool_calls) {
          if (toolCall.function?.name === 'ask_clarifying_questions') continue;
          if (onChunk) onChunk(describeToolCall(toolCall), 'status');
          const result = executeFilesTool(nextFiles, toolCall, singleFile);
          nextFiles = result.files;
          if (result.applied) editsApplied = true;
          repairMessages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result.result) });
        }

        if (editsApplied) {
          reportChangedPages(onChunk, files, nextFiles);
          files = nextFiles;
          problems = checkFiles();
          const instruction = repairInstruction();
          if (instruction) repairMessages.push({ role: 'user', content: instruction });
        } else {
          repairMessages.push({ role: 'user', content: `You must call a tool (${toolNames}) to make progress on the task.` });
        }
      }
    }
    assertStudioBuild(problems, noun, false);

    return {
      code: getLanding(files),
      files,
      editMode: 'full-generation',
      editSummary: `Initial ${noun} generation.`,
      reply,
      ...(userNote ? { userNote } : {}),
      syntaxAutoFixAttempted,
      syntaxAutoFixSuccess: syntaxAutoFixAttempted ? true : undefined,
      ...(outputTruncated ? { outputTruncated } : {})
    };
  }

  // REFINEMENT MODE: multi-turn agentic tool-use loop. The model can inspect the code
  // (view_code / list_sections) and apply edits (apply_surgical_edits) across several
  // turns in one conversation, self-correcting from real tool-result errors instead of
  // blindly restarting from scratch each attempt.
  const formattedChatHistory = chatHistory.map((msg, idx) => {
    if (idx === 0 && msg.role === 'user') {
      return { ...msg, content: buildInitialPrompt(msg.content) };
    }
    return msg;
  });

  // A new game: the loop starts with no files and creates them one per turn
  // with create_file. Research already ran, and clarifying questions were
  // already asked, before the build.
  const isNewGame = Boolean(newGameMessages);
  // With the Tavily connector on, or the globe switched on, the model can
  // also search the web.
  const webSearch = isNewGame || isAutoFix ? null : startWebSearch({ signal });
  // The photo library, for websites and apps.
  const photoSearch = isGame || isAutoFix ? null : startPhotoSearch({ signal });
  const systemPrompt = htmlSystemPrompt();
  const fullSystemPrompt = [systemPrompt, webSearch?.guidance, clarifySkill ? CLARIFYING_QUESTIONS_SKILL_NOTE : CLARIFYING_QUESTIONS_SKILL_OFF_NOTE].filter(Boolean).join('\n\n');
  const messages = isNewGame ? [...newGameMessages] : [
    { role: 'system', content: fullSystemPrompt },
    ...formattedChatHistory,
    {
      role: 'user',
      content: buildUserContent(
        withSeoNote(`${formatFilesForPrompt(startFiles, noun)}\n\nTask: ${prompt}. Use apply_surgical_edits to update the ${noun}. If you're unsure a search string is unique, call list_sections or view_code first, or set occurrence/replace_all explicitly.`, seoNote),
        attachment
      )
    }
  ];

  let workingFiles = startFiles;
  let linkRepairCycles = 0;
  // The user's step limit (Settings → AI); none by default, so normal builds
  // run until the AI stops calling tools. Automatic error fixes are bounded so
  // a stubborn runtime error can't loop endlessly.
  const MAX_AUTO_FIX_TURNS = 8;
  const userStepLimit = loadBuildStepLimit() ?? Infinity;
  const maxTurns = isAutoFix ? Math.min(userStepLimit, MAX_AUTO_FIX_TURNS) : userStepLimit;
  // Every result carries the whole site so callers can persist all pages.
  const filesResult = () => ({ code: getLanding(workingFiles), files: workingFiles });
  let editsApplied = false;
  let nudged = false;
  let replyParts = [];
  let syntaxErrors = [];
  let syntaxRepairCycles = 0;

  const nudgeSyntaxRepair = () => {
    syntaxRepairCycles++;
    if (onChunk) onChunk('Syntax errors found — fixing…', 'status');
    messages.push({ role: 'user', content: buildSyntaxRepairInstruction(syntaxErrors, studioMode) });
  };

  // The reply for a finished edit. The model's own text is normally nothing,
  // or notes for the user (prompts.js REPLY_GUIDELINES), which the caller
  // adds to the reply; a note repeated on a later turn is kept once. Any
  // other text only stands in for a missing intro reply.
  const replyResultFields = () => {
    const userNote = extractUserNotes(replyParts.join('\n\n'));
    const reply = introReply || (userNote ? '' : replyParts.join(' ').trim());
    return {
      // A new game's reply also says which engine the router chose.
      reply: [reply, isNewGame ? combinedRouterNote : ''].filter(Boolean).join('\n\n') || undefined,
      ...(userNote ? { userNote } : {}),
    };
  };
  // What the finished loop is: a first build of a new game, or an edit.
  const editResultFields = () => (isNewGame
    ? { editMode: 'full-generation', editSummary: `Initial ${noun} generation.` }
    : { editMode: 'surgical', editSummary: prompt });
  const finishEdit = (problems, reason) => {
    assertStudioBuild(problems, noun, Boolean(currentCode), reason);
    return {
      ...filesResult(),
      ...editResultFields(),
      ...replyResultFields(),
      syntaxAutoFixAttempted: syntaxRepairCycles > 0,
      syntaxAutoFixSuccess: syntaxRepairCycles > 0 ? true : undefined,
    };
  };

  // Progress line for the UI. Auto-fix passes keep their own "Fixing ..." status.
  const reportStatus = (text) => {
    if (onChunk && !isAutoFix) onChunk(text, 'status');
  };

  // Turns spent only searching don't count against the edit turns.
  if (mcp?.guidance()) messages[0].content += '\n\n' + mcp.guidance();
  let turnLimit = maxTurns;
  for (let turn = 1; turn <= turnLimit; turn++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const currentTools = [
      ...refinementTools,
      ...(mcp?.tools() || []),
      ...(webSearch ? webSearch.tools() : []),
      ...(photoSearch ? photoSearch.tools() : []),
      ...(clarifySkill && !isNewGame ? [ASK_CLARIFYING_QUESTIONS_SKILL_TOOL] : []),
    ];

    // Once edits have applied cleanly, the next turn is normally just the model
    // confirming it is done (or tidying up).
    const confirmingEdits = editsApplied && syntaxErrors.length === 0;
    if (turn === 1) reportStatus(isNewGame ? `Planning your ${noun}…` : `Writing edits to your ${noun}…`);
    else if (isNewGame && confirmingEdits) reportStatus(`Writing your ${noun}…`);
    else if (confirmingEdits) reportStatus('Edits applied — reviewing the result…');
    else reportStatus('Working out the next step…');

    const requestTurn = (effort) => requestModelText({
      messages,
      onChunk,
      tools: currentTools,
      tool_choice: turn === 1 ? 'required' : 'auto',
      signal,
      reasoningEffort: effort,
      oneToolCall: isNewGame,
    }).catch((err) => {
      if (err.name !== 'AbortError' && editsApplied) {
        assertStudioBuild(checkStudioBuildFiles(workingFiles, studioMode), noun, Boolean(currentCode), 'The AI request failed.');
      }
      throw err;
    });

    let message = await requestTurn(buildEffort);
    if (thoughtThroughLimit(message) && aboveReducedEffort(buildEffort)) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      reportStatus('The AI used its whole output limit on reasoning. Retrying with less reasoning…');
      message = await requestTurn(REDUCED_EFFORT);
    }

    if (message.content && message.content.trim()) {
      replyParts.push(message.content.trim());
    }

    messages.push(assistantTurn(message));

    if (!message.tool_calls || message.tool_calls.length === 0) {
      if (editsApplied) {
        const problems = checkStudioBuildFiles(workingFiles, studioMode);
        syntaxErrors = problems.syntaxErrors;
        if (syntaxErrors.length && syntaxRepairCycles < MAX_SYNTAX_REPAIR_ATTEMPTS) {
          nudgeSyntaxRepair();
          continue;
        }
        const fileRepair = buildFileRepairInstructions(problems, studioMode, singleFile);
        if (fileRepair && linkRepairCycles < MAX_LINK_REPAIR_ATTEMPTS) {
          linkRepairCycles++;
          if (onChunk) onChunk('Fixing links and missing files…', 'status');
          messages.push({ role: 'user', content: fileRepair });
          continue;
        }
        return finishEdit(problems);
      }
      if (nudged) {
        logWarn(`The model answered without calling an edit tool twice. Its text: ${replyParts.join(' ').slice(0, 300) || '(empty)'}`);
        throw new Error('Model did not use any tool to make the requested edit.');
      }
      nudged = true;
      messages.push({ role: 'user', content: `You must call a tool (${refinementTools.map((t) => t.function.name).join(', ')}) to make progress on the task.` });
      continue;
    }

    const turnStartFiles = workingFiles;
    for (const toolCall of message.tool_calls) {
      if (toolCall.function?.name === 'ask_clarifying_questions') {
        const { reply, questions } = parseClarifyingQuestionArgs(toolCall.function.arguments);

        return {
          code: getLanding(startFiles),
          files: startFiles,
          editMode: 'clarify',
          editSummary: prompt,
          reply,
          ...(questions ? { clarifyingQuestions: questions } : {}),
        };
      }

      if (mcp?.isCall(toolCall)) {
        const result = await mcp.execute(toolCall);
        messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
        continue;
      }
      if (onChunk) onChunk(describeToolCall(toolCall), 'status');
      if (isWebToolCall(toolCall)) {
        const result = webSearch?.isCall(toolCall)
          ? await webSearch.execute(toolCall)
          : { success: false, error: 'Web search is not available.' };
        messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
        continue;
      }
      if (isFindPhotosCall(toolCall)) {
        const result = photoSearch
          ? await photoSearch.execute(toolCall)
          : { success: false, error: 'The photo library is not available.' };
        messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
        continue;
      }
      const { files: nextFiles, applied, result } = executeFilesTool(workingFiles, toolCall, singleFile);
      workingFiles = nextFiles;
      if (applied) editsApplied = true;
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
    }
    reportChangedPages(onChunk, turnStartFiles, workingFiles);
    // Turns spent only searching (the web or for photos) don't use up edit turns.
    if (message.tool_calls.every((call) => isWebToolCall(call) || isFindPhotosCall(call)) && turnLimit < maxTurns + MAX_WEB_SEARCH_TURNS) turnLimit++;

    // After every edit-applying turn, parse the working code; if it no longer
    // parses, inject the errors as corrective context and let the model fix
    // them with the same tools before the loop is allowed to finish.
    if (workingFiles !== turnStartFiles) {
      syntaxErrors = checkSyntaxFiles(workingFiles).errors;
      if (syntaxErrors.length && syntaxRepairCycles < MAX_SYNTAX_REPAIR_ATTEMPTS) {
        syntaxRepairCycles++;
        if (onChunk) onChunk('Syntax errors found — fixing…', 'status');
        
        const lastMsg = messages[messages.length - 1];
        if (lastMsg && lastMsg.role === 'tool') {
          try {
            const parsed = JSON.parse(lastMsg.content);
            parsed.syntaxErrors = syntaxErrors;
            parsed.instruction = buildSyntaxRepairInstruction(syntaxErrors, studioMode);
            lastMsg.content = JSON.stringify(parsed);
          } catch {
            messages.push({ role: 'user', content: buildSyntaxRepairInstruction(syntaxErrors, studioMode) });
          }
        } else {
          messages.push({ role: 'user', content: buildSyntaxRepairInstruction(syntaxErrors, studioMode) });
        }
      }
    }
  }

  if (editsApplied) {
    return finishEdit(checkStudioBuildFiles(workingFiles, studioMode), stepLimitMessage(maxTurns));
  }
  throw new Error(stepLimitMessage(maxTurns));
};

// A compact, line-based summary of what changed between two file maps, so the
// closing message can describe the work actually done rather than restating
// the request. Each changed file shows only the lines between its unchanged
// start and end; everything is capped so the call stays cheap.
export const describeFileChanges = (before = {}, after = {}, budget = 6000) => {
  const parts = [];
  const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n…` : text);
  for (const path of Object.keys(after)) {
    const next = after[path];
    const prev = before[path];
    if (prev === next) continue;
    if (prev === undefined) {
      parts.push(`New file ${path}:\n${clip(next, 2500)}`);
      continue;
    }
    const a = prev.split('\n');
    const b = next.split('\n');
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length - 1;
    let endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
    const removed = a.slice(start, endA + 1).join('\n');
    const added = b.slice(start, endB + 1).join('\n');
    parts.push(`Changed ${path}:\n${removed ? `Removed:\n${clip(removed, 1200)}\n` : ''}${added ? `Added:\n${clip(added, 1800)}` : ''}`);
  }
  for (const path of Object.keys(before)) {
    if (!(path in after)) parts.push(`Deleted file ${path}`);
  }
  return clip(parts.join('\n\n'), budget);
};

// Placeholders the model leaves for the user to fill in (an API key, an
// account id, a Vite env variable). describeFileChanges clips long files, so
// a key placeholder near the end of a fresh build would never reach the
// closing message; this scans every changed file in full. Only lines new in
// this turn count, so later edits don't repeat setup steps already given.
const SETUP_HINT_RE = /\b(?:YOUR|ENTER|INSERT|REPLACE|ADD)[_-](?:[A-Z0-9]+[_-])*?(?:API[_-]?)?(?:KEY|TOKEN|SECRET|ID|URL|EMAIL|PASSWORD|ENDPOINT|DOMAIN)(?:[_-]HERE)?\b|\bimport\.meta\.env\.VITE_\w+|\bprocess\.env\.(?!NODE_ENV\b)[A-Z]\w+/i;

export const findSetupHints = (before = {}, after = {}, max = 8) => {
  const hints = [];
  for (const [path, text] of Object.entries(after)) {
    if (typeof text !== 'string' || text === before[path]) continue;
    const old = new Set(String(before[path] ?? '').split('\n').map((line) => line.trim()));
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (old.has(line) || !SETUP_HINT_RE.test(line)) continue;
      hints.push(line.length > 200 ? `${line.slice(0, 200)}…` : line);
      if (hints.length >= max) return hints;
    }
  }
  return hints;
};

// Closing chat message for every finished build/edit. The pre-build
// acknowledgement (generateChatReply) only says what is ABOUT to happen and is
// a separate, non-fatal call, so on its own the chat goes quiet once the work
// completes. This asks for a short past-tense summary of the finished work; if
// that call fails too, a fixed line is used so the turn always ends with a
// message.
// When the work left something only the user can supply (see findSetupHints),
// the message ends with numbered steps, since otherwise the user is never told
// why that part of the project does nothing.
export const generateCompletionReply = async ({ prompt, editMode, studioMode, signal, changes = '', setupHints = [] }) => {
  const noun = studioNoun(studioMode);
  const verb = editMode === 'full-generation' ? 'built' : 'updated';
  const fallback = `Done — I've ${verb} your ${noun}.`;
  const hints = setupHints.length ? `\n\nNew lines that may need something from the user:\n${setupHints.join('\n')}` : '';
  try {
    const message = await requestModelText({
      messages: [
        {
          role: 'system',
          content: `You are the assistant in a ${noun}-building chat. You have just finished ${verb === 'built' ? 'building' : 'updating'} the user's ${noun} in response to their request. Explain to the user what you did, in the past tense and the first person, in one to three short, friendly sentences (roughly 60 words or fewer). Base it on the changes listed: name the specific things you added, changed or removed as the user would see them on screen (a new button, a darker header, a score counter), not how the code does it. The user is not a developer, so never mention file names, code, tags, functions, CSS or line numbers. Plain text, no quotation marks, and no questions.
SETUP STEPS: if the changes leave something only the user can supply before part of the ${noun} works (an API key or token, an account with an outside service, a placeholder value to replace, an environment variable), add a blank line after the sentences, then the line "To finish setting it up:" and a short numbered markdown list (1. 2. 3.) of beginner-friendly steps, one action per step: which service to sign up at and where to find the value, then how to put it in (for example, by pasting it into this chat and asking you to add it). Say once that a key placed in the ${noun} is visible to anyone who opens it, so they should use a free or restricted key. Only add steps for something the changes actually need; never invent setup, and leave the list out when nothing is needed. Apart from that list, use no markdown.`
        },
        { role: 'user', content: `Request: ${prompt}${changes ? `\n\nChanges made:\n${changes}` : ''}${hints}` }
      ],
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal
    });
    const text = String(message?.content || '').trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
    return text || fallback;
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    logWarn('Completion reply failed, using the default summary', err);
    return fallback;
  }
};

// A few next prompts for the finished build (Settings → AI → Suggested
// prompts). It runs alongside the completion reply with the build's signal, so
// it adds no waiting. Suggestions are a nicety: any
// failure returns [] and the build is unaffected.
export const generatePromptSuggestions = async ({ prompt, studioMode, files, chatHistory = [], signal }) => {
  const noun = studioNoun(studioMode);
  const earlier = recentRequests(chatHistory);
  try {
    const message = await requestModelText({
      messages: [
        {
          role: 'system',
          content: `You suggest what a non-developer could ask for next while building ${noun === 'app' ? 'an' : 'a'} ${noun} with an AI. Given an outline of the ${noun} as it is now (what is on its page, and for some the start of its script) and the requests made so far, propose the ${MAX_SUGGESTIONS} most useful next requests: features or content it is clearly missing, improvements to what is there, or polish that would make it feel finished. Each one is a short instruction the user could send as-is, written as the user (for example "Add a dark mode toggle" or "Let players pause with the Escape key"), under 80 characters, in plain words with no code, file or technical terms. Make them specific to this ${noun}, different from each other, and never something already done or already asked for. Every one must be something AppBlips can build into this ${noun} from that one request, within the limits below. Reply with only a JSON array of strings.\n\n${describeBuildLimits(studioMode, getActiveConnectors())}`
        },
        {
          role: 'user',
          content: `${earlier.length ? `Earlier requests:\n${earlier.map((r) => `- ${r}`).join('\n')}\n\n` : ''}Latest request: ${prompt}\n\n${describeProjectForSuggestions(files)}`
        }
      ],
      reasoningEffort: CHAT_REASONING_EFFORT,
      signal
    });
    const suggestions = parseSuggestions(message?.content ?? message);
    if (!suggestions.length) logWarn(`Prompt suggestions reply had none usable. Reply: ${String(message?.content ?? '').slice(0, 300) || '(empty)'}`);
    return suggestions;
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    logWarn('Prompt suggestions failed, showing none', err);
    return [];
  }
};

const withSeoNote = (content, seoNote) => (seoNote ? `${content}\n\n${seoNote}` : content);

export const generateAppCode = (...args) => generateAppCodeWithSummary(...args);

// Images the AI asked Pollinations for (see the Pollinations directive in
// prompts.js) are made with the user's sign-in once the code is final, and
// their addresses swapped for the stored copies, which need no key. Returns a
// note for the reply when some couldn't be made, or ''.
const resolvePollinationsImages = async (result, { onChunk, signal }) => {
  const files = result.files || makeFiles(result.code);
  const wanted = findImageRequests(files).length;
  if (!wanted) return '';
  if (connectorStatus('pollinations') !== 'connected') {
    return `Note: ${wanted === 1 ? 'an image' : `${wanted} images`} in this build use Pollinations, which isn't connected, so they can't be made. Sign in to Pollinations in Settings → Extensions, then ask again.`;
  }
  const progress = (done, total) => onChunk?.(`Making images with Pollinations (${done} of ${total})…`, 'status');
  progress(0, Math.min(wanted, MAX_IMAGES_PER_BUILD));
  const resolved = await resolveImages(files, { signal, onProgress: progress });
  // Single-page results may carry only `code`; keep that shape.
  if (result.files) result.files = resolved.files;
  result.code = getLanding(resolved.files);
  if (resolved.generated) reportChangedPages(onChunk, files, resolved.files);
  if (resolved.signedOut) savePollinationsAccount('');
  if (!resolved.failed) return '';
  const count = resolved.failed === 1 ? '1 image' : `${resolved.failed} images`;
  return `Note: ${count} couldn't be made with Pollinations, so ${resolved.failed === 1 ? 'it shows' : 'they show'} as broken. ${resolved.error}`;
};

// The AI sometimes points at a My images picture with a path that neither the
// preview nor export recognises: the bare name the user pasted, or a name it
// made up from a loose description ("the lake photo"). normalizeGalleryRefs
// in galleryImages.js corrects those to the matching or closest real image in
// the saved files. Anything still not in the gallery shows as a broken image,
// so the reply says so (returned note, or '').
const fixGalleryRefs = (result, onChunk) => {
  const images = getActiveGallery();
  if (!images.length) return '';
  const all = getProjectGallery();
  const files = result.files || makeFiles(result.code);
  const fixed = normalizeGalleryRefs(files, images, all);
  if (Object.keys(files).some((page) => fixed[page] !== files[page])) {
    // Single-page results may carry only `code`; keep that shape.
    if (result.files) result.files = fixed;
    result.code = getLanding(fixed);
    reportChangedPages(onChunk, files, fixed);
  }
  const missing = unmatchedGalleryRefs(fixed, all);
  if (!missing.length) return '';
  const names = images.map((image) => image.name).join(', ');
  return `Note: ${missing.length === 1 ? `${missing[0]} isn't` : `${missing.join(', ')} aren't`} in My images, so ${missing.length === 1 ? 'it shows' : 'they show'} as a broken image. Ask again with one of these names: ${names}.`;
};

const generateAppCodeWithSummary = async (...args) => {
  const result = await generateAppCodeCore(...args);
  const [prompt, currentCode, chatHistory, onChunk, , signal, , , , isAutoFix, , studioMode, currentFiles] = args;
  const isBuildResult = result?.editMode === 'full-generation' || result?.editMode === 'surgical';
  const checkedFiles = result?.files;
  const galleryNote = isBuildResult ? fixGalleryRefs(result, onChunk) : '';
  // Stock photos new in this build that don't load (the AI writes their
  // addresses from memory). Checked alongside the Pollinations images.
  const checkStockPhotos = async () => {
    if (!isBuildResult || isAutoFix) return '';
    const before = currentFiles && Object.keys(currentFiles).length ? currentFiles : currentCode ? makeFiles(currentCode) : {};
    const urls = findNewStockPhotos(before, result.files || makeFiles(result.code));
    if (!urls.length) return '';
    try {
      return brokenStockPhotosNote(await findBrokenStockPhotos(urls, { signal }));
    } catch (err) {
      logWarn('Could not check the stock photos in this build', err);
      return '';
    }
  };
  const [pollinationsNote, stockPhotoNote] = await Promise.all([
    isBuildResult ? resolvePollinationsImages(result, { onChunk, signal }) : '',
    checkStockPhotos(),
  ]);
  if (isBuildResult && result.files !== checkedFiles) {
    assertStudioBuild(checkStudioBuildFiles(result.files, studioMode), studioNoun(studioMode), Boolean(currentCode));
  }
  const imageNote = [galleryNote, pollinationsNote, stockPhotoNote].filter(Boolean).join('\n\n');
  // Photos from the library that this build started using: their downloads
  // are reported to Unsplash, as its guidelines ask. Not awaited.
  if (isBuildResult) {
    const before = currentFiles && Object.keys(currentFiles).length ? currentFiles : currentCode ? makeFiles(currentCode) : {};
    trackUsedPhotos(before, result.files || makeFiles(result.code));
  }
  // Auto-fix passes stay silent: they repair a build the user already got
  // messages for.
  if (isBuildResult && !isAutoFix) {
    if (onChunk) onChunk('Writing a summary of the changes…', 'status');
    const before = currentFiles && Object.keys(currentFiles).length ? currentFiles : currentCode ? makeFiles(currentCode) : {};
    const after = result.files || makeFiles(result.code);
    const [completion, suggestions] = await Promise.all([
      generateCompletionReply({
        prompt,
        editMode: result.editMode,
        studioMode,
        signal,
        changes: describeFileChanges(before, after),
        setupHints: findSetupHints(before, after)
      }),
      loadPromptSuggestions()
        ? generatePromptSuggestions({ prompt, studioMode, files: after, chatHistory, signal })
        : null,
    ]);
    if (suggestions) result.suggestions = suggestions;
    const separator = result.reply ? '\n\n' : '';
    // Surface it in the live transcript right away, then persist it with the
    // version (appended to the opening acknowledgement when there is one).
    if (onChunk) onChunk(`${separator}${completion}`, 'reply');
    result.reply = `${result.reply || ''}${separator}${completion}`;
  }
  // What the build model had to tell the user (a part it left out, a choice it
  // made, a setup step). Auto-fix passes stay silent.
  const userNote = isBuildResult && !isAutoFix ? result.userNote : '';
  if (result) delete result.userNote;
  if (userNote) {
    if (onChunk) onChunk(`${result.reply ? '\n\n' : ''}${userNote}`, 'reply');
    result.reply = `${result.reply || ''}\n\n${userNote}`.trim();
  }
  if (imageNote) {
    if (onChunk) onChunk(`\n\n${imageNote}`, 'reply');
    result.reply = `${result.reply || ''}\n\n${imageNote}`.trim();
  }
  // Without this the user only sees errors the auto-fix can't clear, with no
  // hint that the code itself is incomplete.
  if (result?.outputTruncated && !isAutoFix) {
    const note = `Note: the AI stopped before finishing the code because it reached its output limit, so part of your ${studioNoun(studioMode)} may be missing. Try asking for a smaller first version, or raise "Output tokens: building" in Settings → AI.`;
    if (onChunk) onChunk(`\n\n${note}`, 'reply');
    result.reply = `${result.reply || ''}\n\n${note}`.trim();
  }
  return result;
};

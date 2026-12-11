// The AI build and edit loop for React + Vite codebases. Follows the refinement loop in
// ../llm.js (tool calls against an in-memory copy, bounded turns) but with
// codebase tools, and after every turn that changed files it runs a real
// build check (the preview bundler) and feeds errors back for repair.
import { asRoutedAnswerChunks, describeFileChanges, findSetupHints, generateChatReply, generateClarifyingQuestion, generateCompletionReply, isQuestionOnly, requestModelText, stepLimitMessage } from '../llm.js';
import { loadBuildStepLimit } from '../config.js';
import { inspectProject } from './import.js';
import { CODEBASE_READ_TOOLS, CODEBASE_TOOLS, describeCodebaseToolCall, executeCodebaseTool } from './tools.js';
import { CODEBASE_ASK_PROMPT, CODEBASE_FIRST_BUILD_PROMPT, CODEBASE_ROUTED_ASK_PROMPT, CODEBASE_SYSTEM_PROMPT, buildRepairInstruction, formatCodebaseContext } from './prompts.js';
import { changedProjectPaths, createCodebaseDiagnostics, toolDiagnostic } from './diagnostics.js';
import { startWebSearch } from '../webSearch.js';
import { REACTION_NOTE } from '../reactions.js';

export const MAX_CODEBASE_ASK_TURNS = 8;
export const MAX_BUILD_REPAIRS = 3;
const MAX_EDIT_RECOVERIES = 3;
const MUTATION_TOOLS = new Set(['apply_surgical_edits', 'apply_file_changes', 'create_file', 'delete_file']);

function mutationPaths(toolCall) {
  try {
    const args = JSON.parse(toolCall.function.arguments);
    const paths = toolCall.function.name === 'apply_file_changes'
      ? args.changes?.map((change) => change?.path) : [args.file || args.path];
    return (paths || []).filter((path) => typeof path === 'string' && path.trim())
      .map((path) => path.trim().replace(/^\.\//, ''));
  } catch { return []; }
}

function sameMap(a, b) {
  const paths = Object.keys(a);
  return paths.length === Object.keys(b).length && paths.every((path) => a[path] === b[path]);
}

const userContent = (text, attachment) => (attachment?.dataUrl
  ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: attachment.dataUrl } }]
  : text);

const assistantTurn = (message) => {
  const turn = { role: 'assistant', content: message.content || null };
  for (const field of ['reasoning_content', 'reasoning', 'reasoning_details']) {
    if (message[field] != null) turn[field] = message[field];
  }
  if (message.tool_calls?.length) turn.tool_calls = message.tool_calls;
  return turn;
};

// Forward thinking markers, live code/file streaming, and immediate tool-start
// status updates so the preview mockup shows what the AI is doing right away.
const forwardChunks = (onChunk, { firstBuild = false } = {}) => (chunk, kind) => {
  if (!onChunk) return;
  if (
    kind === 'thinking_start' || kind === 'thinking_end' || kind === 'reasoning'
    || kind === 'edit_stream' || kind === 'edit_stream_reset' || kind === 'live_page'
  ) {
    onChunk(chunk, kind);
    return;
  }
  if (kind === 'tool_start') {
    onChunk(describeCodebaseToolCall({ function: { name: chunk } }, { firstBuild }), 'status');
  }
};

// opts: { prompt, files, assets, meta, chatHistory, onChunk, signal, attachment,
//   isAsk, isAutoFix, firstBuild, maxReadOnlyTurns, buildCheck(files, assets, { diagnostics }) -> Promise<{ errors }> }
// Returns { files, assets, editMode, editSummary, reply, buildErrors }.
export async function generateCodebaseEdit(options) {
  if (!options.isAsk && !options.isAutoFix) {
    options.onChunk?.(
      options.askClarifyingQuestions && options.firstBuild
        ? 'Analyzing requirements…'
        : options.firstBuild
          ? 'Planning your app…'
          : 'Reviewing your request…',
      'status',
    );
  }
  // A question typed in Build mode gets the read-only Ask loop instead of edits.
  const routedFromBuild = !options.isAsk && !options.isAutoFix
    && await isQuestionOnly({ prompt: options.prompt, chatHistory: options.chatHistory, signal: options.signal });
  if (routedFromBuild) {
    options = { ...options, isAsk: true, routedFromBuild, onChunk: asRoutedAnswerChunks(options.onChunk) };
    options.onChunk?.('Answering your question…', 'status');
  }
  const diagnostics = createCodebaseDiagnostics(options.isAsk ? 'ask' : 'edit', {
    projectId: options.projectId, entry: options.meta?.entry, isAutoFix: Boolean(options.isAutoFix),
  });
  diagnostics.info('Started', {
    fileCount: Object.keys(options.files).length,
    assetCount: Object.keys(options.assets || {}).length,
    maxTurns: options.isAsk ? MAX_CODEBASE_ASK_TURNS : (loadBuildStepLimit() ?? 'unlimited'),
    maxBuildRepairs: MAX_BUILD_REPAIRS,
  });
  try {
    const result = await runCodebaseEdit({ ...options, diagnostics });
    diagnostics.info('Completed', {
      changedFiles: changedProjectPaths(result.files, result.assets, options.files, options.assets || {}),
    });
    return result;
  } catch (error) {
    if (error?.name === 'AbortError') diagnostics.info('Cancelled');
    else diagnostics.error('Failed; previous version kept', { error });
    throw error;
  }
}

async function runCodebaseEdit({
  prompt, files, assets = {}, meta, chatHistory = [], onChunk = null, signal = null,
  attachment = null, isAsk = false, routedFromBuild = false, isAutoFix = false, firstBuild = false,
  askClarifyingQuestions = false, studioNote = '', buildCheck, diagnostics,
  // The user's reasoning setting, used for edit turns; Ask answers stay off.
  reasoningEffort = 'none',
  // Import preparation bounds reviewing before it requires an actual edit.
  // Ordinary editing and Ask mode keep their existing behavior.
  maxReadOnlyTurns = 0, mcp = null,
}) {
  const status = (text) => onChunk?.(text, 'status');
  if (!isAsk && !isAutoFix && askClarifyingQuestions && firstBuild) {
    status('Analyzing requirements…');
    try {
      const clarifying = await generateClarifyingQuestion({
        prompt,
        currentCode: '',
        chatHistory,
        signal,
        studioMode: 'app',
      });
      if (clarifying) {
        return {
          files,
          assets,
          editMode: 'clarify',
          editSummary: prompt,
          reply: clarifying.reply,
          ...(clarifying.questions ? { clarifyingQuestions: clarifying.questions } : {}),
          buildErrors: [],
        };
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      diagnostics.warn('Clarification check failed; proceeding with generation', { error: err });
    }
  }
  if (!isAsk && !isAutoFix) {
    status(firstBuild ? 'Planning your app…' : 'Reviewing your request…');
  }
  const context = formatCodebaseContext(files, assets, meta);
  // Web search (the Tavily connector, or the AI provider's own search when
  // the globe is on), in edits and Ask answers.
  const webSearch = startWebSearch({ signal });
  const basePrompt = isAsk ? (routedFromBuild ? CODEBASE_ROUTED_ASK_PROMPT : CODEBASE_ASK_PROMPT) : CODEBASE_SYSTEM_PROMPT;
  await mcp?.discover();
  const systemPrompt = [basePrompt, !isAsk && firstBuild && CODEBASE_FIRST_BUILD_PROMPT, webSearch?.guidance,
    mcp?.guidance()].filter(Boolean).join('\n\n') + (isAsk ? REACTION_NOTE : '');
  const messages = [
    { role: 'system', content: systemPrompt },
    ...chatHistory,
    { role: 'user', content: userContent(`${context}\n\n## Request\n${prompt}`, attachment) },
  ];
  let state = { files, assets };

  if (isAsk) {
    for (let turn = 1; turn <= MAX_CODEBASE_ASK_TURNS; turn++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const last = turn === MAX_CODEBASE_ASK_TURNS;
      const askTools = [...CODEBASE_READ_TOOLS, ...(webSearch ? webSearch.tools() : []), ...(mcp?.tools() || [])];
      let streamed = '';
      const message = await requestModelText({
        messages,
        tools: last ? null : askTools,
        signal,
        askMode: true,
        reasoningEffort: 'none',
        onChunk: (chunk, kind) => {
          if (kind !== 'content') return;
          streamed += chunk;
          onChunk?.(chunk, 'content');
        },
      });
      messages.push(assistantTurn(message));
      if (!message.tool_calls?.length) {
        return { ...state, editMode: 'ask', editSummary: prompt, reply: (streamed || message.content || '').trim() };
      }
      if (streamed) onChunk?.('', 'clear_reply');
      for (const toolCall of message.tool_calls) {
        if (!last && mcp?.isCall(toolCall)) {
          const result = await mcp.execute(toolCall);
          messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
          continue;
        }
        status(describeCodebaseToolCall(toolCall, { firstBuild }));
        const allowed = CODEBASE_READ_TOOLS.some((t) => t.function.name === toolCall.function?.name);
        const { result } = webSearch?.isCall(toolCall)
          ? { result: await webSearch.execute(toolCall) }
          : allowed
          ? executeCodebaseTool(state, toolCall)
          : { result: { success: false, error: 'Read-only mode: this tool is not available.' } };
        messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
      }
    }
    return { ...state, editMode: 'ask', editSummary: prompt, reply: 'Sorry, I couldn\'t finish looking into that. Try asking a narrower question.' };
  }

  // A short acknowledgement first, so the chat responds while tools run.
  let intro = '';
  if (!isAutoFix) {
    try {
      intro = await generateChatReply({ prompt, currentCode: firstBuild ? '' : 'codebase', onChunk, signal, studioMode: 'codebase', attachment });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      diagnostics.warn('Acknowledgement failed; continuing edits', { error: err });
    }
    if (studioNote) onChunk?.(`${intro ? '\n\n' : ''}${studioNote}`, 'reply');
  }
  const introParts = [intro, studioNote].filter(Boolean);

  let changed = false;
  let nudged = false;
  let repairs = 0;
  let buildErrors = [];
  let completionText = '';
  let completed = false;
  let editRecoveries = 0;
  const pendingFailures = new Map();
  let buildChecks = 0;
  let readOnlyTurns = 0;
  let forcedEditAttempts = 0;

  const runBuildCheck = async () => {
    if (!buildCheck) {
      diagnostics.warn('Build check skipped: no checker supplied');
      return [];
    }
    status('Checking that the project still builds…');
    const buildCheckNumber = ++buildChecks;
    const started = performance.now();
    diagnostics.info('Build check started', {
      buildCheckNumber, repairs,
      changedFiles: changedProjectPaths(state.files, state.assets, files, assets),
    });
    try {
      if (firstBuild && inspectProject(state.files, state.assets).meta.entry !== meta.entry) {
        return [{ message: `Keep ${meta.entry} as the module entry in index.html.` }];
      }
      const result = await buildCheck(state.files, state.assets, { diagnostics });
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const errors = result?.errors || [];
      diagnostics[errors.length ? 'error' : 'info'](errors.length ? 'Build check failed' : 'Build check passed', {
        buildCheckNumber, durationMs: Math.round(performance.now() - started), errors,
      });
      return errors;
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      if (err?.isNonRepairable) throw err;
      diagnostics.error('Build checker threw', { buildCheckNumber, error: err });
      return [{ message: String(err?.message || err) }];
    }
  };

  // The user's step limit (Settings → AI); none by default. The read-only and
  // repair guards below still stop a loop that makes no progress.
  const maxTurns = loadBuildStepLimit() ?? Infinity;
  for (let turn = 1; turn <= maxTurns; turn++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (turn === 1) status(firstBuild ? 'Building your app…' : 'Looking through your project\'s files…');
    else if (!pendingFailures.size && !buildErrors.length) status(firstBuild ? 'Writing your app…' : 'Preparing your changes…');
    const requireEdit = maxReadOnlyTurns > 0 && readOnlyTurns >= maxReadOnlyTurns
      && (!changed || buildErrors.length > 0) && !pendingFailures.size;
    const extraTools = [...(webSearch ? webSearch.tools() : []), ...(mcp?.tools() || [])];
    const availableTools = requireEdit ? CODEBASE_TOOLS.filter((tool) => MUTATION_TOOLS.has(tool.function.name))
      : [...CODEBASE_TOOLS, ...extraTools];
    if (requireEdit) {
      if (++forcedEditAttempts > 3) {
        throw new Error('The AI kept reviewing the site without applying the required changes. Your uploaded files are unchanged. Try preparing the site again.');
      }
      status('Preparing changes to make your site work without settings…');
      diagnostics.info('Review limit reached; requiring edits', { turn, readOnlyTurns });
      messages.push({ role: 'user', content: 'You have reviewed the project without making the required changes. Apply an actual edit now using the current source supplied in the request and tool results. Use apply_surgical_edits or apply_file_changes to replace the environment-dependent behavior with a working standalone implementation. Read tools are temporarily unavailable; reuse the file contents you already have. Do not repeat unchanged content or claim completion without editing.' });
    }
    diagnostics.info('Requesting model turn', { turn, repairs, pendingFailures: [...pendingFailures.keys()] });
    const modelStarted = performance.now();
    const message = await requestModelText({
      messages,
      onChunk: forwardChunks(onChunk, { firstBuild }),
      tools: availableTools,
      tool_choice: turn === 1 || requireEdit ? 'required' : 'auto',
      signal,
      reasoningEffort,
    });
    diagnostics.info('Model turn received', {
      turn, durationMs: Math.round(performance.now() - modelStarted),
      tools: (message.tool_calls || []).map((call) => call.function?.name),
      finishReason: message.finish_reason,
    });
    messages.push(assistantTurn(message));

    if (!message.tool_calls?.length) {
      if (pendingFailures.size) {
        if (editRecoveries++ >= MAX_EDIT_RECOVERIES) {
          throw new Error('Some requested edits could not be applied. Your previous version has been kept. Try a more specific change.');
        }
        status('Retrying edits that did not apply…');
        diagnostics.warn('Retrying failed edits', { turn, editRecoveries, failures: [...pendingFailures.entries()] });
        messages.push({ role: 'user', content: `Some requested changes failed and must be retried before finishing. Read the current source and retry the failed operation:\n${[...new Set(pendingFailures.values())].join('\n')}` });
        continue;
      }
      if (!changed) {
        if (nudged) throw new Error('The AI did not make any change to the project.');
        nudged = true;
        diagnostics.warn('Model finished without changes; requesting edits', { turn });
        messages.push({ role: 'user', content: 'Use the tools to make the requested change (search_files / read_file, then apply_surgical_edits or apply_file_changes).' });
        continue;
      }
      if (buildErrors.length && repairs < MAX_BUILD_REPAIRS) {
        repairs++;
        status('Fixing build errors…');
        diagnostics.warn('Requesting build repair', { turn, repair: repairs, maxBuildRepairs: MAX_BUILD_REPAIRS, errors: buildErrors });
        messages.push({ role: 'user', content: buildRepairInstruction(buildErrors) });
        continue;
      }
      completionText = message.content?.trim() || '';
      completed = true;
      break;
    }

    let changedThisTurn = false;
    for (const toolCall of message.tool_calls) {
      if (!requireEdit && mcp?.isCall(toolCall)) {
        const result = await mcp.execute(toolCall);
        messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
        continue;
      }
      status(describeCodebaseToolCall(toolCall, { firstBuild }));
      const allowed = availableTools.some((tool) => tool.function.name === toolCall.function?.name);
      const outcome = webSearch?.isCall(toolCall) && !requireEdit
        ? { state, applied: false, result: await webSearch.execute(toolCall) }
        : !requireEdit || allowed ? executeCodebaseTool(state, toolCall)
        : { state, applied: false, result: { success: false, error: 'This tool is temporarily unavailable. Apply the requested edits using the file contents already provided.' } };
      diagnostics[outcome.result.success === false ? 'warn' : 'info']('Tool result', { turn, ...toolDiagnostic(toolCall, outcome) });
      state = outcome.state;
      if (outcome.applied) { changed = true; changedThisTurn = true; }
      if (MUTATION_TOOLS.has(toolCall.function?.name)) {
        const paths = mutationPaths(toolCall);
        if (!outcome.result.success) {
          for (const path of paths.length ? paths : ['*']) pendingFailures.set(path, outcome.result.error);
        } else if (outcome.applied) {
          for (const path of paths) pendingFailures.delete(path);
          pendingFailures.delete('*');
        }
      }
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(outcome.result) });
    }
    readOnlyTurns = changedThisTurn || pendingFailures.size ? 0 : readOnlyTurns + 1;
    if (changedThisTurn) forcedEditAttempts = 0;
    if (changedThisTurn) {
      buildErrors = await runBuildCheck();
      if (buildErrors.length && repairs < MAX_BUILD_REPAIRS) {
        repairs++;
        diagnostics.warn('Requesting build repair', { turn, repair: repairs, maxBuildRepairs: MAX_BUILD_REPAIRS, errors: buildErrors });
        messages.push({ role: 'user', content: buildRepairInstruction(buildErrors) });
      } else if (buildErrors.length) {
        diagnostics.error('Build repair limit reached', { turn, repairs, maxBuildRepairs: MAX_BUILD_REPAIRS, errors: buildErrors });
      }
    }
  }

  if (pendingFailures.size) {
    throw new Error('Some requested edits could not be applied. Your previous version has been kept. Try a more specific change.');
  }
  if (!changed || (sameMap(files, state.files) && sameMap(assets, state.assets))) {
    throw new Error('The AI did not make any change to the project.');
  }
  // App.jsx saves every returned surgical result. Throw before returning if
  // repairs fail, so an invalid or partially applied attempt never becomes
  // the user's current version. The original maps were never mutated.
  if (buildErrors.length) {
    diagnostics.error('Unresolved build errors', { buildChecks, repairs, errors: buildErrors });
    const details = buildErrors.slice(0, 3).map((e) => e.message || e.text || 'Unknown build error').join('\n');
    throw new Error(`The edits could not pass the project build check. Your previous version has been kept.\n${details}`);
  }

  if (!completed) {
    diagnostics.error('Model turn limit reached', { maxTurns, buildChecks, repairs });
    throw new Error(`${stepLimitMessage(maxTurns)} Your previous version has been kept.`);
  }

  const editMode = firstBuild ? 'full-generation' : 'surgical';
  let reply = [...introParts, completionText].filter(Boolean).join('\n\n');
  // The model's own closing line is one sentence, so when the changes left
  // something for the user to fill in, the summary call writes the setup steps.
  const setupHints = isAutoFix ? [] : findSetupHints(files, state.files);
  if (!isAutoFix && (!completionText || setupHints.length)) {
    status('Writing a summary of the changes…');
    const completion = await generateCompletionReply({
      prompt, editMode, studioMode: 'codebase', signal, changes: describeFileChanges(files, state.files), setupHints,
    });
    onChunk?.(`${introParts.length ? '\n\n' : ''}${completion}`, 'reply');
    reply = [...introParts, completion].filter(Boolean).join('\n\n');
  } else if (completionText) {
    onChunk?.(`${introParts.length ? '\n\n' : ''}${completionText}`, 'reply');
  }

  return {
    files: state.files,
    assets: state.assets,
    editMode,
    editSummary: prompt,
    reply: reply || undefined,
    buildErrors,
  };
}

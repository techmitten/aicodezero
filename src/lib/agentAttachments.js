// Files the user attaches to an Agent message (components/AgentWorkspace.jsx,
// and the home page's composer, which hands them to it). Every file goes to
// the chat's computer as it is (uploadInputFile in agent.js); an image is
// also shown to the model, made smaller (agentContext.js bounds its size).
import { compressImageDataUrl } from './attachments.js';
import { MAX_IMAGE_CHARS, MAX_MESSAGE_IMAGES } from '../../electron/server/agentContext.js';

export const MAX_AGENT_ATTACHMENTS = 10;
// A text file's content is checked against the Terms of Use before it is
// sent, in pieces, so text files have a lower limit than other files.
export const MAX_AGENT_TEXT_BYTES = 4 * 1024 * 1024;
export const MAX_AGENT_FILE_BYTES = 10 * 1024 * 1024;
export { MAX_MESSAGE_IMAGES };

export const formatFileSize = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// Formats a browser can draw, and so make smaller for the model.
const VIEWABLE = /^image\/(?:png|jpeg|webp|gif|bmp|avif)$/;
// Tried in order until the image is small enough.
const IMAGE_STEPS = [[1600, 0.85], [1280, 0.8], [1024, 0.75], [768, 0.7], [512, 0.7]];

// -> a JPEG data URL of the image, small enough to send, or '' if the
// browser can't draw it (then it only goes to the computer).
const imageForModel = async (file) => {
  if (typeof document === 'undefined' || !VIEWABLE.test(file.type)) return '';
  const url = URL.createObjectURL(file);
  try {
    for (const [maxDimension, quality] of IMAGE_STEPS) {
      const dataUrl = await compressImageDataUrl(url, { maxDimension, quality });
      if (dataUrl.length <= MAX_IMAGE_CHARS) return dataUrl;
    }
    return '';
  } catch {
    return '';
  } finally {
    URL.revokeObjectURL(url);
  }
};

const decoder = typeof TextDecoder === 'undefined' ? null : new TextDecoder('utf-8', { fatal: true });

// A UTF-8 file without NUL characters is text. -> its text, or null.
const asText = (bytes) => {
  try {
    const text = decoder.decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
};

// Reads one picked or pasted file. -> { name, size, text } for a text file,
// { name, size, bytes, image } for any other ('' image when it isn't one the
// model can see). Throws an Error whose message tells the user what's wrong.
export async function readAgentAttachment(file) {
  const name = file.name || 'attachment';
  if (file.size > MAX_AGENT_FILE_BYTES) {
    throw new Error(`${name} is too large (limit ${formatFileSize(MAX_AGENT_FILE_BYTES)}).`);
  }
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error(`Could not read ${name}.`);
  }
  const image = file.type.startsWith('image/') && file.type !== 'image/svg+xml';
  const text = image ? null : asText(bytes);
  if (text !== null) {
    if (file.size > MAX_AGENT_TEXT_BYTES) {
      throw new Error(`${name} is too large (text files up to ${formatFileSize(MAX_AGENT_TEXT_BYTES)}).`);
    }
    return { name, size: file.size, text };
  }
  return { name, size: file.size, bytes, image: image ? await imageForModel(file) : '' };
}

// Adds picked files to those already attached. -> { attachments, error }:
// the files that could be read, and what went wrong with the others.
export async function addAgentAttachments(current, picked) {
  const attachments = [...current];
  const errors = [];
  for (const file of picked) {
    if (attachments.length >= MAX_AGENT_ATTACHMENTS) {
      errors.push(`Up to ${MAX_AGENT_ATTACHMENTS} files can be attached to one message.`);
      break;
    }
    try {
      attachments.push(await readAgentAttachment(file));
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { attachments, error: errors.join(' ') };
}

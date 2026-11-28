import { useCallback, useEffect, useRef, useState } from 'react';
import { generateAiImage } from '../lib/aiImages';

// One AI image at a time, for My images' Generate box and the right-click
// menu: generate (cancellable), then keep the result as a preview until it is
// added or discarded. Nothing is saved here; the caller adds `result.file`.
export function useAiImageGenerator() {
  const [result, setResult] = useState(null); // { file, note, url, provider, model }
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const abortRef = useRef(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  // The preview's object URL goes with the result it belongs to.
  useEffect(() => () => { if (result?.url) URL.revokeObjectURL(result.url); }, [result]);

  const generate = useCallback(async ({ provider, prompt, aspect }) => {
    if (!String(prompt || '').trim()) {
      setError('Describe the image you want.');
      return null;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError('');
    setGenerating(true);
    setResult(null);
    try {
      const made = await generateAiImage({ provider, prompt: prompt.trim(), aspect, signal: controller.signal });
      if (controller.signal.aborted) return null;
      if (made.error) {
        setError(made.error);
        return null;
      }
      setResult(made);
      return made;
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setGenerating(false);
      }
    }
  }, []);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
  }, []);

  const discard = useCallback(() => setResult(null), []);

  return { result, generating, error, setError, generate, cancel, discard };
}

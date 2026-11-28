import { useState } from 'react';
import { CircleAlert, CircleCheck, Flag, Loader2, Sparkles } from 'lucide-react';
import { SelectMenu, FIELD_CLASS, PRIMARY_BUTTON, SECONDARY_BUTTON } from './SettingControls';
import { AI_IMAGE_ASPECTS, MAX_AI_IMAGE_PROMPT, aiImageProviderName, aiImageProvidersWithKey } from '../lib/aiImages';
import { useAiImageGenerator } from '../hooks/useAiImageGenerator';
import { requestAiImageReport } from '../lib/aiImageReport';

// Settings → Tools → My images → Generate with AI: describe an image, make it
// with one of the providers the AI Images extension has a key for, look at it,
// then add it to the project's My images (or discard it). Making an image is
// billed to the user's own account, so nothing is kept without that click.
export default function AiImageGenerate({ galleryProject, aiImages, imagesEnabled = true, onEnableImages }) {
  const providers = aiImageProvidersWithKey(aiImages);
  const [prompt, setPrompt] = useState('');
  const [provider, setProvider] = useState(aiImages.defaultProvider || providers[0]?.id || '');
  const [aspect, setAspect] = useState('1:1');
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState('');
  const { result, generating, error, setError, generate, cancel, discard } = useAiImageGenerator();

  const submit = (event) => {
    event.preventDefault();
    if (generating) return;
    setAdded('');
    generate({ provider, prompt, aspect });
  };

  const add = async () => {
    if (!result || adding) return;
    setAdding(true);
    setError('');
    try {
      const { images, errors } = await galleryProject.onAddFiles([result.file], { notes: [result.note], ai: [true] });
      if (!images?.[0]) {
        setError(errors?.[0] || 'The image couldn’t be added to My images.');
        return;
      }
      // As with Pixabay photos: the AI should be able to use what was added.
      if (!imagesEnabled) onEnableImages?.();
      setAdded(imagesEnabled ? images[0].name : `${images[0].name}. My images was switched on so the AI can use it`);
      discard();
    } finally {
      setAdding(false);
    }
  };

  return (
    <form id="images-ai-generate" onSubmit={submit} className="mt-3 space-y-3 rounded-xl border border-slate-200 p-3">
      <div className="space-y-1">
        <label htmlFor="ai-image-prompt" className="block text-sm font-semibold text-slate-900">Describe the image</label>
        <textarea
          id="ai-image-prompt"
          rows={3}
          maxLength={MAX_AI_IMAGE_PROMPT}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder="e.g. A cozy bakery counter with fresh bread, warm morning light, photo"
          className={`${FIELD_CLASS} resize-y`}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {providers.length > 1 && (
          <div className="flex items-center gap-2">
            <span id="ai-image-provider" className="text-xs font-semibold text-slate-700">Provider</span>
            <SelectMenu
              label="Provider"
              labelledBy="ai-image-provider"
              value={provider}
              onChange={setProvider}
              options={providers.map((p) => ({ value: p.id, label: p.name }))}
            />
          </div>
        )}
        <div className="flex items-center gap-2">
          <span id="ai-image-aspect" className="text-xs font-semibold text-slate-700">Shape</span>
          <SelectMenu label="Shape" labelledBy="ai-image-aspect" value={aspect} onChange={setAspect} options={AI_IMAGE_ASPECTS} />
        </div>
        <div className="ml-auto flex gap-2">
          {generating && <button type="button" onClick={cancel} className={SECONDARY_BUTTON}>Stop</button>}
          <button type="submit" className={PRIMARY_BUTTON} disabled={generating || !prompt.trim()}>
            {generating ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
            {generating ? 'Generating…' : 'Generate'}
          </button>
        </div>
      </div>
      {generating && (
        <p role="status" className="text-xs text-slate-600">{`${aiImageProviderName(provider)} is making your image. This can take up to a minute.`}</p>
      )}
      {result && (
        <div className="space-y-2">
          <img src={result.url} alt={prompt} className="max-h-64 w-auto max-w-full rounded-lg border border-slate-200" />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-600">{`Made with ${aiImageProviderName(result.provider)}.`}</span>
            <button
              type="button"
              onClick={() => requestAiImageReport({ src: result.url, source: 'ai-images', provider: aiImageProviderName(result.provider), prompt })}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 hover:bg-rose-500/10 hover:text-rose-700"
            >
              <Flag size={13} aria-hidden="true" />
              Report
            </button>
            <button type="button" onClick={discard} className={`${SECONDARY_BUTTON} ml-auto`} disabled={adding}>Discard</button>
            <button
              type="button"
              onClick={add}
              className={PRIMARY_BUTTON}
              disabled={adding || galleryProject.isGenerating}
              title={galleryProject.isGenerating ? 'Wait for the current build to finish.' : undefined}
            >
              {adding && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
              Add to My images
            </button>
          </div>
        </div>
      )}
      {added && (
        <p role="status" className="inline-flex items-start gap-1.5 text-xs text-emerald-600">
          <CircleCheck size={14} className="mt-px shrink-0" aria-hidden="true" />
          {`Added to My images as ${added}.`}
        </p>
      )}
      {error && (
        <p role="alert" className="inline-flex items-start gap-1.5 text-xs text-red-600">
          <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />{error}
        </p>
      )}
    </form>
  );
}

import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, ImagePlus, Loader2, Trash2 } from 'lucide-react';
import Modal, { ModalCloseButton } from '../Modal';
import { FIELD_CLASS, PRIMARY_BUTTON, SECONDARY_BUTTON, SelectMenu } from '../SettingControls';
import {
  MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH, MAX_PROJECT_NAME_LENGTH, MAX_SCREENSHOTS, MAX_URL_LENGTH,
  MIN_SCREENSHOTS, SUBMISSION_KINDS, categoriesFor, sendStoreSubmission, validateStoreSubmission,
} from '../../lib/store/submit';
import { makeStoreIcon, makeStoreScreenshot } from '../../lib/store/images';

const LABEL_CLASS = 'block text-sm font-semibold text-slate-900';

// "Submit to the App Store": sends a published project to the AI Code Zero team
// for review (lib/store/submit.js). Opened from the App Store and from Publish,
// which pre-fills the address. Sits above whichever modal opened it, and
// Escape closes only this dialog.
export default function StoreSubmitModal({ onClose, initialUrl = '', initialProjectName = '', initialKind = '', zIndex = 80 }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [projectName, setProjectName] = useState(initialProjectName);
  const [projectUrl, setProjectUrl] = useState(initialUrl);
  const [kind, setKind] = useState(SUBMISSION_KINDS.some((option) => option.key === initialKind) ? initialKind : '');
  const [category, setCategory] = useState('');
  const [secondaryCategory, setSecondaryCategory] = useState('');
  const [description, setDescription] = useState('');
  const [consent, setConsent] = useState(false);
  // Data URLs of the picked images (lib/store/images.js), sent as base64.
  const [icon, setIcon] = useState('');
  const [screenshots, setScreenshots] = useState([]);
  // '' | 'icon' | 'screenshots': which picker is reading files.
  const [reading, setReading] = useState('');
  const [imageError, setImageError] = useState('');
  // A category dropdown is open: Escape closes it before the dialog.
  const [selectOpen, setSelectOpen] = useState(false);
  const iconInputRef = useRef(null);
  const screenshotInputRef = useRef(null);
  // Bot protection (see lib/aicodezeroInbox.js): a honeypot people never see,
  // and when the form opened, to catch sends faster than anyone could type.
  const [botcheck, setBotcheck] = useState(false);
  const [openedAt] = useState(() => Date.now());
  // idle | sending | sent | error
  const [state, setState] = useState('idle');
  const [message, setMessage] = useState('');
  const abortRef = useRef(null);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || selectOpen) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, selectOpen]);

  // Closing mid-send drops the submission instead of updating an unmounted dialog.
  useEffect(() => () => abortRef.current?.abort(), []);

  // A different kind means a different category list: drop any choice that
  // no longer applies.
  const chooseKind = (nextKind) => {
    setKind(nextKind);
    const categories = categoriesFor(nextKind);
    if (!categories.includes(category)) setCategory('');
    if (!categories.includes(secondaryCategory) || secondaryCategory === category) setSecondaryCategory('');
  };

  const chooseCategory = (nextCategory) => {
    setCategory(nextCategory);
    if (secondaryCategory === nextCategory) setSecondaryCategory('');
  };

  const fields = { name, email, projectName, projectUrl, kind, description, category, secondaryCategory, icon, screenshots, consent };

  const pickIcon = async (event) => {
    const file = event.target.files?.[0];
    // Let the same file be picked again after a failure.
    event.target.value = '';
    if (!file) return;
    setReading('icon');
    setImageError('');
    try {
      setIcon(await makeStoreIcon(file));
    } catch (error) {
      setImageError(error.message);
    } finally {
      setReading('');
    }
  };

  const pickScreenshots = async (event) => {
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (!files.length) return;
    const room = MAX_SCREENSHOTS - screenshots.length;
    if (room <= 0) {
      setImageError(`You can add up to ${MAX_SCREENSHOTS} screenshots.`);
      return;
    }
    setReading('screenshots');
    setImageError(files.length > room ? `Only the first ${room} were added: the limit is ${MAX_SCREENSHOTS} screenshots.` : '');
    const added = [];
    for (const file of files.slice(0, room)) {
      try {
        added.push(await makeStoreScreenshot(file));
      } catch (error) {
        setImageError(error.message);
      }
    }
    if (added.length) setScreenshots((current) => [...current, ...added].slice(0, MAX_SCREENSHOTS));
    setReading('');
  };

  const removeScreenshot = (index) => {
    setImageError('');
    setScreenshots((current) => current.filter((_, i) => i !== index));
  };

  const submit = async (event) => {
    event.preventDefault();
    const problem = validateStoreSubmission(fields);
    if (problem) {
      setState('error');
      setMessage(problem);
      return;
    }
    setState('sending');
    setMessage('');
    abortRef.current = new AbortController();
    const result = await sendStoreSubmission(
      { ...fields, botcheck, openedAt },
      { signal: abortRef.current.signal },
    );
    if (abortRef.current?.signal.aborted) return;
    setState(result.ok ? 'sent' : 'error');
    setMessage(result.message);
  };

  const sending = state === 'sending';
  const busy = sending || Boolean(reading);
  return (
    <Modal
      zIndex={zIndex}
      cardClass="w-full max-w-md xl:max-w-lg bg-surface rounded-2xl shadow-xl border border-slate-200 overflow-hidden animate-scale-in flex flex-col max-h-[calc(100dvh-2rem)] sm:max-h-[90vh]"
      cardProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'store-submit-title' }}
    >
      <div className="shrink-0 px-6 py-5 border-b border-slate-100 flex items-center justify-between">
        <h2 id="store-submit-title" className="text-base 2xl:text-lg font-semibold text-slate-900">
          Submit to the App Store
        </h2>
        <ModalCloseButton onClick={onClose} />
      </div>
      {state === 'sent' ? (
        <>
          <div className="p-6 text-sm leading-relaxed text-slate-700">
            <p role="status" className="flex items-start gap-2 font-semibold text-emerald-600">
              <CircleCheck size={18} className="mt-px shrink-0" aria-hidden="true" />{message}
            </p>
            <p className="mt-2">
              We look at every submission. If it&rsquo;s approved, we&rsquo;ll email you at {email.trim()} before it appears in the App Store.
            </p>
          </div>
          <div className="shrink-0 bg-slate-50 px-6 py-4 flex justify-end">
            <button type="button" onClick={onClose} autoFocus className={PRIMARY_BUTTON}>Done</button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
          <div className="p-6 space-y-4 overflow-y-auto text-sm text-slate-700">
            <p className="text-xs leading-snug text-slate-600">
              Built something you&rsquo;re proud of? Send us its public link. The AI Code Zero team reviews every
              submission. Approved projects appear in the App Store, where anyone can install them as an app.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="store-submit-name" className={LABEL_CLASS}>Your name</label>
                <input
                  id="store-submit-name"
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={MAX_NAME_LENGTH}
                  autoComplete="name"
                  autoFocus
                  className={FIELD_CLASS}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="store-submit-email" className={LABEL_CLASS}>Your email</label>
                <input
                  id="store-submit-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  placeholder="So we can reply"
                  className={FIELD_CLASS}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="store-submit-project" className={LABEL_CLASS}>Project name</label>
              <input
                id="store-submit-project"
                type="text"
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
                maxLength={MAX_PROJECT_NAME_LENGTH}
                placeholder="For example, Ray’s Barber Shop"
                className={FIELD_CLASS}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="store-submit-url" className={LABEL_CLASS}>Published link</label>
              <input
                id="store-submit-url"
                type="url"
                inputMode="url"
                value={projectUrl}
                onChange={(event) => setProjectUrl(event.target.value)}
                maxLength={MAX_URL_LENGTH}
                placeholder="https://my-project.surge.sh"
                aria-describedby="store-submit-url-hint"
                className={FIELD_CLASS}
              />
              <p id="store-submit-url-hint" className="text-xs leading-snug text-slate-500">
                Where anyone can open it. Not published yet? Use <span className="font-medium">Publish</span> in the
                workspace to put it online for free.
              </p>
            </div>
            <fieldset className="space-y-1.5">
              <legend className={LABEL_CLASS}>It&rsquo;s a&hellip;</legend>
              <div className="flex flex-wrap gap-2 pt-1">
                {SUBMISSION_KINDS.map((option) => (
                  <label
                    key={option.key}
                    className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-indigo-400/60 ${
                      kind === option.key ? 'border-indigo-500 bg-indigo-50 text-slate-900' : 'border-slate-300 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <input
                      type="radio"
                      name="store-submit-kind"
                      value={option.key}
                      checked={kind === option.key}
                      onChange={() => chooseKind(option.key)}
                      className="accent-brand"
                    />
                    {option.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="store-submit-category" className={LABEL_CLASS}>Category</label>
                <SelectMenu
                  id="store-submit-category"
                  label="Category"
                  value={category}
                  onChange={chooseCategory}
                  options={categoriesFor(kind).map((name) => ({ value: name, label: name }))}
                  fullWidth
                  searchable
                  placeholder={kind ? 'Choose a category' : 'Choose App or Game first'}
                  searchPlaceholder="Search categories…"
                  disabled={!kind}
                  onOpenChange={setSelectOpen}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="store-submit-secondary-category" className={LABEL_CLASS}>
                  Second category <span className="font-normal text-slate-500">(optional)</span>
                </label>
                <SelectMenu
                  id="store-submit-secondary-category"
                  label="Second category"
                  value={secondaryCategory}
                  onChange={setSecondaryCategory}
                  options={[
                    { value: '', label: 'None' },
                    ...categoriesFor(kind)
                      .filter((name) => name !== category)
                      .map((name) => ({ value: name, label: name })),
                  ]}
                  fullWidth
                  searchable
                  searchPlaceholder="Search categories…"
                  disabled={!kind}
                  onOpenChange={setSelectOpen}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="store-submit-description" className={LABEL_CLASS}>
                Tell us about it
              </label>
              <textarea
                id="store-submit-description"
                rows={3}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={MAX_DESCRIPTION_LENGTH}
                placeholder="What it does, and the prompt you started from"
                className={`${FIELD_CLASS} resize-y`}
              />
            </div>
            <div className="space-y-1.5">
              <span id="store-submit-icon-title" className={LABEL_CLASS}>Icon image</span>
              <div className="flex items-center gap-3">
                <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                  {icon
                    ? <img src={icon} alt="" className="h-full w-full object-contain" />
                    : <ImagePlus size={20} className="text-slate-400" aria-hidden="true" />}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={iconInputRef}
                      type="file"
                      accept="image/*"
                      onChange={pickIcon}
                      className="hidden"
                      aria-labelledby="store-submit-icon-title"
                    />
                    <button
                      type="button"
                      onClick={() => iconInputRef.current?.click()}
                      disabled={busy}
                      className={`${SECONDARY_BUTTON} py-1 text-xs`}
                    >
                      {reading === 'icon' && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                      {icon ? 'Change icon…' : 'Choose icon…'}
                    </button>
                    {icon && (
                      <button
                        type="button"
                        onClick={() => { setImageError(''); setIcon(''); }}
                        disabled={busy}
                        aria-label="Remove icon image"
                        className="rounded-md p-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50"
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <p className="text-xs leading-snug text-slate-500">
                    Square works best. It&rsquo;s shown in the App Store.
                  </p>
                </div>
              </div>
            </div>
            <div className="space-y-1.5">
              <span id="store-submit-screenshots-title" className={LABEL_CLASS}>Screenshots</span>
              {screenshots.length > 0 && (
                <ul className="flex flex-wrap gap-2 pt-1">
                  {screenshots.map((image, index) => (
                    <li key={index} className="relative">
                      <img
                        src={image}
                        alt={`Screenshot ${index + 1}`}
                        className="h-20 w-20 rounded-lg border border-slate-200 bg-slate-50 object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => removeScreenshot(index)}
                        disabled={busy}
                        aria-label={`Remove screenshot ${index + 1}`}
                        className="absolute -right-1.5 -top-1.5 rounded-full border border-slate-200 bg-white p-1 text-slate-600 shadow-sm transition-colors hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50"
                      >
                        <Trash2 size={11} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex items-center gap-2 pt-1">
                <input
                  ref={screenshotInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={pickScreenshots}
                  className="hidden"
                  aria-labelledby="store-submit-screenshots-title"
                  aria-describedby="store-submit-screenshots-hint"
                />
                <button
                  type="button"
                  onClick={() => screenshotInputRef.current?.click()}
                  disabled={busy || screenshots.length >= MAX_SCREENSHOTS}
                  className={`${SECONDARY_BUTTON} py-1 text-xs`}
                >
                  {reading === 'screenshots' && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                  Add screenshots…
                </button>
                <span className="text-xs text-slate-500">{screenshots.length} of {MAX_SCREENSHOTS}</span>
              </div>
              <p id="store-submit-screenshots-hint" className="text-xs leading-snug text-slate-500">
                At least {MIN_SCREENSHOTS}, so people can see what it looks like. Portrait or landscape.
              </p>
            </div>
            {imageError && (
              <p role="alert" className="flex items-start gap-1.5 text-xs text-red-600">
                <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />{imageError}
              </p>
            )}
            <label className="flex items-start gap-2.5 text-xs leading-snug text-slate-700">
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-brand"
              />
              <span>
                I made this project, and AI Code Zero may copy it, its name and a screenshot into the App Store for anyone to use and install, credited to my name.
              </span>
            </label>
            {/* Honeypot: clipped out of view rather than display:none, which
                some bots skip; hidden from screen readers and the Tab order. */}
            <div aria-hidden="true" className="sr-only">
              <label htmlFor="store-submit-botcheck">Leave this unticked</label>
              <input
                id="store-submit-botcheck"
                type="checkbox"
                name="botcheck"
                tabIndex={-1}
                autoComplete="off"
                checked={botcheck}
                onChange={(event) => setBotcheck(event.target.checked)}
              />
            </div>
            <p className="text-xs leading-snug text-slate-600">
              Only what you enter here is sent, through the Web3Forms email service. Images are converted to
              base64 and emailed with it. Your email is never shown publicly.
            </p>
            {state === 'error' && message && (
              <p role="alert" className="flex items-start gap-1.5 text-xs text-red-600">
                <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />{message}
              </p>
            )}
          </div>
          <div className="shrink-0 bg-slate-50 px-6 py-4 flex justify-end gap-2">
            <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>Cancel</button>
            <button type="submit" disabled={busy} className={PRIMARY_BUTTON}>
              {sending ? 'Sending…' : reading ? 'Preparing images…' : 'Submit project'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

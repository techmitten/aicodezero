// `npm run dev` only. When the dev server restarts (or its config changes),
// Vite reloads the page, which would cut a running build off. Vite awaits its
// `vite:ws:disconnect` and `vite:beforeFullReload` listeners before reloading,
// so while a build runs this hook holds the reload and asks first. Without a
// build the reload goes ahead as usual. In production builds `import.meta.hot`
// is undefined and the hook does nothing.
import { useCallback, useEffect, useRef, useState } from 'react';

export default function useDevReloadGuard(isGenerating) {
  const [isAsking, setIsAsking] = useState(false);
  const isGeneratingRef = useRef(isGenerating);
  useEffect(() => { isGeneratingRef.current = isGenerating; }, [isGenerating]);
  // The held reload: one shared promise, since both events can fire.
  const heldRef = useRef(null);
  // Set once the user chose to reload, so the beforeunload prompt stays quiet.
  const reloadApprovedRef = useRef(false);

  const release = useCallback(() => {
    const held = heldRef.current;
    heldRef.current = null;
    held?.resolve();
  }, []);

  useEffect(() => {
    const hot = import.meta.hot;
    if (!hot) return undefined;
    const hold = () => {
      if (!isGeneratingRef.current) return undefined;
      if (!heldRef.current) {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        heldRef.current = { promise, resolve };
        setIsAsking(true);
      }
      return heldRef.current.promise;
    };
    hot.on('vite:ws:disconnect', hold);
    hot.on('vite:beforeFullReload', hold);
    return () => {
      hot.off('vite:ws:disconnect', hold);
      hot.off('vite:beforeFullReload', hold);
    };
  }, []);

  // The build finished (or was stopped): nothing is lost now, let Vite reload.
  useEffect(() => {
    if (!isGenerating && heldRef.current) release();
  }, [isGenerating, release]);

  const reloadNow = useCallback(() => {
    reloadApprovedRef.current = true;
    setIsAsking(false);
    release();
  }, [release]);

  // Keep building; the held reload runs once the build ends.
  const waitForBuild = useCallback(() => setIsAsking(false), []);

  // A finished build closes the dialog too (its reload is already on its way).
  return { isAsking: isAsking && isGenerating, reloadNow, waitForBuild, reloadApprovedRef };
}

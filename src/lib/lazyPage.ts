import { lazy, type ComponentType } from 'react';

/**
 * Pages load on demand, and every deploy renames their files. A tab opened
 * before the deploy still asks for the old names, which no longer exist, so
 * the page cannot load. The fix is the newest version of the app: reload
 * once, and the click lands on the same address with the new files.
 *
 * The reload is remembered for a short while, so a page that fails for any
 * other reason (offline, a broken build) shows the error screen instead of
 * reloading forever.
 */
const RELOADED_AT = 'engosoft.chunkReloadAt';
const RELOAD_WINDOW_MS = 30_000;
let reloading = false;

export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /dynamically imported module|Importing a module script failed|module script|ChunkLoadError|Loading (CSS )?chunk|preload CSS/i.test(text);
}

/** Reloads the page unless it was just reloaded for the same reason. Returns whether it did. */
export function reloadForNewVersion(): boolean {
  if (reloading) return true;
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT) || 0);
    if (Date.now() - last < RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  } catch {
    // Storage blocked: still reload once, the browser keeps no loop going without it.
  }
  reloading = true;
  window.location.reload();
  return true;
}

export function lazyPage<T extends ComponentType<any>>(loader: () => Promise<{ default: T }>) {
  return lazy(() =>
    loader().catch((error: unknown) => {
      // Never settles: the page is about to reload, keep the loading frame up until it does.
      // `reloading` also covers a reload Vite's preload handler (main.tsx) already started.
      if (reloading || (isChunkLoadError(error) && reloadForNewVersion())) return new Promise<{ default: T }>(() => {});
      throw error;
    })
  );
}

import { lazy, type ComponentType } from 'react';
import { reloadApp } from './appRecovery';

export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /dynamically imported module|Importing a module script failed|module script|ChunkLoadError|Loading (CSS )?chunk|preload CSS|Unable to preload/i.test(text);
}

export function lazyPage<T extends ComponentType<any>>(loader: () => Promise<{ default: T }>) {
  return lazy(() =>
    loader().catch((error: unknown) => {
      // Keep the loading frame visible while the browser opens the fresh HTML.
      if (isChunkLoadError(error) && reloadApp('route-asset')) return new Promise<{ default: T }>(() => {});
      throw error;
    })
  );
}

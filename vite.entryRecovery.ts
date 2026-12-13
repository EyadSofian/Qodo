import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

export function entryRecovery(): Plugin {
  return {
    name: 'qodo-entry-recovery',
    apply: 'build',
    transformIndexHtml(html) {
      const script = readFileSync(new URL('./src/lib/entryRecovery.js', import.meta.url), 'utf8');
      return html.replace('<!-- qodo-entry-recovery -->', () => `<script>${script}</script>`);
    },
  };
}

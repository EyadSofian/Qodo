/**
 * Tailwind for the standalone Qodo Chat build only: the workspace's theme,
 * scanned over the chat's own files, so the standalone bundle carries the
 * chat's classes and none of the rest of the workspace's.
 */
import base from './tailwind.config.js';

/** @type {import('tailwindcss').Config} */
export default {
  ...base,
  content: ['./src/chat/**/*.{ts,tsx,html}'],
};

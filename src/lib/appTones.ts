/**
 * App tones — how the workspace tells one app from the next
 * (docs/DESIGN_SYSTEM.md §٦ "أيقونات التطبيقات").
 *
 * Every tone is a family from the brand palette, so a shelf of apps is
 * colourful without leaving the identity. An app keeps one tone everywhere it
 * appears (home card, app switcher, framed-app bar, settings).
 *
 * Which tone an app gets:
 *   1. the one an admin picked in Settings (the swatches are these tones), or
 *   2. otherwise, the next in ROTATION by the app's place in the workspace
 *      order — so neighbours on the home screen never share a colour.
 * Colours stored on older records (teal, violet, navy…) are not tones and
 * fall through to the rotation.
 */

export type AppTone = 'brand' | 'accent' | 'success' | 'secondary' | 'warning' | 'info' | 'danger' | 'neutral';

export interface ToneColors {
  /** Filled tile behind a glyph. */
  solid: string;
  /** Glyph on `solid` (white, or a dark ink where white would not read). */
  onSolid: string;
  /** Secondary stroke of a glyph on `solid`. */
  onSolidSoft: string;
  /** Card / tile wash. */
  tint: string;
  /** Hairline on `tint`. */
  edge: string;
  /** Hover edge — a step stronger than `edge`. */
  strong: string;
  /** Readable text or arrow in the tone on white or on `tint`. */
  ink: string;
  /** Main glyph stroke on `tint`. */
  glyph: string;
  /** Supporting glyph stroke on `tint`. */
  glyphSoft: string;
}

export const APP_TONES: Record<AppTone, ToneColors> = {
  brand: { solid: '#0046FF', onSolid: '#FFFFFF', onSolidSoft: 'rgba(255,255,255,0.55)', tint: '#E8F5FF', edge: '#D5EDFF', strong: '#85C5FF', ink: '#0039D9', glyph: '#0046FF', glyphSoft: '#85C5FF' },
  accent: { solid: '#FF6600', onSolid: '#FFFFFF', onSolidSoft: 'rgba(255,255,255,0.6)', tint: '#FFF8EC', edge: '#FFEFD3', strong: '#FFC06D', ink: '#B34400', glyph: '#FF6600', glyphSoft: '#FFC06D' },
  success: { solid: '#27975C', onSolid: '#FFFFFF', onSolidSoft: 'rgba(255,255,255,0.55)', tint: '#EDF9F2', edge: '#D4F1E1', strong: '#78D1A1', ink: '#1E7A4A', glyph: '#27975C', glyphSoft: '#78D1A1' },
  secondary: { solid: '#001BB7', onSolid: '#FFFFFF', onSolidSoft: 'rgba(255,255,255,0.55)', tint: '#E5F0FF', edge: '#CFE3FF', strong: '#7DA3FF', ink: '#001BB7', glyph: '#001BB7', glyphSoft: '#7DA3FF' },
  warning: { solid: '#FFC53D', onSolid: '#523A00', onSolidSoft: 'rgba(82,58,0,0.45)', tint: '#FFFAEB', edge: '#FFF1C7', strong: '#FFD65C', ink: '#8F6500', glyph: '#E0A100', glyphSoft: '#FFD65C' },
  info: { solid: '#0090FF', onSolid: '#FFFFFF', onSolidSoft: 'rgba(255,255,255,0.55)', tint: '#E6F4FF', edge: '#CCE9FF', strong: '#5CB8FF', ink: '#0074D4', glyph: '#0090FF', glyphSoft: '#5CB8FF' },
  danger: { solid: '#E5484D', onSolid: '#FFFFFF', onSolidSoft: 'rgba(255,255,255,0.55)', tint: '#FDF0F0', edge: '#FCDCDD', strong: '#F28E91', ink: '#CF3036', glyph: '#E5484D', glyphSoft: '#F28E91' },
  neutral: { solid: '#404040', onSolid: '#FFFFFF', onSolidSoft: 'rgba(255,255,255,0.55)', tint: '#F5F5F5', edge: '#E6E6E6', strong: '#A3A3A3', ink: '#404040', glyph: '#404040', glyphSoft: '#A3A3A3' },
};

/**
 * The order tones are handed out in. Blue, orange, green, dark blue, amber,
 * sky: each one sits far from the one before it, so two neighbours never read
 * as the same app. Red stays out of the rotation — on its own it reads as an
 * error — but an admin can still pick it.
 */
export const ROTATION: AppTone[] = ['brand', 'accent', 'success', 'secondary', 'warning', 'info'];

/** The swatches Settings offers, in the order they are shown. */
export const TONE_SWATCHES: Array<{ tone: AppTone; color: string }> = (
  ['brand', 'accent', 'success', 'secondary', 'warning', 'info', 'danger', 'neutral'] as AppTone[]
).map((tone) => ({ tone, color: APP_TONES[tone].solid }));

/** The tone an admin picked, if `color` is one of the swatches. */
export function toneFromColor(color: string | null | undefined): AppTone | null {
  if (!color) return null;
  const match = TONE_SWATCHES.find((swatch) => swatch.color.toLowerCase() === color.toLowerCase());
  return match ? match.tone : null;
}

/** One tone per app id, for the workspace's ordered list of apps. */
export function appToneMap(apps: ReadonlyArray<{ id: string; color?: string | null }>) {
  const map = new Map<string, AppTone>();
  apps.forEach((app, index) => {
    map.set(app.id, toneFromColor(app.color) ?? ROTATION[index % ROTATION.length]);
  });
  return map;
}

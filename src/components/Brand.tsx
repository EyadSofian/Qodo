/**
 * The Engosoft logo, from "Brand Guidelines for UI-UX" (docs/DESIGN_SYSTEM.md).
 *
 * The artwork is the company's own: `/logo.svg` and `/logo-white.svg` are the
 * approved stacked lockup (mark, "engosoft", tagline) traced out of the
 * guideline PDF's vectors, and the mark below is the same three bars and dot.
 * Never redraw, recolour, stretch or rotate them — the guidelines forbid it.
 * Only the surface underneath decides which version is used.
 */

import { cx } from '../lib/utils';

interface LogoProps {
  /** `color` on white or light surfaces, `white` on Brand Blue. */
  tone?: 'color' | 'white';
  /** Rendered height in px; width follows the lockup's 122.5×81 ratio. */
  height?: number;
  className?: string;
}

/** The full stacked lockup with the tagline — for sign-in and splash screens. */
export function Logo({ tone = 'color', height = 72, className }: LogoProps) {
  return (
    <img
      src={tone === 'white' ? '/logo-white.svg' : '/logo.svg'}
      alt="engosoft"
      height={height}
      style={{ height, width: 'auto' }}
      className={cx('select-none object-contain', className)}
      draggable={false}
    />
  );
}

const MARK = 'M290.305 1284.844L298.066 1282.258C299.719 1281.708 300.612 1279.922 300.061 1278.269C299.51 1276.617 297.725 1275.724 296.073 1276.274L288.311 1278.86C286.659 1279.411 285.766 1281.197 286.315 1282.849C286.867 1284.501 288.652 1285.395 290.305 1284.844M290.305 1294.563L306.828 1289.058C308.48 1288.507 309.375 1286.722 308.824 1285.069C308.273 1283.417 306.488 1282.523 304.835 1283.074L288.311 1288.579C286.659 1289.13 285.766 1290.916 286.315 1292.568C286.867 1294.22 288.652 1295.114 290.305 1294.563M290.305 1304.282L306.828 1298.777C308.48 1298.226 309.375 1296.441 308.824 1294.788C308.273 1293.136 306.488 1292.242 304.835 1292.793L288.311 1298.298C286.659 1298.849 285.766 1300.635 286.315 1302.287C286.867 1303.939 288.652 1304.833 290.305 1304.282';
const DOT = 'M306.965 1279.311L306.965 1279.311C308.617 1278.761 309.511 1276.975 308.96 1275.322C308.41 1273.67 306.624 1272.777 304.971 1273.327C303.319 1273.878 302.426 1275.664 302.976 1277.316C303.527 1278.968 305.313 1279.862 306.965 1279.311';

/**
 * The mark on its own — three ascending bars and the orange dot ("a graduate
 * ready for the workforce"). The brand's UI examples use it alone in app
 * bars; it also fills square slots: the avatar corner, a browser tab.
 */
export function LogoMark({ size = 40, tone = 'color', className }: { size?: number; tone?: 'color' | 'white'; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="281 1272 33.5 33.5"
      className={cx('shrink-0', className)}
      role="img"
      aria-label="engosoft"
    >
      <path fill={tone === 'white' ? '#FFFFFF' : '#0046FF'} d={MARK} />
      <path fill="#FF6600" d={DOT} />
    </svg>
  );
}

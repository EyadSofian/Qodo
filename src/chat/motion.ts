/**
 * How much the «مساعد» app moves: 'full', 'lite' (weak phones) or 'off'
 * (the person asked their phone for less motion).
 *
 * Many employees carry 2–3 GB Android phones. On those the frosted dock (a
 * backdrop blur redrawn on every scroll), staggered entrances and growing bars
 * cost frames, so the app starts 'lite' when the phone says it is small
 * (deviceMemory ≤ 3, ≤ 4 cores, Data Saver on), and also drops to 'lite' when
 * the first second of frames it measures runs under ~45 fps. Settings can force
 * either; the choice is kept on the phone.
 *
 * The tier is a data attribute on .qc-root (`data-motion`); chat.css does the
 * rest. Every animation moves only transform and opacity.
 */

import { useEffect, useState } from 'react';

export type MotionTier = 'full' | 'lite' | 'off';
export type MotionChoice = 'auto' | 'full' | 'lite';

const CHOICE_KEY = 'qc.motion';
const MEASURED_KEY = 'qc.motion.measured';
const MEASURE_TTL = 7 * 86_400_000;

type Nav = Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* private mode — the choice lasts this visit */
  }
}

export function motionChoice(): MotionChoice {
  const value = read(CHOICE_KEY);
  return value === 'full' || value === 'lite' ? value : 'auto';
}

/** What the phone says about itself, before anything is measured. */
export function deviceLooksWeak(nav: Nav = navigator): boolean {
  if (nav.connection?.saveData) return true;
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 3) return true;
  if (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 4) return true;
  return false;
}

function measuredSlow(): boolean {
  const value = read(MEASURED_KEY);
  if (!value) return false;
  const [verdict, at] = value.split(':');
  return verdict === 'slow' && Date.now() - Number(at) < MEASURE_TTL;
}

export function currentTier(): MotionTier {
  if (typeof window === 'undefined') return 'full';
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 'off';
  const choice = motionChoice();
  if (choice !== 'auto') return choice;
  return deviceLooksWeak() || measuredSlow() ? 'lite' : 'full';
}

/** One second of frames; slow → remembered for a week. Runs once per visit, only on 'auto'. */
let measuring = false;
function measureOnce(onSlow: () => void) {
  if (measuring || typeof requestAnimationFrame !== 'function' || document.hidden) return;
  measuring = true;
  const gaps: number[] = [];
  let last = 0;
  const started = performance.now();
  const step = (now: number) => {
    if (last) gaps.push(now - last);
    last = now;
    if (now - started < 1000 && !document.hidden) requestAnimationFrame(step);
    else if (gaps.length >= 20) {
      const sorted = [...gaps].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      const slow = median > 22;
      write(MEASURED_KEY, `${slow ? 'slow' : 'ok'}:${Date.now()}`);
      if (slow) onSlow();
    }
  };
  // After the first paint settles, so start-up work is not counted as slowness.
  window.setTimeout(() => requestAnimationFrame(step), 1500);
}

export function setMotionChoice(choice: MotionChoice) {
  write(CHOICE_KEY, choice === 'auto' ? null : choice);
  window.dispatchEvent(new Event('qc-motion'));
}

export function useMotionTier(): MotionTier {
  const [tier, setTier] = useState<MotionTier>(currentTier);
  useEffect(() => {
    const update = () => setTier(currentTier());
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    media?.addEventListener?.('change', update);
    window.addEventListener('qc-motion', update);
    if (currentTier() === 'full' && motionChoice() === 'auto') measureOnce(update);
    return () => {
      media?.removeEventListener?.('change', update);
      window.removeEventListener('qc-motion', update);
    };
  }, []);
  return tier;
}

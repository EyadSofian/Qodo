/**
 * The HR rail, on the design system: a white sheet on a hairline, neutral
 * items, and the place you are in a soft Brand Blue pill. Full labels from
 * 1024px; a compact icon rail on tablets that opens on demand; hidden on
 * phones, where the bottom navigation takes over. The active marker glides
 * between items rather than blinking from one to the next.
 */

import { NavLink } from 'react-router-dom';
import { motion } from 'framer-motion';
import { PanelLeftClose, PanelLeftOpen, UsersRound } from 'lucide-react';
import { cx } from '../../../lib/utils';
import { useHRText } from '../format';
import { useMotion } from '../ui/motion';
import { useHR } from './HRContext';
import { HR_NAV } from './nav';

export function HRSidebar({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  const { access } = useHR();
  const { t, pick } = useHRText();
  const motionPresets = useMotion();
  const items = access ? HR_NAV.filter((item) => item.visible(access)) : HR_NAV.slice(0, 1);

  return (
    <aside
      className={cx(
        'sticky top-[calc(var(--topbar-h)+var(--sat))] hidden h-[calc(100dvh-var(--topbar-h)-var(--sat))] shrink-0 flex-col overflow-hidden border-e border-surface-line bg-white text-ink md:flex',
        'transition-[width] duration-200 ease-out',
        expanded ? 'w-64' : 'w-[76px] lg:w-64'
      )}
      aria-label={t('أقسام الموارد البشرية', 'HR sections')}
    >
      <div className={cx('relative flex items-center gap-3 px-4 pb-4 pt-5', !expanded && 'justify-center px-0 lg:justify-start lg:px-4')}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-brand-500 text-white">
          <UsersRound size={18} aria-hidden="true" />
        </span>
        <span className={cx('min-w-0', !expanded && 'hidden lg:block')}>
          <span className="block truncate text-[15px] font-bold">{t('الموارد البشرية', 'Human Resources')}</span>
          <span className="block text-[11px] font-semibold text-ink-faint">HR V2 · Odoo</span>
        </span>
      </div>

      <nav className="relative flex-1 space-y-1 overflow-y-auto px-3 py-2">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.id}
              to={item.to}
              end={item.end}
              title={pick(item.label)}
              className={({ isActive }) => cx(
                'group relative flex h-11 items-center gap-3 rounded-2xl px-2.5 text-[13.5px] font-semibold outline-none transition-colors',
                isActive ? 'text-brand-600' : 'text-ink-muted hover:bg-surface-sunken hover:text-ink',
                !expanded && 'justify-center px-0 lg:justify-start lg:px-2.5'
              )}
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <motion.span
                      layoutId="hr-nav-active"
                      className="absolute inset-0 rounded-2xl bg-brand-50"
                      transition={motionPresets.spring}
                      aria-hidden="true"
                    />
                  )}
                  <span className={cx('relative grid h-8 w-8 shrink-0 place-items-center rounded-xl', isActive ? 'text-brand-500' : 'text-ink-faint group-hover:text-ink-muted')}>
                    <Icon size={16} aria-hidden="true" />
                  </span>
                  {/* `max-lg:sr-only`, not `sr-only lg:not-sr-only`: the latter resets
                      the label to position: static at lg, and the active pill then
                      paints over it. */}
                  <span className={cx('relative truncate', !expanded && 'max-lg:sr-only')}>{pick(item.label)}</span>
                </>
              )}
            </NavLink>
          );
        })}
      </nav>

      <button
        type="button"
        onClick={onToggle}
        className="relative m-3 hidden h-9 items-center justify-center gap-2 rounded-xl text-[12px] font-semibold text-ink-muted hover:bg-surface-sunken hover:text-ink md:flex lg:hidden"
        aria-expanded={expanded}
        aria-label={expanded ? t('تصغير القائمة', 'Collapse menu') : t('توسيع القائمة', 'Expand menu')}
      >
        {expanded ? <PanelLeftClose size={16} className="rtl:rotate-180" /> : <PanelLeftOpen size={16} className="rtl:rotate-180" />}
      </button>
    </aside>
  );
}

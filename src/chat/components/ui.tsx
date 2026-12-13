/**
 * Qodo Chat — the small parts every screen is built from.
 *
 * Calm and soft: surfaces float on shadows rather than sit in boxes, actions
 * are rounded, one accent, quiet hovers.
 * Every interactive element is a real button or input with a label, so the
 * chat is usable from a keyboard and a screen reader.
 */

import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { initials } from '../format';
import type { Person } from '../types';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

/* ── buttons ───────────────────────────────────────────────────────── */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  icon?: ReactNode;
  /** Fully rounded — the shape for actions inside a conversation. */
  pill?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, pill, className, children, type = 'button', ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-1.5 font-medium transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100',
        pill ? 'rounded-full' : 'rounded-lg',
        size === 'sm' ? cx('h-8 text-[12.5px]', pill ? 'px-3.5' : 'px-3') : cx('h-9 text-[13px]', pill ? 'px-4' : 'px-3.5'),
        variant === 'primary' && 'bg-qc-primary text-qc-on-primary hover:bg-qc-primary-strong',
        variant === 'secondary' && 'border border-qc-line bg-qc-panel text-qc-text hover:bg-qc-hover',
        variant === 'ghost' && 'text-qc-muted hover:bg-qc-hover hover:text-qc-text',
        variant === 'danger' && 'border border-qc-danger/30 bg-qc-panel text-qc-danger hover:bg-qc-danger/10',
        className
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; size?: 'sm' | 'md' }
>(function IconButton({ label, active, size = 'md', className, children, type = 'button', ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        'inline-grid shrink-0 place-items-center rounded-full transition-colors disabled:opacity-40',
        size === 'sm' ? 'h-7 w-7' : 'h-9 w-9',
        active ? 'bg-qc-primary-soft text-qc-primary' : 'text-qc-muted hover:bg-qc-hover hover:text-qc-text',
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

/* ── fields ────────────────────────────────────────────────────────── */

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput(
  { className, ...rest },
  ref
) {
  return (
    <input
      ref={ref}
      className={cx(
        'h-10 w-full rounded-lg border border-qc-line bg-qc-panel px-3 text-[13px] text-qc-text placeholder:text-qc-faint',
        'focus:border-qc-primary focus:outline-none focus:ring-2 focus:ring-qc-primary/15',
        className
      )}
      {...rest}
    />
  );
});

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function TextArea(
  { className, ...rest },
  ref
) {
  return (
    <textarea
      ref={ref}
      className={cx(
        'w-full rounded-lg border border-qc-line bg-qc-panel px-3 py-2 text-[13px] text-qc-text placeholder:text-qc-faint',
        'focus:border-qc-primary focus:outline-none focus:ring-2 focus:ring-qc-primary/15',
        className
      )}
      {...rest}
    />
  );
});

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-medium text-qc-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11.5px] text-qc-faint">{hint}</span>}
    </label>
  );
}

export function Switch({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={cx('flex cursor-pointer items-start justify-between gap-4 py-2.5', disabled && 'cursor-not-allowed opacity-60')}>
      <span className="min-w-0">
        <span className="block text-[13px] text-qc-text">{label}</span>
        {hint && <span className="mt-0.5 block text-[12px] text-qc-faint">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors',
          checked ? 'bg-qc-primary' : 'bg-qc-strong'
        )}
      >
        <span
          className={cx(
            'absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-all',
            checked ? 'start-[18px]' : 'start-0.5'
          )}
        />
      </button>
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="inline-flex rounded-full bg-qc-hover p-0.5" role="tablist">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          onClick={() => onChange(option.value)}
          className={cx(
            'h-7 rounded-full px-3 text-[12px] font-medium transition-colors',
            value === option.value ? 'qc-float bg-qc-panel text-qc-text' : 'text-qc-muted hover:text-qc-text'
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ── avatar and badges ─────────────────────────────────────────────── */

/** Brand tones for initials; white passes AA on each. Same set as the workspace. */
const AVATAR_TONES = ['#0046FF', '#001BB7', '#0074D4', '#404040', '#0039D9', '#5A5A5A', '#00168F', '#272727'];
function brandTone(name: string) {
  let hash = 0;
  for (const char of String(name || '')) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

export function Avatar({
  person,
  name,
  color,
  size = 36,
  online,
  icon,
  square,
}: {
  person?: Person | null;
  name?: string;
  color?: string | null;
  size?: number;
  online?: boolean;
  icon?: ReactNode;
  square?: boolean;
}) {
  const label = person?.name ?? name ?? '?';
  // An explicit colour (the assistant's) wins; a person's own avatarColor is
  // ignored for a brand tone picked from the name (docs/DESIGN_SYSTEM.md).
  const background = color ?? brandTone(label);
  const [broken, setBroken] = useState(false);
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      {person?.avatarUrl && !broken ? (
        <img
          src={person.avatarUrl}
          alt=""
          onError={() => setBroken(true)}
          className={cx('h-full w-full object-cover', square ? 'rounded-[30%]' : 'rounded-full')}
        />
      ) : (
        <span
          className={cx('grid h-full w-full place-items-center font-semibold text-white', square ? 'rounded-[30%]' : 'rounded-full')}
          style={{ background, fontSize: Math.max(10, Math.round(size * 0.36)) }}
        >
          {icon ?? initials(label)}
        </span>
      )}
      {online !== undefined && (
        <span
          className={cx(
            'absolute bottom-0 end-0 rounded-full ring-2 ring-qc-panel',
            online ? 'bg-qc-ok' : 'bg-qc-strong'
          )}
          style={{ width: Math.max(8, size * 0.26), height: Math.max(8, size * 0.26) }}
        />
      )}
    </span>
  );
}

export function CountBadge({ value, muted, mention }: { value: number; muted?: boolean; mention?: boolean }) {
  if (value <= 0 && !mention) return null;
  return (
    <span
      className={cx(
        'inline-grid h-[18px] min-w-[18px] place-items-center rounded-full px-1.5 text-[10.5px] font-semibold tabular-nums leading-none',
        muted ? 'bg-qc-strong text-qc-panel' : 'bg-qc-primary text-qc-on-primary'
      )}
    >
      {value > 99 ? '99+' : value}
    </span>
  );
}

export function Pill({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'primary' | 'ok' | 'warn' | 'danger' }) {
  return (
    <span
      className={cx(
        'inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[11px] font-medium',
        tone === 'neutral' && 'bg-qc-hover text-qc-muted',
        tone === 'primary' && 'bg-qc-primary-soft text-qc-primary',
        tone === 'ok' && 'bg-qc-ok/10 text-qc-ok',
        tone === 'warn' && 'bg-qc-warn/10 text-qc-warn',
        tone === 'danger' && 'bg-qc-danger/10 text-qc-danger'
      )}
    >
      {children}
    </span>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <span
      className="inline-block animate-spin rounded-full border-2 border-qc-line border-t-qc-primary"
      style={{ width: size, height: size }}
      role="status"
      aria-label="…"
    />
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <span className="mb-3.5 grid h-12 w-12 place-items-center rounded-full bg-qc-primary-soft text-qc-primary">{icon}</span>
      <p className="text-[14px] font-semibold text-qc-text">{title}</p>
      {body && <p className="mt-1 max-w-xs text-[12.5px] leading-relaxed text-qc-muted">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/* ── overlay root ──────────────────────────────────────────────────── */

/** Dialogs and menus render into the chat's own root so they inherit its theme. */
export const OverlayRootContext = createContext<HTMLElement | null>(null);
function useOverlayRoot() {
  return useContext(OverlayRootContext) ?? (typeof document !== 'undefined' ? document.body : null);
}

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  width = 480,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const root = useOverlayRoot();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    // The field or action the dialog is about, not its close button.
    const focusTarget =
      panel.current?.querySelector<HTMLElement>('[data-autofocus]') ??
      panel.current?.querySelector<HTMLElement>('input:not([type=checkbox]):not([type=radio]), textarea, select') ??
      panel.current?.querySelector<HTMLElement>('button');
    focusTarget?.focus();
    return () => {
      document.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, [open, onClose]);
  if (!open || !root) return null;
  return createPortal(
    <div className="qc-backdrop fixed inset-0 z-[90] flex items-end justify-center bg-[rgb(17_17_17/0.45)] p-0 sm:items-center sm:p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="qc-float-lg qc-sheet flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-qc-panel sm:rounded-2xl"
        style={{ maxWidth: width }}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-qc-line ps-5 pe-3">
          <h2 className="truncate text-[15px] font-semibold text-qc-text">{title}</h2>
          <IconButton label="✕" onClick={onClose} size="sm">
            <X size={16} />
          </IconButton>
        </div>
        <div className="qc-scroll min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && <div className="flex shrink-0 items-center justify-end gap-2 border-t border-qc-line bg-qc-panel px-5 py-3">{footer}</div>}
      </div>
    </div>,
    root
  );
}

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
}

/** A dropdown anchored to its trigger, flipped to stay on screen. */
export function Menu({
  trigger,
  items,
  align = 'end',
}: {
  trigger: (props: { onClick: () => void; 'aria-expanded': boolean; ref: (node: HTMLElement | null) => void }) => ReactNode;
  items: (MenuItem | 'divider')[];
  align?: 'start' | 'end';
}) {
  const root = useOverlayRoot();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  const close = useCallback(() => setOpen(false), []);

  useLayoutEffect(() => {
    if (!open || !anchor.current || !menu.current) return;
    const rect = anchor.current.getBoundingClientRect();
    const box = menu.current.getBoundingClientRect();
    const rtl = getComputedStyle(anchor.current).direction === 'rtl';
    const alignEnd = (align === 'end') !== rtl;
    let left = alignEnd ? rect.right - box.width : rect.left;
    left = Math.min(Math.max(8, left), window.innerWidth - box.width - 8);
    let top = rect.bottom + 4;
    if (top + box.height > window.innerHeight - 8) top = Math.max(8, rect.top - box.height - 4);
    setPosition({ top, left });
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (menu.current?.contains(event.target as Node) || anchor.current?.contains(event.target as Node)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
        anchor.current?.focus();
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    };
    const onScroll = () => close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open, close]);

  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [open, position]);

  return (
    <>
      {trigger({ onClick: () => setOpen((value) => !value), 'aria-expanded': open, ref: (node) => (anchor.current = node) })}
      {open &&
        root &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            className="qc-float-lg fixed z-[95] min-w-[210px] max-w-[290px] overflow-hidden rounded-xl bg-qc-panel p-1"
            style={{ top: position?.top ?? -9999, left: position?.left ?? -9999 }}
          >
            {items.map((item, index) =>
              item === 'divider' ? (
                <div key={`d-${index}`} className="mx-2 my-1 h-px bg-qc-line" />
              ) : (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    close();
                    item.onSelect();
                  }}
                  className={cx(
                    'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-[13px] transition-colors hover:bg-qc-hover focus:bg-qc-hover focus:outline-none disabled:opacity-40',
                    item.danger ? 'text-qc-danger' : 'text-qc-text'
                  )}
                >
                  <span className="grid w-4 shrink-0 place-items-center text-qc-muted">{item.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.checked && <span className="text-qc-primary">✓</span>}
                </button>
              )
            )}
          </div>,
          root
        )}
    </>
  );
}

/* ── toasts ────────────────────────────────────────────────────────── */

interface Toast {
  id: number;
  title: string;
  body?: string;
  tone: 'neutral' | 'error' | 'ok';
  action?: { label: string; run: () => void };
}

const ToastContext = createContext<(toast: Omit<Toast, 'id'>) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((toast: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current.slice(-3), { ...toast, id }]);
    setTimeout(() => setToasts((current) => current.filter((entry) => entry.id !== id)), toast.action ? 7000 : 4500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="qc-toasts pointer-events-none absolute bottom-4 end-4 z-[80] flex w-[min(360px,calc(100%-2rem))] flex-col gap-2" aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={cx(
              'qc-float-lg qc-rise pointer-events-auto flex items-start gap-3 rounded-xl bg-qc-panel px-4 py-3',
              toast.tone === 'error' && 'ring-1 ring-qc-danger/30'
            )}
          >
            <span
              className={cx(
                'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                toast.tone === 'error' ? 'bg-qc-danger' : toast.tone === 'ok' ? 'bg-qc-ok' : 'bg-qc-primary'
              )}
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-qc-text">{toast.title}</p>
              {toast.body && <p className="mt-0.5 line-clamp-2 text-[12.5px] text-qc-muted">{toast.body}</p>}
            </div>
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  toast.action?.run();
                  setToasts((current) => current.filter((entry) => entry.id !== toast.id));
                }}
                className="shrink-0 text-[12.5px] font-semibold text-qc-primary hover:underline"
              >
                {toast.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** Confirmation dialog as a promise, so call sites read top to bottom. */
const ConfirmContext = createContext<(message: string, options?: { danger?: boolean; confirmLabel?: string }) => Promise<boolean>>(
  async () => false
);
export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmHost({ children, cancelLabel, confirmLabel, title }: { children: ReactNode; cancelLabel: string; confirmLabel: string; title: string }) {
  const [request, setRequest] = useState<{ message: string; danger?: boolean; confirmLabel?: string; resolve: (value: boolean) => void } | null>(null);
  const ask = useCallback(
    (message: string, options?: { danger?: boolean; confirmLabel?: string }) =>
      new Promise<boolean>((resolve) => setRequest({ message, ...options, resolve })),
    []
  );
  const finish = (value: boolean) => {
    request?.resolve(value);
    setRequest(null);
  };
  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <Modal
        open={Boolean(request)}
        onClose={() => finish(false)}
        title={title}
        width={400}
        footer={
          <>
            <Button pill onClick={() => finish(false)}>{cancelLabel}</Button>
            <Button pill variant={request?.danger ? 'danger' : 'primary'} onClick={() => finish(true)} data-autofocus>
              {request?.confirmLabel ?? confirmLabel}
            </Button>
          </>
        }
      >
        <p className="px-5 py-5 text-[13.5px] leading-relaxed text-qc-text">{request?.message}</p>
      </Modal>
    </ConfirmContext.Provider>
  );
}

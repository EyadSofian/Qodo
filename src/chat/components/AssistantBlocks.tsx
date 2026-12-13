/**
 * Qodo Assistant's visual blocks: stat cards, progress bars, a bar chart, a
 * coloured note and one person's day of work (see shared/chat/blocks.js for
 * what the agent may send).
 * Drawn under the answer's first line; everything is re-checked here too, so a
 * stored block from an older build can never break a message.
 */

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ExternalLink, Info, Sparkles, TrendingDown, TrendingUp, XCircle } from 'lucide-react';
import { cleanBlocks, durationText } from '@shared/chat/blocks';
import { cx } from './ui';

type StatsBlock = { type: 'stats'; title?: string; items: { label: string; value: string; change?: number; hint?: string }[] };
type ProgressBlock = { type: 'progress'; title?: string; items: { label: string; value: number; caption?: string }[] };
type BarDetails = { text?: string; meta?: string; links?: { title: string; url: string; caption?: string }[]; images?: { url: string; caption?: string }[] };
type BarsBlock = { type: 'bars'; title?: string; unit?: string; items: { label: string; value: number; display?: string; details?: BarDetails }[] };
type NoteBlock = { type: 'note'; title?: string; tone: 'info' | 'good' | 'warning' | 'bad'; text: string };
type WorkKind = 'core' | 'supporting' | 'non_work' | 'unclear';
type WorkItem = { title: string; minutes: number; kind: WorkKind; from?: string; to?: string; detail?: string; apps?: string[] };
type WorkBlock = { type: 'work'; title?: string; summary?: string; tags?: string[]; mix: { kind: WorkKind; minutes: number }[]; items: WorkItem[]; highlights?: string[] };
type Block = StatsBlock | ProgressBlock | BarsBlock | NoteBlock | WorkBlock;

const numberFormat = (value: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value);

function Stats({ block }: { block: StatsBlock }) {
  return (
    <div className={cx('qc-stagger grid gap-2', block.items.length === 1 ? 'grid-cols-1' : block.items.length === 2 ? 'grid-cols-2' : block.items.length === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2 sm:grid-cols-3')}>
      {block.items.map((item, index) => {
        const up = (item.change ?? 0) > 0;
        const down = (item.change ?? 0) < 0;
        return (
          <div key={index} className="rounded-xl border border-qc-line bg-qc-sunken/60 px-3 py-2.5" style={{ ['--qc-i' as string]: index }}>
            <p className="truncate text-[11.5px] font-medium text-qc-muted" dir="auto">{item.label}</p>
            <p className="mt-0.5 text-[17px] font-bold leading-tight text-qc-text tabular-nums" dir="auto">{item.value}</p>
            {item.change !== undefined && (
              <p className={cx('mt-1 inline-flex items-center gap-1 text-[11.5px] font-semibold tabular-nums', up ? 'text-qc-ok' : down ? 'text-qc-danger' : 'text-qc-muted')} dir="ltr">
                {up ? <TrendingUp size={12} /> : down ? <TrendingDown size={12} /> : null}
                {up ? '+' : ''}
                {item.change}%
              </p>
            )}
            {item.hint && <p className="mt-0.5 truncate text-[11px] text-qc-faint" dir="auto">{item.hint}</p>}
          </div>
        );
      })}
    </div>
  );
}

function Progress({ block }: { block: ProgressBlock }) {
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-qc-line bg-qc-sunken/40 px-3 py-2.5">
      {block.items.map((item, index) => {
        const tone = item.value >= 100 ? 'bg-qc-ok' : item.value >= 60 ? 'bg-qc-primary' : item.value >= 30 ? 'bg-qc-warn' : 'bg-qc-danger';
        return (
          <div key={index}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-[12.5px]">
              <span className="truncate font-medium text-qc-text" dir="auto">{item.label}</span>
              <span className="shrink-0 font-bold tabular-nums text-qc-text" dir="ltr">{item.value}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-qc-line" role="progressbar" aria-valuenow={item.value} aria-valuemin={0} aria-valuemax={100} aria-label={item.label}>
              <div className={cx('qc-grow h-full rounded-full', tone)} style={{ width: `${Math.min(item.value, 100)}%`, ['--qc-i' as string]: index }} />
            </div>
            {item.caption && <p className="mt-0.5 text-[11px] text-qc-faint" dir="auto">{item.caption}</p>}
          </div>
        );
      })}
    </div>
  );
}

function Bars({ block }: { block: BarsBlock }) {
  const max = Math.max(...block.items.map((item) => item.value), 1);
  // A bar with details opens under itself: what it was, when, and the links behind it.
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-qc-line bg-qc-sunken/40 px-3 py-2.5">
      {block.items.map((item, index) => {
        const row = (
          <>
            <span className="flex min-w-0 items-center gap-1 text-qc-text">
              {item.details && <ChevronDown size={13} className={cx('shrink-0 text-qc-faint transition-transform', open === index && 'rotate-180')} />}
              <span className="truncate" dir="auto" title={item.label}>{item.label}</span>
            </span>
            <span className="h-3 overflow-hidden rounded-md bg-qc-line/60">
              <span className={cx('qc-grow block h-full rounded-md', index === 0 ? 'bg-qc-primary' : 'bg-qc-primary/55')} style={{ width: `${Math.max((item.value / max) * 100, 2)}%`, ['--qc-i' as string]: index }} />
            </span>
            <span className="shrink-0 font-semibold tabular-nums text-qc-text" dir="ltr">
              {item.display ?? `${numberFormat(item.value)}${block.unit ? ` ${block.unit}` : ''}`}
            </span>
          </>
        );
        const grid = 'grid w-full grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-2 text-[12.5px]';
        if (!item.details) return <div key={index} className={grid}>{row}</div>;
        return (
          <div key={index}>
            <button
              type="button"
              onClick={() => setOpen(open === index ? null : index)}
              aria-expanded={open === index}
              className={cx(grid, 'rounded-md text-start transition-colors hover:bg-qc-hover/70')}
            >
              {row}
            </button>
            {open === index && (
              <div className="mb-1 mt-1.5 rounded-lg border border-qc-line bg-qc-panel px-3 py-2 text-[12.5px] leading-relaxed">
                {item.details.text && <p className="text-qc-text" dir="auto">{item.details.text}</p>}
                {item.details.meta && <p className="mt-0.5 text-[11.5px] text-qc-faint" dir="auto">{item.details.meta}</p>}
                {item.details.links?.length ? (
                  <ul className="mt-1.5 space-y-1">
                    {item.details.links.map((link) => (
                      <li key={link.url}>
                        <a href={link.url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1.5 text-qc-primary hover:underline">
                          <ExternalLink size={12} className="shrink-0" />
                          <span className="truncate" dir="auto">{link.title}</span>
                          {link.caption && <span className="shrink-0 text-[11px] text-qc-faint">· {link.caption}</span>}
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {item.details.images?.length ? <Shots images={item.details.images} /> : null}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The screens behind an activity: thumbnails that open full size. Links are signed and expire. */
function Shots({ images }: { images: { url: string; caption?: string }[] }) {
  const [failed, setFailed] = useState<string[]>([]);
  const shown = images.filter((image) => !failed.includes(image.url));
  return (
    <div className="mt-2">
      {shown.length ? (
        <div className="grid grid-cols-2 gap-2">
          {shown.map((image) => (
            <a key={image.url} href={image.url} target="_blank" rel="noopener noreferrer" className="group block min-w-0">
              <img
                src={image.url}
                alt={image.caption ?? ''}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setFailed((current) => [...current, image.url])}
                className="aspect-video w-full rounded-md border border-qc-line bg-qc-sunken object-cover object-top transition-opacity group-hover:opacity-90"
              />
              {image.caption && <span className="mt-0.5 block truncate text-[11px] text-qc-faint" dir="auto">{image.caption}</span>}
            </a>
          ))}
        </div>
      ) : (
        <p className="text-[11.5px] text-qc-faint">الصور انتهت صلاحيتها — اسأل تاني عشان تتجدد.</p>
      )}
    </div>
  );
}

/** Each kind of work keeps one colour everywhere: the split bar, its legend and each activity's marker. */
const KIND_STYLE = {
  core: { label: 'شغل أساسي', fill: 'bg-qc-primary', text: 'text-qc-primary' },
  supporting: { label: 'بيساعد في شغله', fill: 'bg-qc-ok', text: 'text-qc-ok' },
  non_work: { label: 'مش شغل', fill: 'bg-qc-warn', text: 'text-qc-warn' },
  unclear: { label: 'مش واضح', fill: 'bg-qc-faint', text: 'text-qc-muted' },
} as const;

/** Activities shown before «عرض الباقي». */
const FIRST_ACTIVITIES = 3;

/**
 * What one person worked on, compact: BiBo's summary in two lines (read
 * more opens the rest and the highlights), the day's split by kind, then the
 * top activities as rows — tap one for BiBo's description.
 */
function Work({ block }: { block: WorkBlock }) {
  const [more, setMore] = useState(false);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const total = Math.max(block.mix.reduce((sum, part) => sum + part.minutes, 0), 1);
  const shown = all ? block.items : block.items.slice(0, FIRST_ACTIVITIES);
  const hidden = block.items.length - shown.length;
  const extra = Boolean(block.highlights?.length) || (block.summary?.length ?? 0) > 150;
  return (
    <div className="overflow-hidden rounded-xl border border-qc-line bg-qc-panel">
      {block.summary && (
        <div className="border-b border-qc-line bg-qc-primary-soft/60 px-3 py-2.5">
          <p className={cx('text-[13px] leading-6 text-qc-text', !more && 'line-clamp-2')} dir="auto">
            <Sparkles size={13} className="-mt-0.5 me-1.5 inline text-qc-primary" />
            {block.summary}
          </p>
          {more && block.highlights?.length ? (
            <ul className="mt-2 flex flex-col gap-1">
              {block.highlights.map((line, index) => (
                <li key={index} className="flex items-start gap-1.5 text-[12.5px] leading-6 text-qc-text">
                  <CheckCircle2 size={13} className="mt-[5px] shrink-0 text-qc-ok" />
                  <span dir="auto">{line}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {extra && (
            <button type="button" onClick={() => setMore(!more)} className="mt-1 text-[12px] font-semibold text-qc-primary hover:underline">
              {more ? 'أقل' : 'اقرأ المزيد'}
            </button>
          )}
        </div>
      )}

      <div className="px-3 pb-1 pt-2.5">
        <div className="flex h-1.5 gap-px overflow-hidden rounded-full bg-qc-line" role="img" aria-label={block.mix.map((part) => `${KIND_STYLE[part.kind].label} ${durationText(part.minutes)}`).join('، ')}>
          {block.mix.map((part) => (
            <span key={part.kind} className={cx('h-full', KIND_STYLE[part.kind].fill)} style={{ width: `${(part.minutes / total) * 100}%` }} />
          ))}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-qc-muted">
          {block.mix.map((part) => (
            <span key={part.kind} className="inline-flex items-center gap-1.5">
              <span className={cx('h-1.5 w-1.5 rounded-full', KIND_STYLE[part.kind].fill)} />
              {KIND_STYLE[part.kind].label}
              <span className="font-semibold tabular-nums text-qc-text">{durationText(part.minutes)}</span>
            </span>
          ))}
          {block.tags?.slice(0, 2).map((tag) => (
            <span key={tag} className="text-qc-faint" dir="auto">· {tag}</span>
          ))}
        </div>
      </div>

      <ul className="divide-y divide-qc-line/70">
        {shown.map((item, index) => {
          const style = KIND_STYLE[item.kind] ?? KIND_STYLE.unclear;
          const isOpen = open === index;
          const share = Math.round((item.minutes / total) * 100);
          return (
            <li key={index}>
              <button
                type="button"
                onClick={() => setOpen(isOpen ? null : index)}
                aria-expanded={isOpen}
                disabled={!item.detail}
                className="flex w-full items-start gap-2.5 px-3 py-2 text-start transition-colors enabled:hover:bg-qc-hover/60"
              >
                <span className={cx('mt-[7px] h-2 w-2 shrink-0 rounded-sm', style.fill)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold leading-6 text-qc-text" dir="auto" title={item.title}>{item.title}</span>
                  <span className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] leading-5 text-qc-faint">
                    {item.from && (
                      <span className="tabular-nums" dir="ltr">{item.from}{item.to && item.to !== item.from ? ` – ${item.to}` : ''}</span>
                    )}
                    {item.apps?.length ? <span dir="auto">· {item.apps.join('، ')}</span> : null}
                  </span>
                </span>
                <span className="shrink-0 text-end">
                  <span className="block text-[12.5px] font-bold leading-6 tabular-nums text-qc-text">{durationText(item.minutes)}</span>
                  <span className={cx('block text-[11px] leading-5 tabular-nums', style.text)} dir="ltr">{share}%</span>
                </span>
                {item.detail && <ChevronDown size={14} className={cx('mt-[5px] shrink-0 text-qc-faint transition-transform', isOpen && 'rotate-180')} />}
              </button>
              {isOpen && item.detail && (
                <p className="px-3 pb-2.5 ps-[30px] text-[12.5px] leading-6 text-qc-muted" dir="auto">{item.detail}</p>
              )}
            </li>
          );
        })}
      </ul>
      {block.items.length > FIRST_ACTIVITIES && (
        <button type="button" onClick={() => setAll(!all)} className="w-full border-t border-qc-line px-3 py-2 text-[12px] font-semibold text-qc-primary transition-colors hover:bg-qc-hover/60">
          {all ? 'عرض أقل' : `عرض الباقي (${hidden})`}
        </button>
      )}
    </div>
  );
}

const NOTE_STYLE = {
  info: { icon: Info, box: 'border-qc-primary/30 bg-qc-primary-soft text-qc-text', iconClass: 'text-qc-primary' },
  good: { icon: CheckCircle2, box: 'border-qc-ok/30 bg-qc-ok/10 text-qc-text', iconClass: 'text-qc-ok' },
  warning: { icon: AlertTriangle, box: 'border-qc-warn/40 bg-qc-warn/10 text-qc-text', iconClass: 'text-qc-warn' },
  bad: { icon: XCircle, box: 'border-qc-danger/30 bg-qc-danger/10 text-qc-text', iconClass: 'text-qc-danger' },
} as const;

function Note({ block }: { block: NoteBlock }) {
  const style = NOTE_STYLE[block.tone] ?? NOTE_STYLE.info;
  const Icon = style.icon;
  return (
    <div className={cx('flex items-start gap-2 rounded-xl border px-3 py-2 text-[13px] leading-relaxed', style.box)}>
      <Icon size={15} className={cx('mt-0.5 shrink-0', style.iconClass)} />
      <span dir="auto">{block.text}</span>
    </div>
  );
}

export function AssistantBlocks({ blocks }: { blocks: unknown }) {
  const clean = cleanBlocks(blocks) as Block[];
  if (!clean.length) return null;
  return (
    <div className="my-2 flex w-full min-w-[min(100%,300px)] flex-col gap-2.5">
      {clean.map((block, index) => (
        <section key={index} aria-label={block.title}>
          {block.title && <h4 className="mb-1.5 text-[12px] font-semibold text-qc-muted" dir="auto">{block.title}</h4>}
          {block.type === 'stats' && <Stats block={block} />}
          {block.type === 'progress' && <Progress block={block} />}
          {block.type === 'bars' && <Bars block={block} />}
          {block.type === 'note' && <Note block={block} />}
          {block.type === 'work' && <Work block={block} />}
        </section>
      ))}
    </div>
  );
}

/** Splits an answer around its first paragraph: the blocks sit right after the answer line. */
export function splitAnswer(body: string): [string, string] {
  const index = body.indexOf('\n\n');
  return index === -1 ? [body, ''] : [body.slice(0, index), body.slice(index + 2)];
}

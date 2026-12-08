/**
 * Qodo Assistant's visual blocks: stat cards, progress bars, a bar chart and a
 * coloured note (see shared/chat/blocks.js for what the agent may send).
 * Drawn under the answer's first line; everything is re-checked here too, so a
 * stored block from an older build can never break a message.
 */

import { AlertTriangle, CheckCircle2, Info, TrendingDown, TrendingUp, XCircle } from 'lucide-react';
import { cleanBlocks } from '@shared/chat/blocks';
import { cx } from './ui';

type StatsBlock = { type: 'stats'; title?: string; items: { label: string; value: string; change?: number; hint?: string }[] };
type ProgressBlock = { type: 'progress'; title?: string; items: { label: string; value: number; caption?: string }[] };
type BarsBlock = { type: 'bars'; title?: string; unit?: string; items: { label: string; value: number; display?: string }[] };
type NoteBlock = { type: 'note'; title?: string; tone: 'info' | 'good' | 'warning' | 'bad'; text: string };
type Block = StatsBlock | ProgressBlock | BarsBlock | NoteBlock;

const numberFormat = (value: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value);

function Stats({ block }: { block: StatsBlock }) {
  return (
    <div className={cx('grid gap-2', block.items.length === 1 ? 'grid-cols-1' : block.items.length === 2 || block.items.length === 4 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3')}>
      {block.items.map((item, index) => {
        const up = (item.change ?? 0) > 0;
        const down = (item.change ?? 0) < 0;
        return (
          <div key={index} className="rounded-xl border border-qc-line bg-qc-sunken/60 px-3 py-2.5">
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
              <div className={cx('h-full rounded-full', tone)} style={{ width: `${Math.min(item.value, 100)}%` }} />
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
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-qc-line bg-qc-sunken/40 px-3 py-2.5">
      {block.items.map((item, index) => (
        <div key={index} className="grid grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-2 text-[12.5px]">
          <span className="truncate text-qc-text" dir="auto" title={item.label}>{item.label}</span>
          <span className="h-3 overflow-hidden rounded-md bg-qc-line/60">
            <span className={cx('block h-full rounded-md', index === 0 ? 'bg-qc-primary' : 'bg-qc-primary/55')} style={{ width: `${Math.max((item.value / max) * 100, 2)}%` }} />
          </span>
          <span className="shrink-0 font-semibold tabular-nums text-qc-text" dir="ltr">
            {item.display ?? `${numberFormat(item.value)}${block.unit ? ` ${block.unit}` : ''}`}
          </span>
        </div>
      ))}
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

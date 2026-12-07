/**
 * Message text → React, without ever setting HTML.
 *
 * Mentions arrive as `<@id>` tokens and render as names (your own name in a
 * different tone); URLs become links that open in a new tab with no opener;
 * `backticks` become inline code. Everything else is text, so a message can
 * never inject markup.
 */

import { Fragment } from 'react';
import { MENTION_ALL, tokenize } from '@shared/chat/protocol';
import { linkify } from '../format';
import { useChat } from '../store';
import { useChatContext } from '../context';
import { cx } from './ui';

function TextWithLinks({ text }: { text: string }) {
  // Inline code first, then links inside the non-code parts.
  const segments = text.split(/(`[^`\n]{1,200}`)/g);
  return (
    <>
      {segments.map((segment, index) => {
        if (segment.startsWith('`') && segment.endsWith('`') && segment.length > 2) {
          return <code key={index}>{segment.slice(1, -1)}</code>;
        }
        return (
          <Fragment key={index}>
            {linkify(segment).map((part, partIndex) =>
              part.type === 'link' ? (
                <a key={partIndex} href={part.value} target="_blank" rel="noopener noreferrer nofollow" dir="ltr">
                  {part.value}
                </a>
              ) : (
                <Fragment key={partIndex}>{part.value}</Fragment>
              )
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** **bold** inside a line (the assistant's emphasis), text otherwise. */
function Emphasis({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*\n]{1,200}\*\*)/g);
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
          <strong key={index} className="font-semibold text-qc-text">
            {part.slice(2, -2)}
          </strong>
        ) : (
          <TextWithLinks key={index} text={part} />
        )
      )}
    </>
  );
}

/**
 * The assistant's answers: short paragraphs, "•" / "-" bullets and "1." steps
 * as real lists, **bold** for the figures that matter. Still never HTML.
 */
function RichText({ text }: { text: string }) {
  type Item = { text: string; nested: boolean };
  type Block = { type: 'p'; lines: string[] } | { type: 'ul' | 'ol'; items: Item[] };
  const blocks: Block[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const bullet = line.match(/^(\s*)(?:[•\-*])\s+(.*)$/);
    const step = line.match(/^(\s*)\d{1,2}[.)]\s+(.*)$/);
    const last = blocks[blocks.length - 1];
    if (bullet || step) {
      const type = bullet ? 'ul' : 'ol';
      const [, indent, text] = (bullet ?? step)!;
      const item = { text, nested: indent.length >= 2 };
      // Nested bullets stay in the list they belong to, whatever their marker.
      if (last && (last.type === type || (item.nested && last.type !== 'p'))) last.items.push(item);
      else blocks.push({ type, items: [item] });
    } else if (!line.trim()) {
      blocks.push({ type: 'p', lines: [] });
    } else if (last && last.type === 'p' && last.lines.length) {
      last.lines.push(line);
    } else {
      blocks.push({ type: 'p', lines: [line.replace(/^#{1,4}\s+/, '')] });
    }
  }
  const shown = blocks.filter((block) => (block.type === 'p' ? block.lines.length > 0 : block.items.length > 0));
  // Creative images the assistant links to show as thumbnails under the answer.
  const images = [...new Set(text.match(/https:\/\/[^\s)\]]+?(?:\.(?:png|jpe?g|webp|gif)(?:\?[^\s)\]]*)?|fbcdn\.net\/[^\s)\]]+)/gi) ?? [])].slice(0, 6);
  return (
    <div className="space-y-1.5">
      {shown.map((block, index) =>
        block.type === 'p' ? (
          <p key={index}>
            {block.lines.map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {lineIndex > 0 && <br />}
                <Emphasis text={line} />
              </Fragment>
            ))}
          </p>
        ) : block.type === 'ul' ? (
          <ul key={index} className="space-y-1 ps-1">
            {block.items.map((item, itemIndex) =>
              // A bullet that is only a bold label heads the items under it.
              /^\*\*[^*]+\*\*:?$/.test(item.text.trim()) ? (
                <li key={itemIndex} className={cx('pt-1 font-semibold text-qc-text', itemIndex === 0 && 'pt-0')}>
                  {item.text.trim().replace(/^\*\*|\*\*:?$/g, '')}
                </li>
              ) : (
                <li key={itemIndex} className={cx('flex gap-2', item.nested && 'ps-4')}>
                  <span className={cx('mt-[0.6em] h-1.5 w-1.5 shrink-0 rounded-full', item.nested ? 'bg-qc-faint' : 'bg-qc-primary/70')} aria-hidden="true" />
                  <span className="min-w-0">
                    <Emphasis text={item.text} />
                  </span>
                </li>
              )
            )}
          </ul>
        ) : (
          <ol key={index} className="space-y-1 ps-1">
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex} className={cx('flex gap-2', item.nested && 'ps-7')}>
                {item.nested ? (
                  <span className="mt-[0.6em] h-1.5 w-1.5 shrink-0 rounded-full bg-qc-faint" aria-hidden="true" />
                ) : (
                  <span className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-qc-primary-soft text-[11px] font-semibold tabular-nums text-qc-primary">
                    {block.items.slice(0, itemIndex + 1).filter((entry) => !entry.nested).length}
                  </span>
                )}
                <span className="min-w-0">
                  <Emphasis text={item.text} />
                </span>
              </li>
            ))}
          </ol>
        )
      )}
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {images.map((url) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer nofollow" className="block overflow-hidden rounded-xl border border-qc-line bg-qc-sunken">
              <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-28 w-28 object-cover" onError={(event) => ((event.currentTarget.parentElement as HTMLElement).style.display = 'none')} />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export function MessageBody({ body, className, rich = false }: { body: string; className?: string; rich?: boolean }) {
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id);
  const { t } = useChatContext();
  if (rich) {
    return (
      <div className={cx('qc-body qc-rich', className)}>
        <RichText text={body} />
      </div>
    );
  }
  return (
    <div className={cx('qc-body', className)}>
      {tokenize(body).map((part, index) =>
        part.type === 'text' ? (
          <TextWithLinks key={index} text={part.value} />
        ) : (
          <span key={index} className={cx('qc-mention', (part.id === meId || part.id === MENTION_ALL) && 'qc-mention-me')}>
            @{part.id === MENTION_ALL ? 'all' : people[part.id]?.name ?? t('removedUser')}
          </span>
        )
      )}
    </div>
  );
}

/** One-line plain preview (lists, replies, notifications). */
export function usePlainPreview() {
  const people = useChat((state) => state.people);
  const { t } = useChatContext();
  return (body: string) =>
    tokenize(body)
      .map((part) => (part.type === 'text' ? part.value : `@${part.id === MENTION_ALL ? 'all' : people[part.id]?.name ?? t('removedUser')}`))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
}

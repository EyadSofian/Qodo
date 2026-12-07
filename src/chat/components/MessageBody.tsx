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

export function MessageBody({ body, className }: { body: string; className?: string }) {
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id);
  const { t } = useChatContext();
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

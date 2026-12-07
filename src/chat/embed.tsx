/**
 * Qodo Chat — the pieces the host workspace uses outside the chat page:
 * the unread count for its navigation badge, and alerts while the person is
 * on another page of the workspace.
 *
 * Both ride the same single live connection as the chat itself (realtime.ts),
 * so having Qodo open anywhere counts as being online in chat — the same
 * rule Qodo Mail uses for its presence dot.
 */

import { useEffect, useRef, useState } from 'react';
import { chatApi } from './api';
import { subscribeChat } from './realtime';
import type { NotifyEvent } from './types';

export interface ChatUnread {
  total: number;
  mentions: number;
  available: boolean;
}

/** Unread messages across chats, live. Quietly zero when the chat is not set up. */
export function useChatUnread(enabled: boolean): ChatUnread {
  const [unread, setUnread] = useState<ChatUnread>({ total: 0, mentions: 0, available: false });
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | null = null;
    const refresh = () => {
      chatApi
        .get<{ total: number; mentions: number }>('/unread')
        .then((result) => {
          if (!cancelled) setUnread({ total: result.total, mentions: result.mentions, available: true });
        })
        .catch(() => {
          if (!cancelled) setUnread((current) => ({ ...current, available: false }));
        });
    };
    const refreshSoon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(refresh, 400);
    };
    // Only open the live connection once we know the chat answers; a chat
    // without its database would otherwise be retried forever in the background.
    chatApi
      .get<{ total: number; mentions: number }>('/unread')
      .then((result) => {
        if (cancelled) return;
        setUnread({ total: result.total, mentions: result.mentions, available: true });
        unsubscribe = subscribeChat((name) => {
          if (name === 'message.created' || name === 'receipt' || name === 'conversation.updated' || name === 'conversation.removed' || name === 'ready') {
            refreshSoon();
          }
        });
      })
      .catch(() => {});
    const onFocus = () => refreshSoon();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsubscribe?.();
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled]);
  return unread;
}

/**
 * Alerts while the person is elsewhere in the workspace. On the chat page
 * itself the chat handles its own alerts, so this stays silent there.
 */
export function useChatAlerts(enabled: boolean, isOnChatPage: () => boolean, onAlert: (event: NotifyEvent) => void) {
  const handler = useRef(onAlert);
  handler.current = onAlert;
  useEffect(() => {
    if (!enabled) return;
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;
    chatApi
      .get('/unread')
      .then(() => {
        if (cancelled) return;
        unsubscribe = subscribeChat((name, data) => {
          if (name !== 'notify' || isOnChatPage()) return;
          handler.current(data as NotifyEvent);
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
}

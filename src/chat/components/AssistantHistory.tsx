/**
 * Qodo Assistant — the person's conversations with the assistant.
 *
 * «New conversation» files the current one here and starts an empty one; any
 * of them can be opened again from this list and picked up where it was left
 * (the agent keeps each conversation's memory). Laid out like the details
 * panel: full screen on phones, a drawer or a column beside the conversation.
 */

import { useCallback, useEffect, useState } from 'react';
import { History, MessageSquareText, SquarePen, X } from 'lucide-react';
import { chatApi } from '../api';
import { dayLabel } from '../format';
import { useChatContext } from '../context';
import { cx, EmptyState, IconButton, Spinner, useToast } from './ui';

interface Entry {
  id: string;
  title: string;
  current: boolean;
  createdAt: string;
  lastMessageAt: string | null;
}

export function AssistantHistory({ openId, version, onClose, onNew, starting }: { openId: string; version: number; onClose: () => void; onNew: () => void; starting: boolean }) {
  const { t, lang, openConversation } = useChatContext();
  const toast = useToast();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const load = useCallback(() => {
    chatApi
      .get<{ conversations: Entry[] }>('/assistant/conversations')
      .then((data) => setEntries(data.conversations))
      .catch(() => setEntries([]));
  }, []);
  // Reload when the open conversation changes (a new one started, an old one reopened)
  // and as messages arrive, so a new conversation gets its title from its first question.
  useEffect(load, [load, openId, version]);

  const open = async (entry: Entry) => {
    if (entry.id === openId) return;
    setOpening(entry.id);
    try {
      const { conversationId } = await chatApi.post<{ conversationId: string }>(`/assistant/conversations/${entry.id}/open`);
      openConversation(conversationId);
      // On a phone the list covers the conversation: get out of the way.
      if (window.matchMedia('(max-width: 767px)').matches) onClose();
    } catch {
      toast({ title: t('openConversationFailed'), tone: 'error' });
    } finally {
      setOpening(null);
    }
  };

  const when = (entry: Entry) => {
    const iso = entry.lastMessageAt ?? entry.createdAt;
    const time = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
    return `${dayLabel(iso, lang, t)} · ${time}`;
  };

  const past = (entries ?? []).filter((entry) => !(entry.current && !entry.title));

  return (
    <aside
      className="fixed inset-0 z-40 flex flex-col border-qc-line bg-qc-panel md:absolute md:inset-y-0 md:end-0 md:start-auto md:w-[340px] md:border-s md:shadow-2xl xl:static xl:z-auto xl:shrink-0 xl:shadow-none"
      aria-label={t('conversationHistory')}
    >
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-qc-line ps-5 pe-3">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-qc-text">
          <History size={16} className="text-qc-muted" />
          {t('conversationHistory')}
        </h2>
        <IconButton label={t('close')} onClick={onClose}>
          <X size={17} />
        </IconButton>
      </div>
      <div className="border-b border-qc-line p-3">
        <button
          type="button"
          onClick={onNew}
          disabled={starting}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-qc-primary px-3 py-2.5 text-[13.5px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          <SquarePen size={15} />
          {t('newConversation')}
        </button>
      </div>
      <div className="qc-scroll min-h-0 flex-1 overflow-y-auto">
        {entries === null ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : past.length === 0 ? (
          <EmptyState icon={<MessageSquareText size={22} />} title={t('conversationHistory')} body={t('historyEmpty')} />
        ) : (
          <ul className="flex flex-col gap-0.5 p-2">
            {past.map((entry) => {
              const active = entry.id === openId;
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => void open(entry)}
                    disabled={opening !== null}
                    aria-current={active ? 'true' : undefined}
                    className={cx(
                      'flex w-full flex-col items-start gap-1 rounded-xl px-3 py-2.5 text-start transition-colors disabled:cursor-wait',
                      active ? 'bg-qc-primary-soft' : 'hover:bg-qc-hover'
                    )}
                  >
                    <span className={cx('line-clamp-2 text-[13.5px] leading-snug', active ? 'font-semibold text-qc-primary' : 'font-medium text-qc-text')} dir="auto">
                      {entry.title || t('unaskedConversation')}
                    </span>
                    <span className="flex items-center gap-2 text-[11.5px] text-qc-muted">
                      {when(entry)}
                      {entry.current && <span className="rounded-full bg-qc-hover px-1.5 py-px text-[10.5px] font-semibold text-qc-muted">{t('currentConversation')}</span>}
                      {opening === entry.id && <Spinner size={12} />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}

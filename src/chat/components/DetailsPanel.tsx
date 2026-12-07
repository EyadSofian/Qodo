/**
 * The side panel of a conversation: who is in it and how it behaves for me,
 * what is pinned, what was shared, and search within it.
 */

import { useEffect, useMemo, useState } from 'react';
import { Archive, BellOff, Bell, Eraser, FileText, Image as ImageIcon, LogOut, MoreVertical, Pencil, Pin, PinOff, Search, ShieldCheck, ShieldOff, UserMinus, UserPlus, X } from 'lucide-react';
import { ChatApiError, chatApi, fileUrl } from '../api';
import { conversationName, fileSize, fullStamp, isMuted, personName } from '../format';
import { errorText } from '../i18n';
import { loadDetail, refreshConversation, removeConversation, setPinned, upsertConversation, useChat } from '../store';
import { useChatContext } from '../context';
import type { ChatFile, Conversation, Message, NotifyLevel } from '../types';
import { ConversationHeaderAvatar } from './ConversationView';
import { MessageBody, usePlainPreview } from './MessageBody';
import { Avatar, Button, EmptyState, IconButton, Menu, Pill, Segmented, Spinner, TextInput, useConfirm, useToast } from './ui';

export function DetailsPanel({ id, mode, onClose, onJump }: { id: string; mode: 'details' | 'pins' | 'search'; onClose: () => void; onJump: (seq: number, messageId: string) => void }) {
  const { t } = useChatContext();
  const title = mode === 'details' ? t('details') : mode === 'pins' ? t('pinnedMessages') : t('searchMessages');
  return (
    // Full screen on phones, a drawer over the conversation on mid-size
    // screens, and a column beside it only when there is room for both.
    <aside
      className="fixed inset-0 z-40 flex flex-col border-qc-line bg-qc-panel md:absolute md:inset-y-0 md:end-0 md:start-auto md:w-[360px] md:border-s md:shadow-2xl xl:static xl:z-auto xl:shrink-0 xl:shadow-none"
      aria-label={title}
    >
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-qc-line ps-5 pe-3">
        <h2 className="text-[15px] font-semibold text-qc-text">{title}</h2>
        <IconButton label={t('close')} onClick={onClose}>
          <X size={17} />
        </IconButton>
      </div>
      <div className="qc-scroll min-h-0 flex-1 overflow-y-auto">
        {mode === 'details' && <Details id={id} />}
        {mode === 'pins' && <Pins id={id} onJump={onJump} />}
        {mode === 'search' && <InConversationSearch id={id} onJump={onJump} />}
      </div>
    </aside>
  );
}

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="border-b border-qc-line px-4 py-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[11.5px] font-semibold uppercase tracking-normal text-qc-faint">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Details({ id }: { id: string }) {
  const { t, lang, openDialog, closeConversation } = useChatContext();
  const toast = useToast();
  const confirm = useConfirm();
  const conversation = useChat((state) => state.conversations[id]);
  const detail = useChat((state) => state.details[id]);
  const people = useChat((state) => state.people);
  const me = useChat((state) => state.me);
  const assistantId = useChat((state) => state.assistantId);
  const meId = me?.id ?? '';
  const [fileTab, setFileTab] = useState<'media' | 'docs'>('media');
  const [files, setFiles] = useState<ChatFile[] | null>(null);

  useEffect(() => {
    setFiles(null);
    chatApi
      .get<{ files: ChatFile[] }>(`/conversations/${id}/files?kind=${fileTab}`)
      .then((result) => setFiles(result.files))
      .catch(() => setFiles([]));
  }, [id, fileTab, conversation?.lastSeq]);

  if (!conversation) return null;
  const isRoom = conversation.kind === 'group' || conversation.kind === 'channel';
  const myRole = conversation.me?.role;
  const moderator = myRole === 'owner' || myRole === 'admin';
  const canManage = isRoom && (moderator || (me?.isAdmin && conversation.kind === 'channel' && conversation.visibility === 'public'));
  const name = conversationName(conversation, people, meId, t);
  const peer = conversation.kind === 'direct' && conversation.peerId ? people[conversation.peerId] : null;

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
    }
  };

  const updateMe = (patch: Record<string, unknown>) =>
    run(async () => {
      const { conversation: updated } = await chatApi.patch<{ conversation: Conversation }>(`/conversations/${id}/me`, patch);
      upsertConversation(updated);
    });

  const mute = (hours: number | 'forever' | null) =>
    updateMe({ mutedUntil: hours === null ? null : hours === 'forever' ? 'forever' : new Date(Date.now() + hours * 3600_000).toISOString() });

  const muted = isMuted(conversation);

  return (
    <div>
      <div className="flex flex-col items-center gap-2 border-b border-qc-line px-4 py-5 text-center">
        <ConversationHeaderAvatar id={id} size={64} />
        <div>
          <p className="text-[15px] font-semibold text-qc-text">{name}</p>
          {peer && <p className="mt-0.5 text-[12.5px] text-qc-muted">{[peer.title, peer.department].filter(Boolean).join(' · ') || peer.email}</p>}
          {isRoom && (
            <p className="mt-1 flex items-center justify-center gap-1.5 text-[12px] text-qc-muted">
              <Pill tone="neutral">{conversation.kind === 'channel' ? t('channels') : t('groups')}</Pill>
              {conversation.kind === 'channel' && <Pill tone="neutral">{conversation.visibility === 'public' ? 'Public' : 'Private'}</Pill>}
              {conversation.archivedAt && <Pill tone="warn">{t('archived')}</Pill>}
            </p>
          )}
        </div>
        {canManage && (
          <Button pill size="sm" icon={<Pencil size={13} />} onClick={() => openDialog({ type: 'editRoom', conversationId: id })}>
            {t('editInfo')}
          </Button>
        )}
      </div>

      {isRoom && (
        <Section title={t('about')}>
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-qc-text">{conversation.description || <span className="text-qc-faint">{t('noDescription')}</span>}</p>
        </Section>
      )}

      {conversation.me && (
        <Section title={t('notifications')}>
          {isRoom && (
            <Segmented<NotifyLevel>
              value={conversation.me.notifyLevel}
              onChange={(value) => void updateMe({ notifyLevel: value })}
              options={[
                { value: 'all', label: t('notifyAll') },
                { value: 'mentions', label: t('notifyMentions') },
                { value: 'none', label: t('notifyNone') },
              ]}
            />
          )}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {muted && conversation.me.notifyLevel !== 'none' ? (
              <Button pill size="sm" icon={<Bell size={13} />} onClick={() => void mute(null)}>
                {t('unmute')}
                {conversation.me.mutedUntil && new Date(conversation.me.mutedUntil).getFullYear() < 9000 ? ` · ${fullStamp(conversation.me.mutedUntil, lang)}` : ''}
              </Button>
            ) : (
              <Menu
                trigger={({ ref, ...props }) => (
                  <Button pill size="sm" icon={<BellOff size={13} />} ref={ref as (node: HTMLButtonElement | null) => void} {...props}>
                    {t('mute')}
                  </Button>
                )}
                items={[
                  { label: t('mute1h'), onSelect: () => void mute(1) },
                  { label: t('mute8h'), onSelect: () => void mute(8) },
                  { label: t('mute1w'), onSelect: () => void mute(24 * 7) },
                  { label: t('muteForever'), onSelect: () => void mute('forever') },
                ]}
              />
            )}
            <Button pill size="sm" icon={conversation.me.pinnedAt ? <PinOff size={13} /> : <Pin size={13} />} onClick={() => void updateMe({ pinned: !conversation.me?.pinnedAt })}>
              {conversation.me.pinnedAt ? t('unpinChat') : t('pinChat')}
            </Button>
            <Button pill size="sm" icon={<Archive size={13} />} onClick={() => void updateMe({ archived: !conversation.me?.archivedAt })}>
              {conversation.me.archivedAt ? t('unarchiveChat') : t('archiveChat')}
            </Button>
          </div>
        </Section>
      )}

      {isRoom && detail && (
        <Section
          title={`${t('membersTitle')} · ${detail.members.length}`}
          action={
            canManage && !conversation.archivedAt ? (
              <Button pill size="sm" variant="ghost" icon={<UserPlus size={13} />} onClick={() => openDialog({ type: 'addMembers', conversationId: id })}>
                {t('add')}
              </Button>
            ) : undefined
          }
        >
          <ul className="-mx-2">
            {detail.members.map((member) => {
              const person = people[member.userId];
              const canRemove = canManage && member.role !== 'owner' && member.userId !== meId && (member.role !== 'admin' || myRole === 'owner');
              const canRole = moderator && member.role !== 'owner' && member.userId !== meId;
              return (
                <li key={member.userId} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-qc-hover">
                  <Avatar person={person} name={person?.name ?? '?'} size={30} online={person?.online} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-qc-text">
                      {personName(member.userId, people, meId, t, assistantId)}
                    </span>
                    <span className="block truncate text-[11.5px] text-qc-faint">{person?.title || person?.department || ''}</span>
                  </span>
                  {member.role !== 'member' && <Pill tone="primary">{member.role === 'owner' ? t('owner') : t('adminRole')}</Pill>}
                  {(canRemove || canRole) && (
                    <Menu
                      trigger={({ ref, ...props }) => (
                        <IconButton size="sm" label={t('more')} ref={ref as (node: HTMLButtonElement | null) => void} {...props}>
                          <MoreVertical size={14} />
                        </IconButton>
                      )}
                      items={[
                        ...(canRole
                          ? [
                              {
                                label: member.role === 'admin' ? t('removeAdmin') : t('makeAdmin'),
                                icon: member.role === 'admin' ? <ShieldOff size={14} /> : <ShieldCheck size={14} />,
                                onSelect: () =>
                                  void run(async () => {
                                    await chatApi.patch(`/conversations/${id}/members/${member.userId}`, { role: member.role === 'admin' ? 'member' : 'admin' });
                                    await loadDetail(id);
                                  }),
                              },
                            ]
                          : []),
                        ...(canRemove
                          ? [
                              {
                                label: t('removeMember'),
                                icon: <UserMinus size={14} />,
                                danger: true,
                                onSelect: async () => {
                                  if (!(await confirm(t('confirmRemoveMember', { name: person?.name ?? '' }), { danger: true, confirmLabel: t('remove') }))) return;
                                  await run(async () => {
                                    await chatApi.del(`/conversations/${id}/members/${member.userId}`);
                                    await loadDetail(id);
                                  });
                                },
                              },
                            ]
                          : []),
                      ]}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section title={t('files')} action={<Segmented value={fileTab} onChange={setFileTab} options={[{ value: 'media', label: t('media') }, { value: 'docs', label: t('documents') }]} />}>
        {files === null ? (
          <div className="flex justify-center py-4">
            <Spinner />
          </div>
        ) : files.length === 0 ? (
          <p className="py-3 text-center text-[12.5px] text-qc-faint">{t('noFiles')}</p>
        ) : fileTab === 'media' ? (
          <div className="grid grid-cols-3 gap-1">
            {files.map((file) => (
              <a key={file.id} href={fileUrl(file.id)} target="_blank" rel="noopener noreferrer" className="aspect-square overflow-hidden rounded-lg bg-qc-sunken">
                {file.mime.startsWith('image/') && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.mime) ? (
                  <img src={fileUrl(file.id)} alt={file.name} loading="lazy" className="h-full w-full object-cover" />
                ) : (
                  <span className="grid h-full place-items-center text-qc-faint">
                    <ImageIcon size={18} />
                  </span>
                )}
              </a>
            ))}
          </div>
        ) : (
          <ul className="space-y-1">
            {files.map((file) => (
              <li key={file.id}>
                <a href={fileUrl(file.id, true)} download={file.name} className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-qc-hover">
                  <FileText size={16} className="shrink-0 text-qc-muted" />
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-qc-text">{file.name}</span>
                  <span className="shrink-0 text-[11px] text-qc-faint" dir="ltr">
                    {fileSize(file.size)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <div className="space-y-1 px-4 py-3">
        <button
          type="button"
          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-start text-[13px] text-qc-text hover:bg-qc-hover"
          onClick={async () => {
            if (await confirm(t('confirmClear'), { confirmLabel: t('clearChat') })) {
              await run(async () => {
                await chatApi.patch(`/conversations/${id}/me`, { clear: true });
                await refreshConversation(id);
                closeConversation();
              });
            }
          }}
        >
          <Eraser size={15} className="text-qc-muted" />
          {t('clearChat')}
        </button>
        {canManage && myRole && (
          <button
            type="button"
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-start text-[13px] text-qc-text hover:bg-qc-hover"
            onClick={() =>
              void run(async () => {
                const { conversation: updated } = await chatApi.patch<{ conversation: Conversation }>(`/conversations/${id}`, { archived: !conversation.archivedAt });
                upsertConversation(updated);
              })
            }
          >
            <Archive size={15} className="text-qc-muted" />
            {conversation.archivedAt ? t('unarchiveRoom') : t('archiveRoom')}
          </button>
        )}
        {isRoom && (
          <button
            type="button"
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-start text-[13px] text-qc-danger hover:bg-qc-danger/10"
            onClick={async () => {
              if (!(await confirm(t('confirmLeave', { name }), { danger: true, confirmLabel: t('leave') }))) return;
              await run(async () => {
                await chatApi.post(`/conversations/${id}/leave`);
                removeConversation(id);
                closeConversation();
              });
            }}
          >
            <LogOut size={15} />
            {t('leave')}
          </button>
        )}
      </div>
    </div>
  );
}

function Pins({ id, onJump }: { id: string; onJump: (seq: number, messageId: string) => void }) {
  const { t, lang } = useChatContext();
  const toast = useToast();
  const detail = useChat((state) => state.details[id]);
  const conversation = useChat((state) => state.conversations[id]);
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  if (!detail) return <div className="flex justify-center py-8"><Spinner /></div>;
  if (detail.pins.length === 0) return <EmptyState icon={<Pin size={18} />} title={t('noPins')} />;
  const isRoom = conversation?.kind === 'group' || conversation?.kind === 'channel';
  const canUnpin = !isRoom || conversation?.me?.role === 'owner' || conversation?.me?.role === 'admin';
  return (
    <ul className="space-y-1 p-2">
      {detail.pins.map((message) => (
        <li key={message.id} className="group flex gap-2 rounded-xl px-3 py-3 transition-colors hover:bg-qc-hover">
          <button type="button" className="min-w-0 flex-1 text-start" onClick={() => onJump(message.seq, message.id)}>
            <p className="text-[12px] font-semibold text-qc-text">
              {personName(message.senderId, people, meId, t, assistantId)} · <span className="font-normal text-qc-faint">{fullStamp(message.createdAt, lang)}</span>
            </p>
            <MessageBody body={message.body || (message.task ? message.task.title : '')} className="mt-1 line-clamp-4 text-[12.5px] text-qc-muted" />
          </button>
          {canUnpin && (
            <IconButton
              size="sm"
              label={t('unpin')}
              onClick={() => setPinned(id, message.id, false).catch((error) => toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' }))}
            >
              <PinOff size={14} />
            </IconButton>
          )}
        </li>
      ))}
    </ul>
  );
}

export function SearchResults({ results, onOpen, showConversation }: { results: Message[]; onOpen: (message: Message) => void; showConversation?: boolean }) {
  const { t, lang } = useChatContext();
  const people = useChat((state) => state.people);
  const conversations = useChat((state) => state.conversations);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  const preview = usePlainPreview();
  return (
    <ul className="space-y-1 p-2">
      {results.map((message) => {
        const conversation = conversations[message.conversationId];
        return (
          <li key={message.id}>
            <button type="button" onClick={() => onOpen(message)} className="flex w-full gap-2.5 rounded-xl px-3 py-3 text-start transition-colors hover:bg-qc-hover">
              <Avatar person={people[message.senderId]} name={personName(message.senderId, people, meId, t, assistantId)} size={28} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[12.5px] font-semibold text-qc-text">
                    {personName(message.senderId, people, meId, t, assistantId)}
                    {showConversation && conversation && (
                      <span className="font-normal text-qc-faint"> · {t('in', { name: conversationName(conversation, people, meId, t) })}</span>
                    )}
                  </span>
                  <span className="shrink-0 text-[11px] text-qc-faint">{fullStamp(message.createdAt, lang)}</span>
                </span>
                <span className="mt-0.5 line-clamp-2 block text-[12.5px] text-qc-muted">{preview(message.body) || message.task?.title || t('file')}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function InConversationSearch({ id, onJump }: { id: string; onJump: (seq: number, messageId: string) => void }) {
  const { t } = useChatContext();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Message[] | null>(null);
  const trimmed = useMemo(() => query.trim(), [query]);
  useEffect(() => {
    if (trimmed.length < 2) {
      setResults(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      chatApi
        .get<{ results: Message[] }>(`/search?q=${encodeURIComponent(trimmed)}&conversationId=${id}`, controller.signal)
        .then((result) => setResults(result.results))
        .catch(() => {});
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, id]);
  return (
    <div>
      <div className="relative border-b border-qc-line p-3">
        <Search size={15} className="pointer-events-none absolute start-6 top-1/2 -translate-y-1/2 text-qc-faint" />
        <TextInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('searchMessages')} className="ps-9" autoFocus />
      </div>
      {results && results.length === 0 && <EmptyState icon={<Search size={18} />} title={t('noResults')} />}
      {results && results.length > 0 && <SearchResults results={results} onOpen={(message) => onJump(message.seq, message.id)} />}
    </div>
  );
}


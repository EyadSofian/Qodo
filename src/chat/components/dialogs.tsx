/**
 * Qodo Chat — dialogs: start a chat, create a room, browse channels, add
 * members, edit a room, assign a task (as yourself or as the assistant),
 * message several people, forward, message info, and the AI panel.
 */

import { useEffect, useMemo, useState } from 'react';
import { Bot, Check, Hash, Megaphone, Search, Sparkles, User } from 'lucide-react';
import { ChatApiError, chatApi } from '../api';
import { conversationName, dayLabel, personName, timeOf } from '../format';
import { errorText } from '../i18n';
import { loadDetail, upsertConversation, useChat } from '../store';
import { useChatContext, type DialogRequest, type TaskPrefill } from '../context';
import type { ChannelListing, Conversation, ConversationDetail, Person, TaskPriority } from '../types';
import { ConversationHeaderAvatar } from './ConversationView';
import { usePlainPreview } from './MessageBody';
import { Avatar, Button, cx, EmptyState, Field, Modal, Pill, Segmented, Spinner, TextArea, TextInput, useToast } from './ui';

/* ── people picker ─────────────────────────────────────────────────── */

function PeoplePicker({
  selected,
  onChange,
  exclude = [],
  single = false,
  max,
  includeSelf = false,
}: {
  selected: string[];
  onChange: (ids: string[]) => void;
  exclude?: string[];
  single?: boolean;
  max?: number;
  includeSelf?: boolean;
}) {
  const { t } = useChatContext();
  const peopleList = useChat((state) => state.peopleList);
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const [query, setQuery] = useState('');
  const hidden = useMemo(() => new Set([...(includeSelf ? [] : [meId]), ...exclude]), [meId, exclude, includeSelf]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return peopleList
      .filter((person) => !hidden.has(person.id))
      .filter((person) => !q || `${person.name} ${person.department} ${person.title} ${person.email ?? ''}`.toLowerCase().includes(q));
  }, [peopleList, hidden, query]);
  const toggle = (person: Person) => {
    if (single) return onChange([person.id]);
    if (selected.includes(person.id)) onChange(selected.filter((id) => id !== person.id));
    else if (!max || selected.length < max) onChange([...selected, person.id]);
  };
  return (
    <div>
      {!single && selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-qc-line px-4 py-2.5">
          {selected.map((id) => (
            <button key={id} type="button" onClick={() => onChange(selected.filter((entry) => entry !== id))} className="inline-flex h-7 items-center gap-1.5 rounded-full border border-qc-line bg-qc-sunken pe-2.5 ps-1 text-[12px] text-qc-text hover:border-qc-danger/40">
              <Avatar person={people[id]} size={20} />
              {people[id]?.name}
              <span className="text-qc-faint">×</span>
            </button>
          ))}
        </div>
      )}
      <div className="relative px-4 py-2.5">
        <Search size={15} className="pointer-events-none absolute start-7 top-1/2 -translate-y-1/2 text-qc-faint" />
        <TextInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('searchPeople')} className="ps-9" data-autofocus />
      </div>
      <ul className="qc-scroll max-h-[46dvh] overflow-y-auto pb-2">
        {filtered.map((person) => {
          const isSelected = selected.includes(person.id);
          return (
            <li key={person.id}>
              <button type="button" onClick={() => toggle(person)} className={cx('flex w-full items-center gap-3 px-4 py-2 text-start hover:bg-qc-hover', isSelected && 'bg-qc-primary-soft')}>
                <Avatar person={person} size={34} online={person.online} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-qc-text">{person.name}</span>
                  <span className="block truncate text-[12px] text-qc-muted">{[person.title, person.department].filter(Boolean).join(' · ') || person.email}</span>
                </span>
                {!single && (
                  <span className={cx('grid h-5 w-5 place-items-center rounded border', isSelected ? 'border-qc-primary bg-qc-primary text-qc-on-primary' : 'border-qc-strong')}>
                    {isSelected && <Check size={13} />}
                  </span>
                )}
              </button>
            </li>
          );
        })}
        {filtered.length === 0 && <p className="px-4 py-6 text-center text-[12.5px] text-qc-faint">{t('noResults')}</p>}
      </ul>
    </div>
  );
}

function useRun() {
  const { t } = useChatContext();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    try {
      return await action();
    } catch (error) {
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/* ── new chat ──────────────────────────────────────────────────────── */

function NewChatDialog({ onClose }: { onClose: () => void }) {
  const { t, openConversation } = useChatContext();
  const { run } = useRun();
  return (
    <Modal open onClose={onClose} title={t('newChat')}>
      <PeoplePicker
        single
        selected={[]}
        onChange={async ([id]) => {
          const result = await run(() => chatApi.post<{ conversation: Conversation }>('/conversations/direct', { userId: id }));
          if (result) {
            upsertConversation(result.conversation);
            onClose();
            openConversation(result.conversation.id);
          }
        }}
      />
    </Modal>
  );
}

/* ── new group / channel ───────────────────────────────────────────── */

function NewRoomDialog({ kind, onClose }: { kind: 'group' | 'channel'; onClose: () => void }) {
  const { t, openConversation } = useChatContext();
  const { busy, run } = useRun();
  const [step, setStep] = useState<'members' | 'info'>(kind === 'group' ? 'members' : 'info');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [posting, setPosting] = useState<'all' | 'admins'>('all');
  const create = async () => {
    const result = await run(() =>
      chatApi.post<{ conversation: Conversation }>('/conversations', { kind, title, description, memberIds, visibility, posting })
    );
    if (result) {
      upsertConversation(result.conversation);
      onClose();
      openConversation(result.conversation.id);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={kind === 'group' ? t('newGroup') : t('newChannel')}
      footer={
        step === 'members' ? (
          <>
            <span className="me-auto text-[12px] text-qc-muted">{t('selected', { count: memberIds.length })}</span>
            <Button pill onClick={onClose}>{t('cancel')}</Button>
            <Button pill variant="primary" disabled={kind === 'group' && memberIds.length === 0} onClick={() => setStep('info')}>
              {t('confirm')}
            </Button>
          </>
        ) : (
          <>
            {kind === 'group' && <Button pill onClick={() => setStep('members')} className="me-auto">{t('back')}</Button>}
            <Button pill onClick={onClose}>{t('cancel')}</Button>
            <Button pill variant="primary" disabled={!title.trim() || busy} onClick={() => void create()}>
              {t('create')}
            </Button>
          </>
        )
      }
    >
      {step === 'members' ? (
        <PeoplePicker selected={memberIds} onChange={setMemberIds} />
      ) : (
        <div className="space-y-4 p-4">
          <Field label={kind === 'group' ? t('groupName') : t('channelName')}>
            <TextInput value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} data-autofocus />
          </Field>
          <Field label={t('description')}>
            <TextArea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} maxLength={500} />
          </Field>
          {kind === 'channel' && (
            <>
              <Field label={t('visibility')}>
                <div className="space-y-1.5">
                  {(['public', 'private'] as const).map((value) => (
                    <label key={value} className={cx('flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2', visibility === value ? 'border-qc-primary bg-qc-primary-soft' : 'border-qc-line')}>
                      <input type="radio" name="visibility" checked={visibility === value} onChange={() => setVisibility(value)} className="accent-[rgb(var(--qc-primary))]" />
                      <span className="text-[13px] text-qc-text">{value === 'public' ? t('publicChannel') : t('privateChannel')}</span>
                    </label>
                  ))}
                </div>
              </Field>
              <Field label={t('posting')}>
                <Segmented value={posting} onChange={setPosting} options={[{ value: 'all', label: t('postingAll') }, { value: 'admins', label: t('postingAdmins') }]} />
              </Field>
              <Field label={t('chooseMembers')}>
                <div className="-mx-4 rounded-lg border-y border-qc-line">
                  <PeoplePicker selected={memberIds} onChange={setMemberIds} />
                </div>
              </Field>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ── browse channels ───────────────────────────────────────────────── */

function BrowseChannelsDialog({ onClose }: { onClose: () => void }) {
  const { t, openConversation } = useChatContext();
  const { run } = useRun();
  const [query, setQuery] = useState('');
  const [channels, setChannels] = useState<ChannelListing[] | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      chatApi
        .get<{ channels: ChannelListing[] }>(`/channels?q=${encodeURIComponent(query.trim())}`)
        .then((result) => setChannels(result.channels))
        .catch(() => setChannels([]));
    }, 200);
    return () => clearTimeout(timer);
  }, [query]);
  const join = async (channel: ChannelListing) => {
    if (channel.joined) {
      onClose();
      openConversation(channel.id);
      return;
    }
    const result = await run(() => chatApi.post<{ conversation: Conversation }>(`/channels/${channel.id}/join`));
    if (result) {
      upsertConversation(result.conversation);
      onClose();
      openConversation(result.conversation.id);
    }
  };
  return (
    <Modal open onClose={onClose} title={t('browseChannels')} width={560}>
      <div className="relative p-4 pb-2">
        <Search size={15} className="pointer-events-none absolute start-7 top-[calc(50%+4px)] -translate-y-1/2 text-qc-faint" />
        <TextInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('searchChats')} className="ps-9" data-autofocus />
      </div>
      {channels === null ? (
        <div className="flex justify-center py-8"><Spinner /></div>
      ) : channels.length === 0 ? (
        <EmptyState icon={<Hash size={18} />} title={t('noResults')} />
      ) : (
        <ul className="divide-y divide-qc-line pb-2">
          {channels.map((channel) => (
            <li key={channel.id} className="flex items-center gap-3 px-4 py-3">
              <Avatar name={channel.title} color={channel.avatarColor} size={38} square icon={channel.posting === 'admins' ? <Megaphone size={16} /> : <Hash size={16} />} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13.5px] font-medium text-qc-text">{channel.title}</p>
                <p className="truncate text-[12px] text-qc-muted">
                  {channel.memberCount} {t('members')}
                  {channel.description ? ` · ${channel.description}` : ''}
                </p>
              </div>
              <Button pill size="sm" variant={channel.joined ? 'secondary' : 'primary'} onClick={() => void join(channel)}>
                {channel.joined ? t('open') : t('join')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/* ── add members / edit room ───────────────────────────────────────── */

function AddMembersDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { t } = useChatContext();
  const detail = useChat((state) => state.details[conversationId]);
  const { busy, run } = useRun();
  const [ids, setIds] = useState<string[]>([]);
  const existing = useMemo(() => detail?.members.map((member) => member.userId) ?? [], [detail]);
  return (
    <Modal
      open
      onClose={onClose}
      title={t('addMembers')}
      footer={
        <>
          <Button pill onClick={onClose}>{t('cancel')}</Button>
          <Button pill
            variant="primary"
            disabled={ids.length === 0 || busy}
            onClick={async () => {
              const result = await run(() => chatApi.post<ConversationDetail>(`/conversations/${conversationId}/members`, { userIds: ids }));
              if (result) {
                await loadDetail(conversationId);
                onClose();
              }
            }}
          >
            {t('add')}
          </Button>
        </>
      }
    >
      <PeoplePicker selected={ids} onChange={setIds} exclude={existing} />
    </Modal>
  );
}

function EditRoomDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { t } = useChatContext();
  const conversation = useChat((state) => state.conversations[conversationId]);
  const { busy, run } = useRun();
  const [title, setTitle] = useState(conversation?.title ?? '');
  const [description, setDescription] = useState(conversation?.description ?? '');
  const [posting, setPosting] = useState(conversation?.posting ?? 'all');
  const [visibility, setVisibility] = useState(conversation?.visibility ?? 'private');
  if (!conversation) return null;
  return (
    <Modal
      open
      onClose={onClose}
      title={t('editInfo')}
      footer={
        <>
          <Button pill onClick={onClose}>{t('cancel')}</Button>
          <Button pill
            variant="primary"
            disabled={!title.trim() || busy}
            onClick={async () => {
              const result = await run(() =>
                chatApi.patch<{ conversation: Conversation }>(`/conversations/${conversationId}`, {
                  title,
                  description,
                  ...(conversation.kind === 'channel' ? { posting, visibility } : {}),
                })
              );
              if (result) {
                upsertConversation(result.conversation);
                onClose();
              }
            }}
          >
            {t('save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 p-4">
        <Field label={t('name')}>
          <TextInput value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} />
        </Field>
        <Field label={t('description')}>
          <TextArea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} maxLength={500} />
        </Field>
        {conversation.kind === 'channel' && (
          <>
            <Field label={t('visibility')}>
              <Segmented value={visibility} onChange={setVisibility} options={[{ value: 'public', label: 'Public' }, { value: 'private', label: 'Private' }]} />
            </Field>
            <Field label={t('posting')}>
              <Segmented value={posting} onChange={setPosting} options={[{ value: 'all', label: t('postingAll') }, { value: 'admins', label: t('postingAdmins') }]} />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ── assign task ───────────────────────────────────────────────────── */

function TaskDialog({ request, onClose }: { request: Extract<DialogRequest, { type: 'task' }>; onClose: () => void }) {
  const { t, openConversation } = useChatContext();
  const toast = useToast();
  const preview = usePlainPreview();
  const capabilities = useChat((state) => state.capabilities);
  const people = useChat((state) => state.people);
  const conversation = useChat((state) => (request.conversationId ? state.conversations[request.conversationId] : undefined));
  const { busy, run } = useRun();
  const sourceText = request.message ? preview(request.message.body) : '';
  const defaults: TaskPrefill = {
    title: sourceText.slice(0, 120),
    details: sourceText.length > 120 ? sourceText : '',
    dueDate: null,
    priority: 'normal',
    note: '',
    asAssistant: false,
    ...request.prefill,
  };
  const meId = useChat((state) => state.me?.id ?? '');
  // Converting "please do X" that somebody sent me: it is mine. Converting a
  // message that names people: it is theirs.
  const initialAssignees = (() => {
    if (request.assigneeIds?.length) return request.assigneeIds;
    const mentioned = request.message?.mentions.filter((id) => id !== meId).slice(0, 5) ?? [];
    if (mentioned.length) return mentioned;
    if (request.message && request.message.senderId !== meId) return [meId];
    return [];
  })();
  const [assigneeIds, setAssigneeIds] = useState<string[]>(initialAssignees);
  const [title, setTitle] = useState(defaults.title);
  const [details, setDetails] = useState(defaults.details);
  const [dueDate, setDueDate] = useState(defaults.dueDate ?? '');
  const [priority, setPriority] = useState<TaskPriority>(defaults.priority);
  const [note, setNote] = useState(defaults.note);
  const [asAssistant, setAsAssistant] = useState(defaults.asAssistant && Boolean(capabilities?.canSpeakAsAssistant));
  const [picking, setPicking] = useState(assigneeIds.length === 0);
  const system = capabilities?.taskSystem === 'qodo-tasks' ? t('taskSystem_qodo') : t('taskSystem_chat');

  const submit = async () => {
    const result = await run(() =>
      chatApi.post<{ results: { assigneeId: string; ok: boolean; error?: string; conversationId?: string }[] }>('/tasks', {
        title,
        details,
        dueDate: dueDate || null,
        priority,
        note,
        assigneeIds,
        asAssistant,
        conversationId: request.conversationId,
        sourceMessageId: request.message?.id,
      })
    );
    if (!result) return;
    const ok = result.results.filter((entry) => entry.ok);
    const failed = result.results.filter((entry) => !entry.ok);
    if (failed.length === 0) {
      toast({ title: t('taskCreated', { count: ok.length }), tone: 'ok' });
      onClose();
      if (!request.conversationId && ok.length === 1 && ok[0].conversationId && !asAssistant) openConversation(ok[0].conversationId);
    } else {
      toast({
        title: t('taskPartial', { ok: ok.length, failed: failed.length }),
        body: failed.map((entry) => `${people[entry.assigneeId]?.name ?? ''}: ${errorText(t, entry.error)}`).join(' — '),
        tone: 'error',
      });
      if (ok.length) setAssigneeIds(failed.map((entry) => entry.assigneeId));
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={request.message ? t('convertToTask') : t('assignTask')}
      width={560}
      footer={
        <>
          <span className="me-auto truncate text-[11.5px] text-qc-faint">{t('taskCreatedIn', { system })}</span>
          <Button pill onClick={onClose}>{t('cancel')}</Button>
          <Button pill variant="primary" disabled={busy || !title.trim() || assigneeIds.length === 0} onClick={() => void submit()}>
            {busy ? <Spinner size={14} /> : t('create')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 p-4">
        {conversation && (
          <div className="flex items-center gap-2 rounded-lg bg-qc-sunken px-3 py-2 text-[12px] text-qc-muted">
            <ConversationHeaderAvatar id={conversation.id} size={20} />
            <span className="truncate">{conversationName(conversation, people, '', t)}</span>
          </div>
        )}
        <Field label={t('taskTitle')}>
          <TextInput value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} data-autofocus />
        </Field>
        <Field label={t('taskDetails')}>
          <TextArea value={details} onChange={(event) => setDetails(event.target.value)} rows={3} maxLength={4000} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('dueDate')}>
            <TextInput type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} dir="ltr" />
          </Field>
          <Field label={t('priority')}>
            <select
              value={priority}
              onChange={(event) => setPriority(event.target.value as TaskPriority)}
              className="h-9 w-full rounded-lg border border-qc-line bg-qc-panel px-2.5 text-[13px] text-qc-text focus:border-qc-primary focus:outline-none"
            >
              {(['low', 'normal', 'high', 'urgent'] as const).map((value) => (
                <option key={value} value={value}>
                  {t(`priority_${value}` as const)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={`${t('assignees')}${assigneeIds.length ? ` · ${assigneeIds.length}` : ''}`}>
          <div className="rounded-lg border border-qc-line">
            {!picking && (
              <div className="flex flex-wrap items-center gap-1.5 p-2">
                {assigneeIds.map((id) => (
                  <Pill key={id} tone="primary">
                    {people[id]?.name ?? id}
                  </Pill>
                ))}
                <Button pill size="sm" variant="ghost" onClick={() => setPicking(true)}>
                  {t('edit')}
                </Button>
              </div>
            )}
            {picking && <PeoplePicker selected={assigneeIds} onChange={setAssigneeIds} max={capabilities?.limits.dispatchRecipients} includeSelf />}
          </div>
        </Field>
        <Field label={t('noteToAssignee')}>
          <TextArea value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={1000} />
        </Field>
        {capabilities?.canSpeakAsAssistant && (
          <Field label={t('sendAs')}>
            <div className="grid gap-2 sm:grid-cols-2">
              {[
                { value: false, label: t('sendAsMe'), icon: <User size={15} /> },
                { value: true, label: t('sendAsAssistant'), icon: <Bot size={15} /> },
              ].map((option) => (
                <button
                  key={String(option.value)}
                  type="button"
                  onClick={() => setAsAssistant(option.value)}
                  className={cx('flex items-center gap-2 rounded-lg border px-3 py-2 text-start text-[12.5px]', asAssistant === option.value ? 'border-qc-primary bg-qc-primary-soft text-qc-text' : 'border-qc-line text-qc-muted hover:bg-qc-hover')}
                >
                  {option.icon}
                  {option.label}
                </button>
              ))}
            </div>
          </Field>
        )}
      </div>
    </Modal>
  );
}

/* ── message several people ────────────────────────────────────────── */

function DispatchDialog({ request, onClose }: { request: Extract<DialogRequest, { type: 'dispatch' }>; onClose: () => void }) {
  const { t } = useChatContext();
  const toast = useToast();
  const capabilities = useChat((state) => state.capabilities);
  const { busy, run } = useRun();
  const [recipientIds, setRecipientIds] = useState<string[]>(request.prefill?.recipientIds ?? []);
  const [body, setBody] = useState(request.prefill?.body ?? '');
  const [asAssistant, setAsAssistant] = useState(Boolean(capabilities?.canSpeakAsAssistant && request.prefill));
  return (
    <Modal
      open
      onClose={onClose}
      title={t('sendAnnouncement')}
      width={560}
      footer={
        <>
          <Button pill onClick={onClose}>{t('cancel')}</Button>
          <Button pill
            variant="primary"
            disabled={busy || !body.trim() || recipientIds.length === 0}
            onClick={async () => {
              const result = await run(() =>
                chatApi.post<{ results: { ok: boolean }[] }>('/dispatch/message', { recipientIds, body, asAssistant })
              );
              if (result) {
                toast({ title: t('dispatchSent', { count: result.results.filter((entry) => entry.ok).length }), tone: 'ok' });
                onClose();
              }
            }}
          >
            {t('send')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 p-4">
        <Field label={t('message')}>
          <TextArea value={body} onChange={(event) => setBody(event.target.value)} rows={4} maxLength={capabilities?.limits.messageLength} data-autofocus />
        </Field>
        {capabilities?.canSpeakAsAssistant && (
          <Field label={t('sendAs')}>
            <Segmented
              value={asAssistant ? 'assistant' : 'me'}
              onChange={(value) => setAsAssistant(value === 'assistant')}
              options={[
                { value: 'me', label: t('sendAsMe') },
                { value: 'assistant', label: t('sendAsAssistant') },
              ]}
            />
          </Field>
        )}
        <Field label={`${t('recipients')}${recipientIds.length ? ` · ${recipientIds.length}` : ''}`}>
          <div className="-mx-4 border-y border-qc-line">
            <PeoplePicker selected={recipientIds} onChange={setRecipientIds} max={capabilities?.limits.dispatchRecipients} />
          </div>
        </Field>
      </div>
    </Modal>
  );
}

/* ── forward ───────────────────────────────────────────────────────── */

function ForwardDialog({ request, onClose }: { request: Extract<DialogRequest, { type: 'forward' }>; onClose: () => void }) {
  const { t } = useChatContext();
  const toast = useToast();
  const conversations = useChat((state) => state.conversations);
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const { busy, run } = useRun();
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const targets = useMemo(
    () =>
      Object.values(conversations)
        .filter((entry) => entry.kind !== 'assistant' && !entry.archivedAt)
        .filter((entry) => !(entry.kind === 'channel' && entry.posting === 'admins' && entry.me?.role === 'member'))
        .filter((entry) => conversationName(entry, people, meId, t).toLowerCase().includes(query.trim().toLowerCase()))
        .sort((a, b) => new Date(b.lastMessageAt ?? b.createdAt).getTime() - new Date(a.lastMessageAt ?? a.createdAt).getTime()),
    [conversations, people, meId, t, query]
  );
  return (
    <Modal
      open
      onClose={onClose}
      title={t('forwardTo')}
      footer={
        <>
          <Button pill onClick={onClose}>{t('cancel')}</Button>
          <Button pill
            variant="primary"
            disabled={busy || selected.length === 0}
            onClick={async () => {
              const result = await run(() =>
                chatApi.post<{ results: { ok: boolean }[] }>(`/conversations/${request.conversationId}/messages/${request.message.id}/forward`, {
                  conversationIds: selected,
                })
              );
              if (result) {
                toast({ title: t('forwardDone'), tone: 'ok' });
                onClose();
              }
            }}
          >
            {t('forward')}
          </Button>
        </>
      }
    >
      <div className="px-4 py-2.5">
        <TextInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('searchChats')} data-autofocus />
      </div>
      <ul className="pb-2">
        {targets.map((conversation) => {
          const isSelected = selected.includes(conversation.id);
          return (
            <li key={conversation.id}>
              <button
                type="button"
                onClick={() => setSelected(isSelected ? selected.filter((id) => id !== conversation.id) : selected.length < 10 ? [...selected, conversation.id] : selected)}
                className={cx('flex w-full items-center gap-3 px-4 py-2 text-start hover:bg-qc-hover', isSelected && 'bg-qc-primary-soft')}
              >
                <ConversationHeaderAvatar id={conversation.id} size={32} />
                <span className="min-w-0 flex-1 truncate text-[13px] text-qc-text">{conversationName(conversation, people, meId, t)}</span>
                <span className={cx('grid h-5 w-5 place-items-center rounded border', isSelected ? 'border-qc-primary bg-qc-primary text-qc-on-primary' : 'border-qc-strong')}>
                  {isSelected && <Check size={13} />}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

/* ── message info ──────────────────────────────────────────────────── */

type MessageInfo = {
  readBy: string[];
  deliveredTo: string[];
  pending: string[];
  hidden: number;
  sentAt?: string;
  times?: Record<string, { readAt?: string; deliveredAt?: string }>;
};

function MessageInfoDialog({ request, onClose }: { request: Extract<DialogRequest, { type: 'messageInfo' }>; onClose: () => void }) {
  const { t, lang } = useChatContext();
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  const [info, setInfo] = useState<MessageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    chatApi
      .get<MessageInfo>(`/conversations/${request.conversationId}/messages/${request.message.id}/info`)
      .then(setInfo)
      .catch((failure: ChatApiError) => setError(failure.code));
  }, [request.conversationId, request.message.id]);
  // «١٠:٤٢» today, «امبارح ١٠:٤٢», else the day and the time.
  const when = (iso?: string) => {
    if (!iso) return '';
    const day = dayLabel(iso, lang, t);
    return day === t('today') ? timeOf(iso, lang) : `${day} ${timeOf(iso, lang)}`;
  };
  const group = (title: string, ids: string[], stamp?: 'readAt' | 'deliveredAt') =>
    ids.length > 0 && (
      <div className="px-4 py-3">
        <p className="mb-2 text-[11.5px] font-semibold text-qc-faint">
          {title} · {ids.length}
        </p>
        <ul className="space-y-1.5">
          {[...ids]
            // The earliest first, as they read it; people with no time recorded at the end.
            .sort((a, b) => (stamp ? String(info?.times?.[a]?.[stamp] ?? '~').localeCompare(String(info?.times?.[b]?.[stamp] ?? '~')) : 0))
            .map((id) => {
              const at = stamp ? info?.times?.[id]?.[stamp] : undefined;
              return (
                <li key={id} className="flex items-center gap-2.5">
                  <Avatar person={people[id]} size={26} />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-qc-text">{personName(id, people, meId, t, assistantId)}</span>
                  {at && (
                    <span className="shrink-0 text-[11.5px] tabular-nums text-qc-muted" title={new Date(at).toLocaleString()}>
                      {when(at)}
                    </span>
                  )}
                </li>
              );
            })}
        </ul>
      </div>
    );
  return (
    <Modal open onClose={onClose} title={t('messageInfo')} width={400}>
      {error ? (
        <p className="p-4 text-[13px] text-qc-danger">{errorText(t, error)}</p>
      ) : !info ? (
        <div className="flex justify-center py-8"><Spinner /></div>
      ) : (
        <div className="divide-y divide-qc-line">
          {info.sentAt && <p className="px-4 py-2.5 text-[12px] text-qc-muted">{t('messageSentAt', { time: when(info.sentAt) })}</p>}
          {group(t('readBy'), info.readBy, 'readAt')}
          {group(t('deliveredTo'), info.deliveredTo, 'deliveredAt')}
          {group(t('notDelivered'), info.pending)}
          {info.hidden > 0 && <p className="px-4 py-3 text-[12px] text-qc-faint">{t('receiptsHidden', { count: info.hidden })}</p>}
        </div>
      )}
    </Modal>
  );
}

/* ── AI ────────────────────────────────────────────────────────────── */

function AiDialog({ request, onClose }: { request: Extract<DialogRequest, { type: 'ai' }>; onClose: () => void }) {
  const { t, lang, openDialog } = useChatContext();
  const capabilities = useChat((state) => state.capabilities);
  const people = useChat((state) => state.people);
  const [mode, setMode] = useState(request.mode);
  const [summary, setSummary] = useState<{ summary: string; decisions: string[]; openQuestions: string[] } | null>(null);
  const [suggestions, setSuggestions] = useState<{ title: string; details: string; assigneeId: string | null; dueDate: string | null }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const enabled = capabilities?.ai.enabled;

  const analyse = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'summary') {
        setSummary(await chatApi.post(`/conversations/${request.conversationId}/ai/summary`, { language: lang }));
      } else {
        const result = await chatApi.post<{ suggestions: typeof suggestions }>(`/conversations/${request.conversationId}/ai/tasks`, { language: lang });
        setSuggestions(result.suggestions);
      }
    } catch (failure) {
      setError((failure as ChatApiError).code);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={t('ai')} width={560}>
      {!enabled ? (
        <EmptyState icon={<Sparkles size={18} />} title={t('aiOff')} body={t('aiOffBody')} />
      ) : (
        <div className="space-y-4 p-4">
          <div className="flex items-center justify-between gap-2">
            <Segmented value={mode} onChange={setMode} options={[{ value: 'summary', label: t('aiSummary') }, { value: 'tasks', label: t('aiTasks') }]} />
            <Button pill variant="primary" size="sm" disabled={busy} onClick={() => void analyse()} icon={busy ? <Spinner size={13} /> : <Sparkles size={13} />}>
              {busy ? t('aiWorking') : t('confirm')}
            </Button>
          </div>
          {error && <p className="text-[13px] text-qc-danger">{errorText(t, error)}</p>}
          {mode === 'summary' && summary && (
            <div className="space-y-3 text-[13px] leading-relaxed text-qc-text">
              <p className="whitespace-pre-wrap">{summary.summary}</p>
              {summary.decisions.length > 0 && (
                <div>
                  <p className="mb-1 text-[12px] font-semibold text-qc-muted">{t('decisions')}</p>
                  <ul className="list-disc space-y-0.5 ps-5">{summary.decisions.map((item) => <li key={item}>{item}</li>)}</ul>
                </div>
              )}
              {summary.openQuestions.length > 0 && (
                <div>
                  <p className="mb-1 text-[12px] font-semibold text-qc-muted">{t('openQuestions')}</p>
                  <ul className="list-disc space-y-0.5 ps-5">{summary.openQuestions.map((item) => <li key={item}>{item}</li>)}</ul>
                </div>
              )}
            </div>
          )}
          {mode === 'tasks' && suggestions && (
            <ul className="space-y-2">
              {suggestions.length === 0 && <p className="text-[13px] text-qc-muted">{t('noResults')}</p>}
              {suggestions.map((suggestion, index) => (
                <li key={index} className="rounded-lg border border-qc-line p-3">
                  <p className="text-[13px] font-semibold text-qc-text">{suggestion.title}</p>
                  {suggestion.details && <p className="mt-1 text-[12.5px] text-qc-muted">{suggestion.details}</p>}
                  <p className="mt-1 text-[12px] text-qc-faint">
                    {suggestion.assigneeId ? people[suggestion.assigneeId]?.name : ''}
                    {suggestion.dueDate ? ` · ${suggestion.dueDate}` : ''}
                  </p>
                  <Button pill
                    size="sm"
                    className="mt-2"
                    onClick={() =>
                      openDialog({
                        type: 'task',
                        conversationId: request.conversationId,
                        assigneeIds: suggestion.assigneeId ? [suggestion.assigneeId] : [],
                        prefill: { title: suggestion.title, details: suggestion.details, dueDate: suggestion.dueDate },
                      })
                    }
                  >
                    {t('createThis')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ── host ──────────────────────────────────────────────────────────── */

export function DialogHost({ request, onClose }: { request: DialogRequest | null; onClose: () => void }) {
  if (!request) return null;
  switch (request.type) {
    case 'newChat':
      return <NewChatDialog onClose={onClose} />;
    case 'newGroup':
      return <NewRoomDialog kind="group" onClose={onClose} />;
    case 'newChannel':
      return <NewRoomDialog kind="channel" onClose={onClose} />;
    case 'browseChannels':
      return <BrowseChannelsDialog onClose={onClose} />;
    case 'addMembers':
      return <AddMembersDialog conversationId={request.conversationId} onClose={onClose} />;
    case 'editRoom':
      return <EditRoomDialog conversationId={request.conversationId} onClose={onClose} />;
    case 'task':
      return <TaskDialog key={JSON.stringify(request.prefill ?? {})} request={request} onClose={onClose} />;
    case 'dispatch':
      return <DispatchDialog request={request} onClose={onClose} />;
    case 'forward':
      return <ForwardDialog request={request} onClose={onClose} />;
    case 'messageInfo':
      return <MessageInfoDialog request={request} onClose={onClose} />;
    case 'ai':
      return <AiDialog request={request} onClose={onClose} />;
    default:
      return null;
  }
}


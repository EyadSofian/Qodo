/**
 * One message in the stream.
 *
 * Others' messages sit on the reader's start side with the sender's avatar on
 * the first of a run; your own sit on the end side in a soft blue. Status
 * ticks, reactions, replies, files and task cards all live here so the list
 * itself only decides grouping and dividers.
 */

import { memo, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  CheckCheck,
  Clock3,
  Copy,
  CornerUpLeft,
  Download,
  FileText,
  Forward,
  Info,
  ListTodo,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  SmilePlus,
  Trash2,
  EyeOff,
  ExternalLink,
  CalendarDays,
} from 'lucide-react';
import { REACTIONS } from '@shared/chat/protocol';
import { fileUrl, ChatApiError, chatApi } from '../api';
import { dateOnly, fileSize, fullStamp, personName, timeOf } from '../format';
import { errorText } from '../i18n';
import {
  deleteMessage,
  discardFailed,
  markUnread,
  retrySend,
  setPinned,
  toggleReaction,
  useChat,
} from '../store';
import { useChatContext } from '../context';
import type { ChatFile, Conversation, MemberInfo, Message } from '../types';
import { MessageBody, usePlainPreview } from './MessageBody';
import { Avatar, Button, cx, IconButton, Menu, Modal, Pill, useConfirm, useToast } from './ui';

export type Receipt = 'pending' | 'failed' | 'sent' | 'delivered' | 'read';

export function receiptFor(message: Message, conversation: Conversation, members: MemberInfo[] | undefined, meId: string): Receipt {
  if (message.pending === 'failed') return 'failed';
  if (message.pending) return 'pending';
  if (!members) return 'sent';
  const others = members.filter((member) => member.userId !== meId);
  if (others.length === 0) return conversation.kind === 'direct' ? 'read' : 'sent';
  if (others.some((member) => member.lastReadSeq === null)) {
    // Somebody hides receipts; only "delivered" can still be said honestly.
    return others.every((member) => (member.lastDeliveredSeq ?? 0) >= message.seq) ? 'delivered' : 'sent';
  }
  if (others.every((member) => (member.lastReadSeq ?? 0) >= message.seq)) return 'read';
  if (others.every((member) => (member.lastDeliveredSeq ?? 0) >= message.seq)) return 'delivered';
  return 'sent';
}

function ReceiptIcon({ receipt }: { receipt: Receipt }) {
  const { t } = useChatContext();
  switch (receipt) {
    case 'pending':
      return <Clock3 size={13} className="text-qc-faint" aria-label={t('sending')} />;
    case 'failed':
      return <AlertCircle size={13} className="text-qc-danger" aria-label={t('failedToSend')} />;
    case 'read':
      return <CheckCheck size={14} className="text-qc-primary" aria-label={t('readBy')} />;
    case 'delivered':
      return <CheckCheck size={14} className="text-qc-faint" aria-label={t('deliveredTo')} />;
    default:
      return <Check size={14} className="text-qc-faint" aria-label={t('sending')} />;
  }
}

/* ── files ─────────────────────────────────────────────────────────── */

function FileList({ files, mine }: { files: ChatFile[]; mine: boolean }) {
  const { t } = useChatContext();
  const [preview, setPreview] = useState<ChatFile | null>(null);
  const images = files.filter((file) => ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.mime));
  const others = files.filter((file) => !images.includes(file));
  return (
    <div className="mt-1 space-y-1.5">
      {images.length > 0 && (
        <div className={cx('grid gap-1', images.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
          {images.map((file) => (
            <button
              key={file.id}
              type="button"
              onClick={() => setPreview(file)}
              className="block overflow-hidden rounded-md border border-qc-line bg-qc-sunken"
              aria-label={`${t('photo')}: ${file.name}`}
            >
              <img
                src={fileUrl(file.id)}
                alt={file.name}
                loading="lazy"
                className={cx('w-full object-cover', images.length === 1 ? 'max-h-72' : 'h-32')}
              />
            </button>
          ))}
        </div>
      )}
      {others.map((file) => (
        <a
          key={file.id}
          href={fileUrl(file.id, true)}
          download={file.name}
          className={cx(
            'flex items-center gap-2.5 rounded-md border px-2.5 py-2 transition-colors',
            mine ? 'border-qc-mine-line bg-qc-panel/60 hover:bg-qc-panel' : 'border-qc-line bg-qc-sunken hover:bg-qc-hover'
          )}
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded bg-qc-primary-soft text-qc-primary">
            <FileText size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12.5px] font-medium text-qc-text">{file.name}</span>
            <span className="block text-[11px] text-qc-faint" dir="ltr">
              {fileSize(file.size)}
            </span>
          </span>
          <Download size={15} className="shrink-0 text-qc-muted" />
        </a>
      ))}
      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title={preview?.name ?? ''} width={960}>
        {preview && (
          <div className="flex flex-col items-center gap-3 bg-qc-sunken p-3">
            <img src={fileUrl(preview.id)} alt={preview.name} className="max-h-[70dvh] max-w-full object-contain" />
            <a href={fileUrl(preview.id, true)} download={preview.name} className="text-[12.5px] font-medium text-qc-primary hover:underline">
              {t('download')}
            </a>
          </div>
        )}
      </Modal>
    </div>
  );
}

/* ── task card ─────────────────────────────────────────────────────── */

function TaskCard({ message }: { message: Message }) {
  const { t, lang, navigate } = useChatContext();
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  const toast = useToast();
  const task = message.task;
  const [busy, setBusy] = useState(false);
  if (!task) return null;
  const statusTone = task.status === 'done' ? 'ok' : task.status === 'cancelled' ? 'neutral' : 'primary';
  const label = task.statusLabel ? task.statusLabel[lang] : t(`status_${task.status}` as const);
  const canToggle = !task.externalId && (task.assigneeId === meId || task.createdBy === meId);
  const toggle = async () => {
    setBusy(true);
    try {
      await chatApi.patch(`/tasks/${task.id}`, { status: task.status === 'done' ? 'open' : 'done' });
    } catch (error) {
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1 w-[min(340px,100%)] overflow-hidden rounded-md border border-qc-line bg-qc-panel">
      <div className="flex items-start gap-2.5 border-b border-qc-line px-3 py-2.5">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded bg-qc-primary-soft text-qc-primary">
          <ListTodo size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold leading-snug text-qc-text">{task.title}</p>
          {task.details && <p className="mt-1 line-clamp-3 text-[12px] leading-relaxed text-qc-muted">{task.details}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
        <Pill tone={statusTone}>{label}</Pill>
        {task.priority !== 'normal' && (
          <Pill tone={task.priority === 'urgent' || task.priority === 'high' ? 'warn' : 'neutral'}>{t(`priority_${task.priority}` as const)}</Pill>
        )}
        {task.dueDate && (
          <Pill>
            <CalendarDays size={11} />
            {dateOnly(task.dueDate, lang)}
          </Pill>
        )}
        <span className="min-w-0 truncate text-[11.5px] text-qc-faint">
          {t('assignedTo', { name: personName(task.assigneeId, people, meId, t, assistantId) })}
          {task.externalRef ? ` · ${task.externalRef}` : ''}
        </span>
      </div>
      {(task.externalUrl || canToggle) && (
        <div className="flex gap-2 border-t border-qc-line bg-qc-sunken px-3 py-2">
          {task.externalUrl && (
            <Button size="sm" icon={<ExternalLink size={13} />} onClick={() => navigate(task.externalUrl!)}>
              {t('openTask')}
            </Button>
          )}
          {canToggle && (
            <Button size="sm" variant={task.status === 'done' ? 'secondary' : 'primary'} disabled={busy} onClick={toggle} icon={<Check size={13} />}>
              {task.status === 'done' ? t('reopen') : t('markDone')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/* ── assistant templates ───────────────────────────────────────────── */

function AssistantTemplate({ message }: { message: Message }) {
  const { t, openDialog } = useChatContext();
  const people = useChat((state) => state.people);
  const template = message.meta.template;
  if (template === 'proposal' && message.meta.proposal) {
    const proposal = message.meta.proposal;
    return (
      <div className="space-y-2">
        <p className="qc-body">{t('tpl_proposal')}</p>
        <div className="rounded-md border border-qc-line bg-qc-panel p-3 text-[12.5px]">
          <p className="font-semibold text-qc-text">{proposal.title || proposal.note}</p>
          <p className="mt-1 text-qc-muted">
            {proposal.assigneeIds.map((id) => people[id]?.name ?? id).join('، ')}
            {proposal.dueDate ? ` · ${proposal.dueDate}` : ''}
          </p>
          <div className="mt-2.5 flex gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                proposal.action === 'task'
                  ? openDialog({
                      type: 'task',
                      assigneeIds: proposal.assigneeIds,
                      prefill: {
                        title: proposal.title,
                        details: proposal.details,
                        dueDate: proposal.dueDate,
                        priority: proposal.priority,
                        note: proposal.note,
                        asAssistant: true,
                      },
                    })
                  : openDialog({ type: 'dispatch', prefill: { recipientIds: proposal.assigneeIds, body: proposal.note || proposal.details } })
              }
            >
              {t('proposalEdit')}
            </Button>
          </div>
        </div>
      </div>
    );
  }
  const known = { ai_off: 'tpl_ai_off', ai_off_admin: 'tpl_ai_off_admin', rate_limited: 'tpl_rate_limited', ai_error: 'tpl_ai_error' } as const;
  const key = known[template as keyof typeof known];
  return <p className="qc-body">{key ? t(key) : ''}</p>;
}

/* ── system line ───────────────────────────────────────────────────── */

export function SystemLine({ message }: { message: Message }) {
  const { t } = useChatContext();
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  const name = (id: string) => personName(id, people, meId, t, assistantId);
  const event = message.meta.event ?? 'created';
  // Arabic conjugates the verb for "you", so your own actions have their own sentences.
  const key = `sys_${event}${message.senderId === meId ? '_you' : ''}` as const;
  const targets = (message.meta.targetIds ?? []).map(name).join('، ');
  let text = t(key as 'sys_created', { actor: name(message.senderId), targets, title: message.meta.title ?? '' });
  if (message.meta.newOwnerId) text += ` ${t('sys_newOwner', { name: name(message.meta.newOwnerId) })}`;
  return (
    <div className="flex justify-center px-4 py-1.5" data-seq={message.seq}>
      <span className="max-w-[80%] rounded-full border border-qc-line bg-qc-panel px-3 py-1 text-center text-[11.5px] text-qc-muted">{text}</span>
    </div>
  );
}

/* ── the message ───────────────────────────────────────────────────── */

interface Props {
  message: Message;
  conversation: Conversation;
  members: MemberInfo[] | undefined;
  grouped: boolean;
  flash: boolean;
  onReply: (message: Message) => void;
  onEdit: (message: Message) => void;
  onJump: (seq: number, id: string) => void;
}

export const MessageItem = memo(function MessageItem({ message, conversation, members, grouped, flash, onReply, onEdit, onJump }: Props) {
  const { t, lang, openDialog } = useChatContext();
  const me = useChat((state) => state.me);
  const people = useChat((state) => state.people);
  const assistantId = useChat((state) => state.assistantId);
  const capabilities = useChat((state) => state.capabilities);
  const preview = usePlainPreview();
  const confirm = useConfirm();
  const toast = useToast();
  const [picker, setPicker] = useState(false);
  // Touch screens have no hover: a tap on the message shows its actions.
  const [toolsOpen, setToolsOpen] = useState(false);
  const meId = me?.id ?? '';
  const mine = message.senderId === meId;
  const fromAssistant = message.senderId === assistantId;
  const deleted = Boolean(message.deletedAt);
  const role = conversation.me?.role;
  const moderator = role === 'owner' || role === 'admin';
  const isRoom = conversation.kind === 'group' || conversation.kind === 'channel';
  const canPin = !deleted && !message.pending && (!isRoom || moderator);
  const canDelete = !deleted && !message.pending && (mine || (isRoom && moderator));
  const editable =
    mine && !deleted && !message.pending && message.kind === 'text' && Date.now() - new Date(message.createdAt).getTime() < (capabilities?.limits.editWindowMs ?? 86_400_000);
  const sender = fromAssistant ? null : people[message.senderId];
  const senderName = personName(message.senderId, people, meId, t, assistantId);
  const receipt = mine ? receiptFor(message, conversation, members, meId) : null;

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
    }
  };

  const menuItems = [
    { label: t('reply'), icon: <CornerUpLeft size={14} />, onSelect: () => onReply(message), disabled: deleted || Boolean(message.pending) },
    {
      label: t('copy'),
      icon: <Copy size={14} />,
      onSelect: () => {
        void navigator.clipboard?.writeText(preview(message.body)).then(() => toast({ title: t('copied'), tone: 'ok' }));
      },
      disabled: deleted || !message.body,
    },
    ...(editable ? [{ label: t('edit'), icon: <Pencil size={14} />, onSelect: () => onEdit(message) }] : []),
    ...(canPin
      ? [
          {
            label: message.pinned ? t('unpin') : t('pin'),
            icon: message.pinned ? <PinOff size={14} /> : <Pin size={14} />,
            onSelect: () => run(() => setPinned(conversation.id, message.id, !message.pinned)),
          },
        ]
      : []),
    ...(message.kind === 'text' && !deleted && !message.pending
      ? [{ label: t('forward'), icon: <Forward size={14} />, onSelect: () => openDialog({ type: 'forward', conversationId: conversation.id, message }) }]
      : []),
    ...(!deleted && !message.pending && message.kind === 'text' && capabilities?.canCreateTasks
      ? [
          {
            label: t('convertToTask'),
            icon: <ListTodo size={14} />,
            onSelect: () => openDialog({ type: 'task', conversationId: conversation.id, message }),
          },
        ]
      : []),
    ...(mine && !message.pending && conversation.kind !== 'assistant'
      ? [{ label: t('messageInfo'), icon: <Info size={14} />, onSelect: () => openDialog({ type: 'messageInfo', conversationId: conversation.id, message }) }]
      : []),
    ...(!mine && !message.pending
      ? [{ label: t('markUnread'), icon: <EyeOff size={14} />, onSelect: () => run(() => markUnread(conversation.id, message.seq)) }]
      : []),
    ...(canDelete
      ? [
          'divider' as const,
          {
            label: mine ? t('deleteForEveryone') : t('delete'),
            icon: <Trash2 size={14} />,
            danger: true,
            onSelect: async () => {
              if (await confirm(t('confirmDelete'), { danger: true, confirmLabel: t('delete') })) {
                await run(() => deleteMessage(conversation.id, message.id));
              }
            },
          },
        ]
      : []),
  ];

  const bubble = (
    <div
      className={cx(
        'relative max-w-full rounded-lg border px-3 py-2',
        mine ? 'border-qc-mine-line bg-qc-mine' : 'border-qc-line bg-qc-panel',
        message.pending === 'failed' && 'border-qc-danger/50'
      )}
    >
      {!mine && !grouped && isRoom && (
        <p className="mb-0.5 truncate text-[12px] font-semibold text-qc-primary">{senderName}</p>
      )}
      {fromAssistant && message.meta.onBehalfOf && (
        <p className="mb-1 flex items-center gap-1 text-[11.5px] font-medium text-qc-muted">
          <Bot size={12} />
          {t('viaAssistantFrom', { name: personName(message.meta.onBehalfOf, people, meId, t, assistantId) })}
        </p>
      )}
      {message.meta.forwarded && !deleted && (
        <p className="mb-1 flex items-center gap-1 text-[11.5px] italic text-qc-faint">
          <Forward size={12} />
          {t('forwarded')}
        </p>
      )}
      {message.replyTo && !deleted && (
        <button
          type="button"
          onClick={() => onJump(message.replyTo!.seq, message.replyTo!.id)}
          className="mb-1.5 block w-full rounded border-s-2 border-qc-primary bg-qc-sunken px-2 py-1 text-start"
        >
          <span className="block truncate text-[11.5px] font-semibold text-qc-primary">
            {personName(message.replyTo.senderId, people, meId, t, assistantId)}
          </span>
          <span className="line-clamp-2 text-[12px] text-qc-muted">
            {message.replyTo.deleted
              ? t('deletedMessage')
              : preview(message.replyTo.body) || (message.replyTo.hasFiles ? t('file') : '')}
          </span>
        </button>
      )}
      {deleted ? (
        <p className="flex items-center gap-1.5 text-[13px] italic text-qc-faint">
          <Trash2 size={13} />
          {t('deletedMessage')}
        </p>
      ) : (
        <>
          {message.meta.template ? (
            <AssistantTemplate message={message} />
          ) : (
            message.body && <MessageBody body={message.body} className="text-[13.5px] leading-relaxed text-qc-text" />
          )}
          {message.kind === 'task' && <TaskCard message={message} />}
          {message.files.length > 0 && <FileList files={message.files} mine={mine} />}
        </>
      )}
      <div className={cx('mt-0.5 flex items-center justify-end gap-1 text-[10.5px] text-qc-faint', 'select-none')}>
        {message.pinned && <Pin size={11} className="text-qc-muted" />}
        {message.editedAt && !deleted && <span>{t('edited')}</span>}
        <time dateTime={message.createdAt} title={fullStamp(message.createdAt, lang)} dir="ltr">
          {timeOf(message.createdAt, lang)}
        </time>
        {receipt && !deleted && <ReceiptIcon receipt={receipt} />}
      </div>
    </div>
  );

  return (
    <div
      className={cx('group relative flex gap-2 px-3 sm:px-5', grouped ? 'pt-0.5' : 'pt-2.5', mine ? 'flex-row-reverse' : 'flex-row', flash && 'qc-flash')}
      data-seq={message.seq}
      data-message-id={message.id}
      onClick={(event) => {
        if (!window.matchMedia?.('(hover: none)').matches) return;
        if ((event.target as HTMLElement).closest('a, button')) return;
        setToolsOpen((value) => !value);
      }}
      onMouseLeave={() => setToolsOpen(false)}
    >
      {!mine && (
        <div className="w-8 shrink-0">
          {!grouped &&
            (fromAssistant ? (
              <Avatar name="Qodo" color="#1E4B7A" size={32} icon={<Bot size={16} />} />
            ) : (
              <Avatar person={sender} name={senderName} size={32} />
            ))}
        </div>
      )}
      <div className={cx('flex min-w-0 max-w-[min(680px,82%)] flex-col', mine ? 'items-end' : 'items-start')}>
        {bubble}
        {message.reactions.length > 0 && (
          <div className={cx('mt-1 flex flex-wrap gap-1', mine ? 'justify-end' : 'justify-start')}>
            {message.reactions.map((reaction) => {
              const reacted = reaction.userIds.includes(meId);
              return (
                <button
                  key={reaction.emoji}
                  type="button"
                  onClick={() => run(() => toggleReaction(conversation.id, message.id, reaction.emoji))}
                  title={reaction.userIds.map((id) => personName(id, people, meId, t, assistantId)).join('، ')}
                  className={cx(
                    'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[12px] transition-colors',
                    reacted ? 'border-qc-primary/40 bg-qc-primary-soft text-qc-primary' : 'border-qc-line bg-qc-panel text-qc-muted hover:bg-qc-hover'
                  )}
                >
                  <span>{reaction.emoji}</span>
                  <span className="tabular-nums">{reaction.userIds.length}</span>
                </button>
              );
            })}
          </div>
        )}
        {message.pending === 'failed' && (
          <div className="mt-1 flex items-center gap-2 text-[11.5px]">
            <span className="text-qc-danger">{t('failedToSend')}</span>
            <button type="button" className="font-semibold text-qc-primary hover:underline" onClick={() => run(() => retrySend(conversation.id, message))}>
              {t('retry')}
            </button>
            <button type="button" className="text-qc-muted hover:underline" onClick={() => discardFailed(conversation.id, message.clientId!)}>
              {t('delete')}
            </button>
          </div>
        )}
      </div>

      {!deleted && !message.pending && message.kind !== 'system' && (
        <div
          className={cx(
            'absolute -top-3 z-10 flex items-center gap-0.5 rounded-md border border-qc-line bg-qc-panel p-0.5 opacity-0 shadow-sm transition-opacity',
            '[@media(hover:hover)]:group-hover:opacity-100 group-focus-within:opacity-100',
            toolsOpen ? 'opacity-100' : 'pointer-events-none [@media(hover:hover)]:group-hover:pointer-events-auto group-focus-within:pointer-events-auto',
            mine ? 'start-3 sm:start-5' : 'end-3 sm:end-5'
          )}
        >
          <div className="relative">
            <IconButton size="sm" label={t('react')} onClick={() => setPicker((value) => !value)} active={picker}>
              <SmilePlus size={15} />
            </IconButton>
            {picker && (
              <div className="absolute bottom-full z-20 mb-1 flex gap-0.5 rounded-md border border-qc-line bg-qc-panel p-1 shadow-lg ltr:right-0 rtl:left-0" onMouseLeave={() => setPicker(false)}>
                {REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    className="grid h-8 w-8 place-items-center rounded text-[17px] hover:bg-qc-hover"
                    onClick={() => {
                      setPicker(false);
                      void run(() => toggleReaction(conversation.id, message.id, emoji));
                    }}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>
          <IconButton size="sm" label={t('reply')} onClick={() => onReply(message)}>
            <CornerUpLeft size={15} />
          </IconButton>
          <Menu
            trigger={({ ref, ...props }) => (
              <IconButton size="sm" label={t('more')} ref={ref as (node: HTMLButtonElement | null) => void} {...props}>
                <MoreHorizontal size={15} />
              </IconButton>
            )}
            items={menuItems}
          />
        </div>
      )}
    </div>
  );
});

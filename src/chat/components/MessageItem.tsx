/**
 * One message in the stream.
 *
 * Others' messages sit on the reader's start side with the sender's avatar on
 * the first of a run; your own sit on the end side in a soft blue. Status
 * ticks, reactions, replies, files and task cards all live here so the list
 * itself only decides grouping and dividers.
 */

import { memo, useState, type ReactNode } from 'react';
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
  Mic,
  ThumbsUp,
  X as XIcon,
} from 'lucide-react';
import { blocksAsText } from '@shared/chat/blocks';
import { AssistantBlocks, splitAnswer } from './AssistantBlocks';
import { REACTIONS } from '@shared/chat/protocol';
import { fileUrl, ChatApiError, chatApi } from '../api';
import { dateOnly, fileSize, fullStamp, personName, timeOf } from '../format';
import { errorText } from '../i18n';
import {
  deleteMessage,
  discardFailed,
  markUnread,
  retrySend,
  sendMessage,
  setPinned,
  toggleReaction,
  useChat,
} from '../store';
import { useChatContext } from '../context';
import type { ChatFile, Conversation, MemberInfo, Message } from '../types';
import { MessageBody, usePlainPreview } from './MessageBody';
import { Avatar, Button, cx, IconButton, Menu, Modal, useConfirm, useToast } from './ui';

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
              className="block overflow-hidden rounded-xl bg-qc-sunken"
              aria-label={`${t('photo')}: ${file.name}`}
            >
              <img
                src={fileUrl(file.id)}
                alt={file.name}
                loading="lazy"
                className={cx('w-full object-cover transition-transform hover:scale-[1.02]', images.length === 1 ? 'max-h-72' : 'h-32')}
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
            'flex min-w-[220px] items-center gap-3 rounded-xl px-2.5 py-2 transition-colors',
            mine ? 'bg-qc-panel/70 hover:bg-qc-panel' : 'bg-qc-sunken hover:bg-qc-hover'
          )}
        >
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-qc-primary-soft text-qc-primary">
            <FileText size={17} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-qc-text">{file.name}</span>
            <span className="block text-[11px] text-qc-faint" dir="ltr">
              {fileSize(file.size)}
            </span>
          </span>
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-qc-muted">
            <Download size={15} />
          </span>
        </a>
      ))}
      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title={preview?.name ?? ''} width={960}>
        {preview && (
          <div className="flex flex-col items-center gap-3 bg-qc-sunken p-3">
            <img src={fileUrl(preview.id)} alt={preview.name} className="max-h-[70dvh] max-w-full rounded-lg object-contain" />
            <Button pill size="sm" icon={<Download size={14} />} onClick={() => window.open(fileUrl(preview.id, true), '_self')}>
              {t('download')}
            </Button>
          </div>
        )}
      </Modal>
    </div>
  );
}

/* ── structured cards (tasks, proposals) ───────────────────────────── */

/** A label/value list on a sunken plate — the shape of every "please check this" card. */
function Facts({ rows, mine }: { rows: { label: string; value: ReactNode }[]; mine: boolean }) {
  return (
    <dl className={cx('mt-2.5 space-y-1.5 rounded-xl px-3 py-2.5 text-[12.5px]', mine ? 'bg-qc-panel/70' : 'bg-qc-sunken')}>
      {rows.map((row) => (
        <div key={row.label} className="flex items-center justify-between gap-4">
          <dt className="shrink-0 text-qc-muted">{row.label}</dt>
          <dd className="min-w-0 truncate text-end font-medium text-qc-text">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TaskCard({ message, mine }: { message: Message; mine: boolean }) {
  const { t, lang, navigate } = useChatContext();
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  const toast = useToast();
  const task = message.task;
  const [busy, setBusy] = useState(false);
  if (!task) return null;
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
  const dot = task.status === 'done' ? 'bg-qc-ok' : task.status === 'cancelled' ? 'bg-qc-strong' : 'bg-qc-primary';
  const rows = [
    {
      label: t('status'),
      value: (
        <span className="inline-flex items-center gap-1.5">
          <span className={cx('h-1.5 w-1.5 rounded-full', dot)} />
          {label}
        </span>
      ),
    },
    {
      label: t('priority'),
      value: (
        <span className={cx(task.priority === 'urgent' || task.priority === 'high' ? 'text-qc-warn' : undefined)}>{t(`priority_${task.priority}` as const)}</span>
      ),
    },
    ...(task.dueDate ? [{ label: t('dueDate'), value: dateOnly(task.dueDate, lang) }] : []),
    { label: t('taskAssignee'), value: personName(task.assigneeId, people, meId, t, assistantId) },
  ];
  return (
    <div className="mt-0.5 w-[min(340px,68vw)]">
      <div className="flex items-center gap-2 text-[11.5px] font-medium text-qc-muted">
        <span className="grid h-6 w-6 place-items-center rounded-full bg-qc-primary-soft text-qc-primary">
          <ListTodo size={13} />
        </span>
        {t('task')}
        {task.externalRef && (
          <span className="truncate text-qc-faint" dir="ltr">
            {task.externalRef}
          </span>
        )}
      </div>
      <p className={cx('mt-2 text-[14.5px] font-semibold leading-snug text-qc-text', task.status === 'done' && 'text-qc-muted line-through decoration-qc-faint')}>{task.title}</p>
      {task.details && <p className="mt-1 line-clamp-3 text-[12.5px] leading-relaxed text-qc-muted">{task.details}</p>}
      <Facts rows={rows} mine={mine} />
      {(task.externalUrl || canToggle) && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {task.externalUrl && (
            <Button pill size="sm" icon={<ExternalLink size={13} />} onClick={() => navigate(task.externalUrl!)}>
              {t('openTask')}
            </Button>
          )}
          {canToggle && (
            <Button pill size="sm" variant={task.status === 'done' ? 'secondary' : 'primary'} disabled={busy} onClick={toggle} icon={<Check size={13} />}>
              {task.status === 'done' ? t('reopen') : t('markDone')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/* ── assistant templates ───────────────────────────────────────────── */

function AssistantTemplate({ message, mine }: { message: Message; mine: boolean }) {
  const { t, lang, openDialog } = useChatContext();
  const people = useChat((state) => state.people);
  const template = message.meta.template;
  if (template === 'proposal' && message.meta.proposal) {
    const proposal = message.meta.proposal;
    const open = () =>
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
        : openDialog({ type: 'dispatch', prefill: { recipientIds: proposal.assigneeIds, body: proposal.note || proposal.details } });
    const rows = [
      { label: proposal.action === 'task' ? t('assignees') : t('recipients'), value: proposal.assigneeIds.map((id) => people[id]?.name ?? id).join('، ') || '—' },
      ...(proposal.dueDate ? [{ label: t('dueDate'), value: dateOnly(proposal.dueDate, lang) }] : []),
      ...(proposal.action === 'task' && proposal.priority ? [{ label: t('priority'), value: t(`priority_${proposal.priority}` as const) }] : []),
    ];
    return (
      <div className="w-[min(340px,68vw)]">
        <p className="qc-body text-[14px] leading-relaxed">{t('tpl_proposal')}</p>
        <p className="mt-2.5 text-[14.5px] font-semibold leading-snug text-qc-text">{proposal.title || proposal.note}</p>
        <Facts rows={rows} mine={mine} />
        <div className="mt-2.5 flex gap-1.5">
          <Button pill size="sm" variant="primary" icon={<Check size={13} />} onClick={open}>
            {t('proposalEdit')}
          </Button>
        </div>
      </div>
    );
  }
  const known = { ai_off: 'tpl_ai_off', ai_off_admin: 'tpl_ai_off_admin', rate_limited: 'tpl_rate_limited', ai_error: 'tpl_ai_error' } as const;
  const key = known[template as keyof typeof known];
  return <p className="qc-body text-[14px] leading-relaxed">{key ? t(key) : ''}</p>;
}

/* ── system line ───────────────────────────────────────────────────── */

export function SystemLine({ message }: { message: Message }) {
  const { t } = useChatContext();
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  const name = (id: string) => personName(id, people, meId, t, assistantId);
  if (message.meta.template === 'new_conversation') {
    return (
      <div className="flex items-center gap-3 px-6 py-3" data-seq={message.seq}>
        <span className="h-px flex-1 bg-qc-line" />
        <span className="text-[11.5px] font-medium text-qc-muted">{t('newConversationDivider')}</span>
        <span className="h-px flex-1 bg-qc-line" />
      </div>
    );
  }
  const event = message.meta.event ?? 'created';
  // Arabic conjugates the verb for "you", so your own actions have their own sentences.
  const key = `sys_${event}${message.senderId === meId ? '_you' : ''}` as const;
  const targets = (message.meta.targetIds ?? []).map(name).join('، ');
  let text = t(key as 'sys_created', { actor: name(message.senderId), targets, title: message.meta.title ?? '' });
  if (message.meta.newOwnerId) text += ` ${t('sys_newOwner', { name: name(message.meta.newOwnerId) })}`;
  return (
    <div className="flex justify-center px-6 py-1.5" data-seq={message.seq}>
      <span className="max-w-[85%] rounded-full bg-qc-panel/70 px-3 py-1 text-center text-[11.5px] leading-relaxed text-qc-muted backdrop-blur-sm">{text}</span>
    </div>
  );
}

/* ── the message ───────────────────────────────────────────────────── */

interface Props {
  message: Message;
  conversation: Conversation;
  members: MemberInfo[] | undefined;
  /** Continues a run from the same sender (no name, tighter gap). */
  grouped: boolean;
  /** Last of its run: carries the avatar. */
  tail: boolean;
  flash: boolean;
  onReply: (message: Message) => void;
  onEdit: (message: Message) => void;
  onJump: (seq: number, id: string) => void;
  /** The assistant's latest message is waiting for «موافق»: show the buttons. */
  actionable?: boolean;
}

export const MessageItem = memo(function MessageItem({ message, conversation, members, grouped, tail, flash, onReply, onEdit, onJump, actionable }: Props) {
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

  // A reply with cards copies as its words plus the cards' figures as lines.
  const copyText = () => [preview(message.body), Array.isArray(message.meta.blocks) ? blocksAsText(message.meta.blocks) : ''].filter(Boolean).join('\n\n');
  const [answering, setAnswering] = useState(false);
  const answer = async (body: string) => {
    setAnswering(true);
    try {
      await sendMessage(conversation.id, { body });
    } finally {
      setAnswering(false);
    }
  };

  const menuItems = [
    { label: t('reply'), icon: <CornerUpLeft size={14} />, onSelect: () => onReply(message), disabled: deleted || Boolean(message.pending) },
    {
      label: t('copy'),
      icon: <Copy size={14} />,
      onSelect: () => {
        void navigator.clipboard?.writeText(copyText()).then(() => toast({ title: t('copied'), tone: 'ok' }));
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

  const wide = message.kind === 'task' || message.meta.template === 'proposal';
  const bubble = (
    <div
      className={cx(
        'relative max-w-full rounded-[18px] px-3.5 pb-1.5 pt-2',
        mine ? 'bg-qc-mine' : 'qc-float bg-qc-panel',
        // Runs stack: the corners facing the sender's side tighten.
        mine ? cx('rounded-ee-md', grouped && 'rounded-se-md') : cx('rounded-es-md', grouped && 'rounded-ss-md'),
        wide && 'pt-3',
        message.pending === 'failed' && 'ring-1 ring-qc-danger/50'
      )}
    >
      {fromAssistant && message.meta.onBehalfOf && (
        <p className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-qc-muted">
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
          className={cx(
            'mb-1.5 block w-full rounded-xl border-s-[3px] border-qc-primary/70 px-2.5 py-1.5 text-start transition-colors',
            mine ? 'bg-qc-panel/60 hover:bg-qc-panel/90' : 'bg-qc-sunken hover:bg-qc-hover'
          )}
        >
          <span className="block truncate text-[11.5px] font-semibold text-qc-primary">
            {personName(message.replyTo.senderId, people, meId, t, assistantId)}
          </span>
          <span className="line-clamp-2 text-[12.5px] text-qc-muted">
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
            <AssistantTemplate message={message} mine={mine} />
          ) : (
            <>
              {message.meta.voice ? (
                <p className="mb-0.5 flex items-center gap-1 text-[11px] font-medium text-qc-muted">
                  <Mic size={11} />
                  {t('voiceMessage')}
                  {typeof (message.meta.voice as { seconds?: number }).seconds === 'number' && (message.meta.voice as { seconds: number }).seconds > 0 && (
                    <span dir="ltr" className="tabular-nums">· {Math.floor((message.meta.voice as { seconds: number }).seconds / 60)}:{String((message.meta.voice as { seconds: number }).seconds % 60).padStart(2, '0')}</span>
                  )}
                </p>
              ) : null}
              {fromAssistant && Array.isArray(message.meta.blocks) && message.meta.blocks.length > 0 ? (
                // The cards and charts sit right after the answer's first line.
                (() => {
                  const [first, rest] = splitAnswer(message.body);
                  return (
                    <>
                      {first && <MessageBody body={first} rich className="text-[14px] leading-relaxed text-qc-text" />}
                      <AssistantBlocks blocks={message.meta.blocks} />
                      {rest && <MessageBody body={rest} rich className="text-[14px] leading-relaxed text-qc-text" />}
                    </>
                  );
                })()
              ) : (
                message.body && <MessageBody body={message.body} rich={fromAssistant} className="text-[14px] leading-relaxed text-qc-text" />
              )}
            </>
          )}
          {message.kind === 'task' && (
            <div className={cx(message.body && 'mt-2.5 border-t border-qc-line/70 pt-2.5')}>
              <TaskCard message={message} mine={mine} />
            </div>
          )}
          {message.files.length > 0 && <FileList files={message.files} mine={mine} />}
        </>
      )}
      <div className="mt-1 flex select-none items-center justify-end gap-1 text-[10.5px] leading-none text-qc-faint">
        {message.pinned && <Pin size={11} className="text-qc-muted" />}
        {message.editedAt && !deleted && <span>{t('edited')}</span>}
        <time dateTime={message.createdAt} title={fullStamp(message.createdAt, lang)} dir="ltr">
          {timeOf(message.createdAt, lang)}
        </time>
        {receipt && !deleted && <ReceiptIcon receipt={receipt} />}
      </div>
    </div>
  );

  const showName = !mine && !grouped && (isRoom || fromAssistant);

  return (
    <div
      className={cx(
        'group relative flex items-end gap-2 px-3 sm:px-6',
        grouped ? 'pt-0.5' : 'pt-3',
        mine ? 'flex-row-reverse' : 'flex-row',
        flash && 'qc-flash',
        message.pending && 'qc-rise'
      )}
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
        <div className={cx('w-8 shrink-0', message.reactions.length > 0 && 'mb-[22px]')}>
          {tail &&
            (fromAssistant ? (
              <Avatar name="Qodo" color="#00168F" size={32} icon={<Bot size={16} />} />
            ) : (
              <Avatar person={sender} name={senderName} size={32} />
            ))}
        </div>
      )}
      <div className={cx('relative flex min-w-0 flex-col', wide ? 'max-w-[min(420px,88%)]' : 'max-w-[min(620px,78%)]', mine ? 'items-end' : 'items-start')}>
        {showName && <p className="mb-1 max-w-full truncate px-1 text-[11.5px] font-medium text-qc-muted">{senderName}</p>}
        {bubble}
        {fromAssistant && !deleted && !message.pending && message.kind === 'text' && !message.meta.template && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5 px-1">
            {actionable && (
              <>
                <button
                  type="button"
                  disabled={answering}
                  onClick={() => void answer('موافق')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-qc-primary px-3.5 text-[13px] font-semibold text-qc-on-primary transition-colors hover:bg-qc-primary-strong disabled:opacity-60"
                >
                  <ThumbsUp size={14} />
                  {t('approve')}
                </button>
                <button
                  type="button"
                  disabled={answering}
                  onClick={() => void answer('لا')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-qc-line bg-qc-panel px-3.5 text-[13px] font-semibold text-qc-text transition-colors hover:bg-qc-hover disabled:opacity-60"
                >
                  <XIcon size={14} />
                  {t('decline')}
                </button>
              </>
            )}
            {message.body && (
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(copyText()).then(() => toast({ title: t('copied'), tone: 'ok' }))}
                className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium text-qc-muted transition-colors hover:bg-qc-hover hover:text-qc-text"
                aria-label={t('copyReply')}
              >
                <Copy size={12} />
                {t('copyReply')}
              </button>
            )}
          </div>
        )}
        {message.reactions.length > 0 && (
          <div className={cx('relative z-[1] -mt-1.5 flex flex-wrap gap-1 px-2', mine ? 'justify-end' : 'justify-start')}>
            {message.reactions.map((reaction) => {
              const reacted = reaction.userIds.includes(meId);
              return (
                <button
                  key={reaction.emoji}
                  type="button"
                  onClick={() => run(() => toggleReaction(conversation.id, message.id, reaction.emoji))}
                  title={reaction.userIds.map((id) => personName(id, people, meId, t, assistantId)).join('، ')}
                  className={cx(
                    'qc-float inline-flex h-[22px] items-center gap-1 rounded-full px-1.5 text-[11.5px] transition-colors',
                    reacted ? 'bg-qc-primary-soft text-qc-primary' : 'bg-qc-panel text-qc-muted hover:bg-qc-hover'
                  )}
                >
                  <span className="text-[12.5px] leading-none">{reaction.emoji}</span>
                  {reaction.userIds.length > 1 && <span className="tabular-nums">{reaction.userIds.length}</span>}
                </button>
              );
            })}
          </div>
        )}
        {message.pending === 'failed' && (
          <div className="mt-1 flex items-center gap-2 px-1 text-[11.5px]">
            <span className="text-qc-danger">{t('failedToSend')}</span>
            <button type="button" className="font-semibold text-qc-primary hover:underline" onClick={() => run(() => retrySend(conversation.id, message))}>
              {t('retry')}
            </button>
            <button type="button" className="text-qc-muted hover:underline" onClick={() => discardFailed(conversation.id, message.clientId!)}>
              {t('delete')}
            </button>
          </div>
        )}
        {!deleted && !message.pending && message.kind !== 'system' && (
          <div
            className={cx(
              'qc-float-lg absolute z-10 flex items-center gap-0.5 rounded-full bg-qc-panel p-0.5 opacity-0 transition-opacity',
              // Beside the bubble where there is room; over its top corner on phones.
              showName ? 'sm:top-6' : 'sm:top-0.5',
              '[@media(hover:hover)]:group-hover:opacity-100 group-focus-within:opacity-100',
              toolsOpen ? 'opacity-100' : 'pointer-events-none [@media(hover:hover)]:group-hover:pointer-events-auto group-focus-within:pointer-events-auto',
              mine ? 'max-sm:-top-4 max-sm:start-1 sm:end-full sm:me-2' : 'max-sm:-top-4 max-sm:end-1 sm:start-full sm:ms-2'
            )}
          >
            <div className="relative">
              <IconButton size="sm" label={t('react')} onClick={() => setPicker((value) => !value)} active={picker}>
                <SmilePlus size={15} />
              </IconButton>
              {picker && (
                <div className="qc-float-lg absolute bottom-full z-20 mb-1.5 flex gap-0.5 rounded-full bg-qc-panel p-1 ltr:right-0 rtl:left-0" onMouseLeave={() => setPicker(false)}>
                  {REACTIONS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="grid h-8 w-8 place-items-center rounded-full text-[17px] transition-transform hover:scale-110 hover:bg-qc-hover"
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
    </div>
  );
});

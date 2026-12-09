/**
 * The composer.
 *
 * Mentions: typing `@` opens a picker of the room's members; choosing one
 * writes `@Name` into the text and remembers which account that name meant.
 * On send each remembered `@Name` becomes a `<@id>` token, so the message
 * points at exactly that person even if two colleagues share a name.
 *
 * Files upload as soon as they are picked, dropped or pasted, with progress;
 * Send waits for them. Enter sends and Shift+Enter breaks the line (or the
 * other way round, per the person's setting).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { AtSign, Check, Paperclip, Pencil, SendHorizontal, Smile, Sparkles, X, CornerUpLeft, FileText, Lock } from 'lucide-react';
import { tokenize, MENTION_ALL } from '@shared/chat/protocol';
import { ChatApiError, chatApi, uploadFile } from '../api';
import { fileSize, personName } from '../format';
import { errorText } from '../i18n';
import { editMessage, getChatState, sendMessage, setDraft, useChat } from '../store';
import { useChatContext } from '../context';
import type { ChatFile, Conversation, Message, Person } from '../types';
import { MicButton, RecordingBar, useVoiceRecorder, voiceSupported } from './VoiceRecorder';
import { usePlainPreview } from './MessageBody';
import { Avatar, cx, IconButton, useToast } from './ui';

const EMOJI = ['😀', '😂', '😊', '😍', '🤝', '👍', '👏', '🙏', '💪', '🎉', '✅', '❌', '⚠️', '🔥', '💡', '📌', '📎', '📅', '⏰', '🚀', '👀', '🤔', '😅', '😢', '❤️', '💯', '☕', '📞', '📝', '📊'];

interface Attachment {
  localId: string;
  file: File;
  progress: number;
  uploaded: ChatFile | null;
  error: string | null;
  abort: () => void;
}

interface Props {
  conversation: Conversation;
  memberIds: string[] | null;
  replyTo: Message | null;
  editing: Message | null;
  onCancelReply: () => void;
  onCancelEdit: () => void;
  onSent: () => void;
  disabledReason: string | null;
}

/** `<@id>` tokens back into `@Name` for editing, with the name→id map that undoes it. */
function untokenize(body: string, nameOf: (id: string) => string) {
  const map = new Map<string, string>();
  const text = tokenize(body)
    .map((part) => {
      if (part.type === 'text') return part.value;
      if (part.id === MENTION_ALL) return '@all';
      const name = nameOf(part.id);
      map.set(name, part.id);
      return `@${name}`;
    })
    .join('');
  return { text, map };
}

function tokenizeOutgoing(text: string, map: Map<string, string>, allowAll: boolean) {
  let body = text;
  // Longest names first so "Ahmed Ali" is not eaten by "Ahmed".
  for (const [name, id] of [...map].sort((a, b) => b[0].length - a[0].length)) {
    body = body.split(`@${name}`).join(`<@${id}>`);
  }
  if (allowAll) body = body.replace(/(^|[\s(])@all\b/g, '$1<@all>');
  return body;
}

export function Composer({ conversation, memberIds, replyTo, editing, onCancelReply, onCancelEdit, onSent, disabledReason }: Props) {
  const { t } = useChatContext();
  const toast = useToast();
  const preview = usePlainPreview();
  const me = useChat((state) => state.me);
  const people = useChat((state) => state.people);
  const peopleList = useChat((state) => state.peopleList);
  const settings = useChat((state) => state.settings);
  const capabilities = useChat((state) => state.capabilities);
  const assistantId = useChat((state) => state.assistantId);
  const savedDraft = useChat((state) => state.drafts[conversation.id] ?? '');
  const [text, setText] = useState(savedDraft);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mentionMap = useRef(new Map<string, string>());
  const lastTyping = useRef(0);
  const meId = me?.id ?? '';
  const limits = capabilities?.limits;
  const isRoom = conversation.kind === 'group' || conversation.kind === 'channel';
  const moderator = conversation.me?.role === 'owner' || conversation.me?.role === 'admin';
  const allowAll = conversation.kind === 'group' || (conversation.kind === 'channel' && moderator);

  // Switching conversation: save this draft, load that one.
  const currentId = useRef(conversation.id);
  useEffect(() => {
    if (currentId.current !== conversation.id) {
      currentId.current = conversation.id;
      setText(readDraft(conversation.id));
      setAttachments([]);
      mentionMap.current = new Map();
    }
  }, [conversation.id]);

  useEffect(() => {
    if (editing) return;
    const timer = setTimeout(() => setDraft(conversation.id, text), 300);
    return () => clearTimeout(timer);
  }, [text, conversation.id, editing]);

  // Editing loads the message into the box; leaving edit restores the draft.
  useEffect(() => {
    if (editing) {
      const { text: editable, map } = untokenize(editing.body, (id) => personName(id, people, '', t, assistantId));
      mentionMap.current = map;
      setText(editable);
      requestAnimationFrame(() => area.current?.focus());
    } else {
      setText(readDraft(conversation.id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id]);

  useEffect(() => {
    if (replyTo) area.current?.focus();
  }, [replyTo]);

  // Grow with the text up to a limit, then scroll.
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [text]);

  const candidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const pool: Person[] = (memberIds ? memberIds.map((id) => people[id]).filter(Boolean) : peopleList).filter((person) => person.id !== meId);
    const query = mentionQuery.toLowerCase();
    const matches = pool.filter((person) => person.name.toLowerCase().includes(query)).slice(0, 8);
    const all = allowAll && 'all'.startsWith(query) ? [{ id: MENTION_ALL, name: 'all' } as Person] : [];
    // @مساعد anywhere but its own chat: it reads the message and answers privately (server/chat/watcher.js).
    const mosaed = t('assistantMention');
    const assistant =
      capabilities?.watch && conversation.kind !== 'assistant' && assistantId && [mosaed, 'mosaed', 'مساعد', 'assistant'].some((name) => name.toLowerCase().startsWith(query))
        ? [{ id: assistantId, name: mosaed, title: t('assistantMentionHint') } as Person]
        : [];
    return [...assistant, ...all, ...matches];
  }, [mentionQuery, memberIds, people, peopleList, meId, allowAll, capabilities?.watch, conversation.kind, assistantId, t]);

  const detectMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = /(?:^|[\s(])@([^\s@]{0,30})$/.exec(before);
    setMentionQuery(match ? match[1] : null);
    setMentionIndex(0);
  };

  const insertMention = (person: Person) => {
    const element = area.current;
    if (!element) return;
    const caret = element.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([^\s@]{0,30})$/, '');
    const after = text.slice(caret);
    const label = person.id === MENTION_ALL ? 'all' : person.name;
    if (person.id !== MENTION_ALL) mentionMap.current.set(person.name, person.id);
    const next = `${before}@${label} ${after}`;
    setText(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      const position = before.length + label.length + 2;
      element.focus();
      element.setSelectionRange(position, position);
    });
  };

  const insertText = (value: string) => {
    const element = area.current;
    const caret = element?.selectionStart ?? text.length;
    const next = text.slice(0, caret) + value + text.slice(caret);
    setText(next);
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(caret + value.length, caret + value.length);
    });
  };

  const sendTyping = () => {
    if (Date.now() - lastTyping.current < 3000) return;
    lastTyping.current = Date.now();
    chatApi.post(`/conversations/${conversation.id}/typing`).catch(() => {});
  };

  /* ── files ─────────────────────────────────────────────────────── */

  const addFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const max = limits?.filesPerMessage ?? 10;
      const room = max - attachments.length;
      if (files.length > room) toast({ title: t('tooManyFiles', { count: max }), tone: 'error' });
      for (const file of files.slice(0, Math.max(0, room))) {
        if (file.size > (limits?.fileBytes ?? 25 * 1024 * 1024)) {
          toast({ title: t('fileTooLarge', { name: file.name, size: fileSize(limits?.fileBytes ?? 0) }), tone: 'error' });
          continue;
        }
        const localId = `${Date.now()}-${Math.random()}`;
        const upload = uploadFile(conversation.id, file, (progress) =>
          setAttachments((current) => current.map((entry) => (entry.localId === localId ? { ...entry, progress } : entry)))
        );
        setAttachments((current) => [...current, { localId, file, progress: 0, uploaded: null, error: null, abort: upload.abort }]);
        upload.promise
          .then((uploaded) =>
            setAttachments((current) => current.map((entry) => (entry.localId === localId ? { ...entry, uploaded, progress: 1 } : entry)))
          )
          .catch((error: ChatApiError) => {
            if (error.code === 'aborted') return;
            setAttachments((current) => current.map((entry) => (entry.localId === localId ? { ...entry, error: error.code } : entry)));
            toast({ title: t('uploadFailed', { name: file.name }), body: errorText(t, error.code), tone: 'error' });
          });
      }
    },
    [attachments.length, conversation.id, limits, t, toast]
  );

  const removeAttachment = (attachment: Attachment) => {
    if (!attachment.uploaded && !attachment.error) attachment.abort();
    if (attachment.uploaded) chatApi.del(`/files/${attachment.uploaded.id}`).catch(() => {});
    setAttachments((current) => current.filter((entry) => entry.localId !== attachment.localId));
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (files.length) {
      event.preventDefault();
      addFiles(files);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (disabledReason) return;
    addFiles([...event.dataTransfer.files]);
  };

  /* ── send ──────────────────────────────────────────────────────── */

  const uploading = attachments.some((entry) => !entry.uploaded && !entry.error);
  const ready = attachments.filter((entry) => entry.uploaded).map((entry) => entry.uploaded!) as ChatFile[];
  const canSend = !disabledReason && !sending && !uploading && (text.trim().length > 0 || ready.length > 0);
  // Voice everywhere: the mic stands in for «send» while the box is empty. To
  // Qodo Assistant it is transcribed; in a chat it is sent as a voice note.
  const voice = useVoiceRecorder(() => {
    if (conversation.kind === 'assistant') return { kind: 'assistant' };
    const reply = replyTo;
    if (reply) onCancelReply();
    return { kind: 'room', conversationId: conversation.id, replyToId: reply?.id ?? null };
  });
  const voiceOn = (conversation.kind !== 'assistant' || Boolean(capabilities?.voice)) && voiceSupported() && !editing && !disabledReason;
  const showMic = voiceOn && (voice.state !== 'idle' || (!text.trim() && attachments.length === 0));

  const submit = async () => {
    if (!canSend) return;
    const body = tokenizeOutgoing(text, mentionMap.current, allowAll);
    if (body.length > (limits?.messageLength ?? 8000)) {
      toast({ title: errorText(t, 'message_too_long'), tone: 'error' });
      return;
    }
    if (editing) {
      setSending(true);
      try {
        await editMessage(conversation.id, editing.id, body);
        onCancelEdit();
      } catch (error) {
        toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
      } finally {
        setSending(false);
      }
      return;
    }
    const files = ready;
    const reply = replyTo;
    setText('');
    setDraft(conversation.id, '');
    setAttachments([]);
    mentionMap.current = new Map();
    onCancelReply();
    onSent();
    try {
      await sendMessage(conversation.id, { body, files, replyTo: reply });
    } catch (error) {
      const code = (error as ChatApiError).code;
      if (code !== 'network_error') toast({ title: errorText(t, code), tone: 'error' });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (candidates.length > 0 && mentionQuery !== null) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIndex((index) => (index + (event.key === 'ArrowDown' ? 1 : -1) + candidates.length) % candidates.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        insertMention(candidates[mentionIndex]);
        return;
      }
      if (event.key === 'Escape') {
        setMentionQuery(null);
        return;
      }
    }
    if (event.key === 'Escape') {
      if (editing) onCancelEdit();
      else if (replyTo) onCancelReply();
      return;
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      const enterSends = settings?.enterToSend !== false;
      const wantsSend = enterSends ? !event.shiftKey : event.metaKey || event.ctrlKey;
      if (wantsSend) {
        event.preventDefault();
        void submit();
      }
    }
  };

  if (disabledReason) {
    return (
      <div className="px-3 pb-3 pt-1 sm:px-6 sm:pb-4">
        <div className="qc-float flex items-center justify-center gap-2 rounded-full bg-qc-panel/80 px-4 py-3 text-[12.5px] text-qc-muted">
          <Lock size={14} />
          {disabledReason}
        </div>
      </div>
    );
  }

  const placeholderName = conversation.kind === 'direct' && conversation.peerId ? people[conversation.peerId]?.name : conversation.title;

  return (
    <div
      className="relative px-3 pb-3 pt-1 sm:px-6 sm:pb-4"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-x-3 inset-y-1 z-10 grid place-items-center rounded-3xl border-2 border-dashed border-qc-primary bg-qc-primary-soft/95 text-[13px] font-medium text-qc-primary sm:inset-x-6">
          {t('dropFiles')}
        </div>
      )}

      {(replyTo || editing) && (
        <div className="qc-float mb-2 flex items-start gap-2.5 rounded-2xl border-s-[3px] border-qc-primary bg-qc-panel px-3 py-2">
          {editing ? <Pencil size={14} className="mt-0.5 text-qc-primary" /> : <CornerUpLeft size={14} className="mt-0.5 text-qc-primary" />}
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-semibold text-qc-primary">
              {editing ? t('editing') : t('replyingTo', { name: personName(replyTo!.senderId, people, meId, t, assistantId) })}
            </p>
            <p className="truncate text-[12px] text-qc-muted">{preview((editing ?? replyTo)!.body) || t('file')}</p>
          </div>
          <IconButton size="sm" label={t('cancel')} onClick={editing ? onCancelEdit : onCancelReply}>
            <X size={14} />
          </IconButton>
        </div>
      )}

      {attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {attachments.map((attachment) => (
            <div key={attachment.localId} className={cx('qc-float relative flex w-56 items-center gap-2.5 overflow-hidden rounded-xl bg-qc-panel px-2.5 py-2', attachment.error && 'ring-1 ring-qc-danger/50')}>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-qc-primary-soft text-qc-primary">
                <FileText size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] text-qc-text">{attachment.file.name}</p>
                <p className="text-[10.5px] text-qc-faint" dir="ltr">
                  {attachment.error ? errorText(t, attachment.error) : attachment.uploaded ? fileSize(attachment.file.size) : `${Math.round(attachment.progress * 100)}%`}
                </p>
              </div>
              <IconButton size="sm" label={t('remove')} onClick={() => removeAttachment(attachment)}>
                <X size={13} />
              </IconButton>
              {!attachment.uploaded && !attachment.error && (
                <span className="absolute bottom-0 start-0 h-0.5 bg-qc-primary transition-all" style={{ width: `${attachment.progress * 100}%` }} />
              )}
            </div>
          ))}
        </div>
      )}

      {mentionQuery !== null && candidates.length > 0 && (
        <div className="qc-float-lg absolute bottom-full start-3 z-20 mb-1 w-72 overflow-hidden rounded-xl bg-qc-panel p-1 sm:start-6" role="listbox">
          {candidates.map((person, index) => (
            <button
              key={person.id}
              type="button"
              role="option"
              aria-selected={index === mentionIndex}
              onMouseDown={(event) => {
                event.preventDefault();
                insertMention(person);
              }}
              className={cx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start', index === mentionIndex ? 'bg-qc-hover' : '')}
            >
              {person.id === MENTION_ALL ? (
                <span className="grid h-6 w-6 place-items-center rounded-full bg-qc-primary-soft text-qc-primary">
                  <AtSign size={13} />
                </span>
              ) : person.id === assistantId ? (
                <span className="grid h-6 w-6 place-items-center rounded-full bg-qc-primary text-qc-on-primary">
                  <Sparkles size={13} />
                </span>
              ) : (
                <Avatar person={person} size={24} />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-qc-text">{person.id === MENTION_ALL ? '@all' : person.name}</span>
                {person.id !== MENTION_ALL && (person.title || person.department) && (
                  <span className="block truncate text-[11px] text-qc-faint">{person.title || person.department}</span>
                )}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="flex items-end gap-2">
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          disabled={Boolean(editing)}
          aria-label={t('attach')}
          title={t('attach')}
          className="qc-float grid h-11 w-11 shrink-0 place-items-center rounded-full bg-qc-panel text-qc-muted transition-colors hover:text-qc-primary disabled:opacity-40"
        >
          <Paperclip size={18} />
        </button>
        {voice.state === 'recording' ? (
          <RecordingBar seconds={voice.seconds} onCancel={() => voice.stop(false)} onSend={() => voice.stop(true)} />
        ) : (
        <div className="qc-float flex min-w-0 flex-1 items-end gap-1 rounded-[22px] bg-qc-panel py-1 pe-1 ps-2 transition-shadow focus-within:ring-2 focus-within:ring-qc-primary/20">
          <div className="relative pb-[3px]">
            <IconButton label={t('emoji')} onClick={() => setEmojiOpen((value) => !value)} active={emojiOpen}>
              <Smile size={18} />
            </IconButton>
            {emojiOpen && (
              <div className="qc-float-lg absolute bottom-full start-0 z-20 mb-2 grid w-[17rem] grid-cols-8 gap-0.5 rounded-2xl bg-qc-panel p-2" onMouseLeave={() => setEmojiOpen(false)}>
                {EMOJI.map((emoji) => (
                  <button key={emoji} type="button" className="grid h-8 w-8 place-items-center rounded-lg text-[17px] transition-transform hover:scale-110 hover:bg-qc-hover" onClick={() => insertText(emoji)}>
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>
          <textarea
            ref={area}
            rows={1}
            value={text}
            dir="auto"
            placeholder={placeholderName ? t('writeIn', { name: placeholderName }) : t('writeMessage')}
            onChange={(event) => {
              setText(event.target.value);
              detectMention(event.target.value, event.target.selectionStart ?? event.target.value.length);
              if (event.target.value.trim()) sendTyping();
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onClick={(event) => detectMention(text, (event.target as HTMLTextAreaElement).selectionStart ?? text.length)}
            onBlur={() => setTimeout(() => setMentionQuery(null), 150)}
            aria-label={t('writeMessage')}
            className="qc-scroll qc-bare max-h-[200px] min-h-[40px] flex-1 resize-none bg-transparent px-1 py-[9px] text-[14px] leading-relaxed text-qc-text placeholder:text-qc-faint focus:outline-none"
          />
          {isRoom && (
            <div className="pb-[3px]">
              <IconButton label={t('mention')} onClick={() => insertText(text.endsWith(' ') || !text ? '@' : ' @')}>
                <AtSign size={18} />
              </IconButton>
            </div>
          )}
          {showMic ? (
            <MicButton onStart={() => void voice.start()} busy={voice.state === 'sending'} />
          ) : (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!canSend}
              aria-label={editing ? t('save') : t('send')}
              title={editing ? t('save') : t('send')}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-qc-primary text-qc-on-primary transition-all hover:bg-qc-primary-strong disabled:bg-qc-hover disabled:text-qc-faint"
            >
              {editing ? <Check size={17} /> : <SendHorizontal size={17} className="rtl:-scale-x-100" />}
            </button>
          )}
        </div>
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          addFiles([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
    </div>
  );
}

/** The saved draft for a conversation, read outside React's render cycle. */
function readDraft(id: string) {
  return getChatState().drafts[id] ?? '';
}

/**
 * Voice messages, everywhere.
 *
 * The mic sits where «send» is while the box is empty. Recording shows a timer
 * with «cancel» and «send». To Qodo Assistant the server transcribes the
 * audio (GPT) and posts the words as the person's message, so the assistant
 * answers them like typed text. In a chat, group or channel the recording
 * itself is the message — a voice note played back in place — and its words
 * follow under it when the server can transcribe. Recordings stop on their
 * own at three minutes.
 */

import { useEffect, useRef, useState } from 'react';
import { Mic, SendHorizontal, Trash2 } from 'lucide-react';
import { CHAT_API, ChatApiError } from '../api';
import { receiveOwnMessage } from '../store';
import type { Message } from '../types';
import { useChatContext } from '../context';
import { errorText } from '../i18n';
import { cx, Spinner, useToast } from './ui';

const MAX_SECONDS = 180;

/** The best format this browser records in (Chrome/Firefox: webm/opus, Safari: mp4/aac). */
function recordingType() {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return candidates.find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(type)) ?? '';
}

export const voiceSupported = () => typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

/** Where a recording goes: Qodo Assistant (transcribed into words) or a chat (kept as a voice note). */
export type VoiceTarget = { kind: 'assistant' } | { kind: 'room'; conversationId: string; replyToId?: string | null };

async function uploadVoice(blob: Blob, seconds: number, target: VoiceTarget) {
  const url = target.kind === 'assistant' ? `${CHAT_API}/assistant/voice` : `${CHAT_API}/conversations/${target.conversationId}/voice`;
  const headers: Record<string, string> = { 'Content-Type': blob.type || 'audio/webm', 'X-Voice-Seconds': String(seconds), 'X-Client-Id': crypto.randomUUID() };
  if (target.kind === 'room' && target.replyToId) headers['X-Reply-To'] = target.replyToId;
  const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers, body: blob }).catch(() => {
    throw new ChatApiError(0, 'network_error');
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ChatApiError(response.status, String(payload.error ?? `http_${response.status}`));
  return payload as { message?: Message };
}

/** The mic button; while recording it becomes the recording bar (rendered by the composer in place of the text box). */
export function useVoiceRecorder(target: () => VoiceTarget) {
  const { t } = useChatContext();
  const toast = useToast();
  const [state, setState] = useState<'idle' | 'recording' | 'sending'>('idle');
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const started = useRef(0);
  const timer = useRef<number | null>(null);
  const keep = useRef(false);

  const cleanup = () => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    recorder.current?.stream.getTracks().forEach((track) => track.stop());
    recorder.current = null;
  };
  useEffect(() => () => {
    keep.current = false;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    cleanup();
  }, []);

  const start = async () => {
    if (state !== 'idle') return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      toast({ title: t('micDenied'), tone: 'error' });
      return;
    }
    const type = recordingType();
    const next = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    chunks.current = [];
    next.ondataavailable = (event) => event.data.size && chunks.current.push(event.data);
    next.onstop = async () => {
      const duration = Math.round((Date.now() - started.current) / 1000);
      const blob = new Blob(chunks.current, { type: next.mimeType || type || 'audio/webm' });
      cleanup();
      if (!keep.current || duration < 1 || !blob.size) {
        setState('idle');
        if (keep.current && duration < 1) toast({ title: t('voiceTooShort'), tone: 'error' });
        return;
      }
      setState('sending');
      try {
        const sent = await uploadVoice(blob, duration, target());
        if (sent.message) receiveOwnMessage(sent.message);
      } catch (error) {
        toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
      } finally {
        setState('idle');
      }
    };
    recorder.current = next;
    started.current = Date.now();
    setSeconds(0);
    next.start(1000);
    setState('recording');
    timer.current = window.setInterval(() => {
      const elapsed = Math.round((Date.now() - started.current) / 1000);
      setSeconds(elapsed);
      if (elapsed >= MAX_SECONDS) stop(true);
    }, 250);
  };

  const stop = (send: boolean) => {
    keep.current = send;
    if (recorder.current?.state === 'recording') recorder.current.stop();
  };

  return { state, seconds, start, stop };
}

export function MicButton({ onStart, busy }: { onStart: () => void; busy: boolean }) {
  const { t } = useChatContext();
  return (
    <button
      type="button"
      onClick={onStart}
      disabled={busy}
      aria-label={t('recordVoice')}
      title={t('recordVoice')}
      className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-qc-primary text-qc-on-primary transition-all hover:bg-qc-primary-strong disabled:opacity-60"
    >
      {busy ? <Spinner size={16} /> : <Mic size={17} />}
    </button>
  );
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

export function RecordingBar({ seconds, onCancel, onSend }: { seconds: number; onCancel: () => void; onSend: () => void }) {
  const { t } = useChatContext();
  return (
    <div className="qc-float flex min-w-0 flex-1 items-center gap-2 rounded-[22px] bg-qc-panel py-1 pe-1 ps-2" role="status" aria-live="polite">
      <button type="button" onClick={onCancel} aria-label={t('cancel')} title={t('cancel')} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-qc-muted transition-colors hover:bg-qc-hover hover:text-qc-danger">
        <Trash2 size={17} />
      </button>
      <span className="flex flex-1 items-center gap-2 text-[13.5px] text-qc-text">
        <span className={cx('h-2.5 w-2.5 rounded-full bg-qc-danger', 'animate-pulse')} />
        <span className="tabular-nums" dir="ltr">{clock(seconds)}</span>
        <span className="truncate text-qc-muted">{t('recording')}</span>
      </span>
      <button type="button" onClick={onSend} aria-label={t('sendVoice')} title={t('sendVoice')} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-qc-primary text-qc-on-primary transition-all hover:bg-qc-primary-strong">
        <SendHorizontal size={17} className="rtl:-scale-x-100" />
      </button>
    </div>
  );
}

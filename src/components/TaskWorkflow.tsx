/**
 * The lifecycle, drawn.
 *
 * Everything here answers one question for whoever is looking: *what happens
 * next, and is it mine to do?* So the pieces are state-aware rather than
 * role-agnostic — an employee sees a submit gate where a manager sees a review
 * gate, and neither sees a field the other owns.
 *
 * The two gates are deliberately inline panels rather than nested modals: the
 * decision is made while looking at the deliverables, and a dialog on top of a
 * dialog would hide exactly the thing being judged.
 */

import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck2,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Hourglass,
  Download,
  ExternalLink,
  File as FileIcon,
  FileImage,
  FileSpreadsheet,
  FileText,
  Link2 as LinkIcon,
  Paperclip,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Shuffle,
  Trash2,
  Upload,
  UserRoundX,
} from 'lucide-react';
import { getStages, stageLabel, stageType } from '@shared/departments';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useWorkspace } from '../lib/workspace';
import {
  MAX_ATTACHMENT_BYTES,
  SCORE_BANDS,
  assignmentFor,
  canMoveAnyStage,
  stageWriteVerdict,
  canPublish,
  canResetToPending,
  canReopen,
  canReview,
  canRespondToAssignment,
  canStart,
  canSubmit,
  hasSignoffStage,
  isDoer,
  isReviewer,
  scoreBand,
  submittedOnTime,
  taskState,
} from '@shared/workflow';
import { Avatar, Field, Spinner, useToast } from './ui';
import {
  DUE_CHIP_CLASS,
  DUE_TONE_CLASS,
  cx,
  formatBytes,
  scoreTextTone,
  scoreTone,
  timeAgo,
} from '../lib/utils';
import { type TimingIcon, timingChips } from '../lib/taskTiming';
import { useDraftText } from '../lib/taskDrafts';
import type { StringKey } from '../lib/i18n';
import type { Task, TaskAttachment, TaskState } from '../lib/types';

const STATE_LABEL: Record<TaskState, StringKey> = {
  assigned: 'flow.assigned',
  working: 'flow.working',
  submitted: 'flow.submitted',
  signed_off: 'flow.signedOff',
  approved: 'flow.approved',
};

/**
 * The steps the tracker draws. `signed_off` is dropped on boards that have no
 * sign-off column, so a sales task still shows four steps rather than a fifth
 * one it can never reach.
 */
const STATE_ORDER: TaskState[] = ['assigned', 'working', 'submitted', 'signed_off', 'approved'];

const orderFor = (task: Task): TaskState[] =>
  hasSignoffStage(task.department ?? 'general')
    ? STATE_ORDER
    : STATE_ORDER.filter((state) => state !== 'signed_off');

export function stateOf(task: Task): TaskState {
  return taskState(task) as TaskState;
}

/* ── small shared pieces ─────────────────────────────────────────── */

/** The score, and the word that goes with it — a bare number invites its own scale. */
export function ScoreChip({ score, size = 'md' }: { score: number; size?: 'sm' | 'md' }) {
  const { lang } = useI18n();
  const band = scoreBand(score);
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-lg font-extrabold tabular-nums',
        scoreTone(score),
        size === 'sm' ? 'px-1.5 py-0.5 text-[11px]' : 'px-2.5 py-1 text-[13px]'
      )}
    >
      <span className="ltr">{score}</span>
      {band && <span className="font-semibold opacity-80">{lang === 'en' ? band.en : band.ar}</span>}
    </span>
  );
}

const TIMING_ICON: Record<TimingIcon, typeof Clock3> = {
  due: CalendarClock,
  wait: Clock3,
  review: Hourglass,
  done: CalendarCheck2,
};

/**
 * How long, and on whose clock. One line wherever a task is listed — the card,
 * the table, the review queue — so the answer never depends on which screen you
 * happened to be looking at.
 */
export function TaskTiming({
  task,
  variant = 'text',
  className,
}: {
  task: Task;
  /** `chip` for the filled pill lists use, `text` for the bare line on a card. */
  variant?: 'text' | 'chip';
  className?: string;
}) {
  const { t, lang } = useI18n();
  const chips = timingChips(task, t, lang);
  if (!chips.length) return null;

  return (
    <>
      {chips.map((chip) => {
        const Icon = TIMING_ICON[chip.icon];
        return (
          <span
            key={chip.key}
            className={cx(
              variant === 'chip'
                ? cx('chip shrink-0', DUE_CHIP_CLASS[chip.tone])
                : cx('inline-flex items-center gap-1 text-[11.5px] font-semibold', DUE_TONE_CLASS[chip.tone]),
              className
            )}
          >
            <Icon size={variant === 'chip' ? 12 : 13} />
            {chip.text}
          </span>
        );
      })}
    </>
  );
}

/** Where the task is, said plainly. Used on cards, in the table and in the header. */
export function StateBadge({ task, forReviewer }: { task: Task; forReviewer?: boolean }) {
  const { t } = useI18n();
  const state = stateOf(task);
  const returned = state === 'working' && task.reviewDecision === 'changes_requested';

  if (returned) {
    return (
      <span className="chip bg-status-warnBg text-accent-600">
        <RotateCcw size={12} />
        {t('flow.returnedBadge')}
      </span>
    );
  }
  if (state === 'submitted') {
    return (
      <span className="chip bg-status-infoBg text-brand-600">
        <Clock3 size={12} />
        {forReviewer ? t('flow.awaitingYou') : t('flow.awaitingManager')}
      </span>
    );
  }
  if (state === 'signed_off') {
    return (
      <span className="chip bg-status-okBg text-status-ok">
        <ShieldCheck size={12} />
        {t('flow.signedOff')}
      </span>
    );
  }
  if (state === 'approved') {
    return (
      <span className="chip bg-status-okBg text-status-ok">
        <ShieldCheck size={12} />
        {t('flow.approved')}
      </span>
    );
  }
  return <span className="chip bg-surface-sunken text-ink-muted">{t(STATE_LABEL[state])}</span>;
}

/** Arabic counts one, two and many differently — so the rework badge does too. */
export function returnedLabel(count: number, t: (key: StringKey, vars?: Record<string, string | number>) => string) {
  if (count === 1) return t('flow.returnedOnce');
  if (count === 2) return t('flow.returnedTwice');
  return t('flow.returnedTimes', { n: count });
}

/* ── the tracker ─────────────────────────────────────────────────── */

/**
 * Four dots and three lines — five on a board that separates sign-off from
 * delivery. It exists because "which column is it in" answers where the card
 * is, not who is holding it up: the tracker names the holder at every step,
 * including the return arrow when work has come back.
 */
export function WorkflowTracker({ task }: { task: Task }) {
  const { t } = useI18n();
  const state = stateOf(task);
  const steps = orderFor(task);
  const reached = steps.indexOf(state);
  const returned =
    task.reviewDecision === 'changes_requested' &&
    state !== 'approved' &&
    state !== 'signed_off';

  return (
    <ol className="flex w-full items-start gap-0" aria-label={t('flow.timeline')}>
      {steps.map((step, index) => {
        const done = index < reached;
        const current = index === reached;
        return (
          <li key={step} className={cx('flex min-w-0 items-start', index > 0 && 'flex-1')}>
            {index > 0 && (
              <span
                aria-hidden
                className={cx(
                  'mt-[13px] h-[3px] flex-1 rounded-full transition-colors',
                  done || current ? 'bg-brand-400' : 'bg-surface-line'
                )}
              />
            )}
            {/* The steps have to fit a 375px phone, connectors and all, so the
                labels wrap rather than the rail overflowing — and they get
                narrower when a board declares the fifth one. */}
            <span
              className={cx(
                'flex shrink-0 flex-col items-center gap-1.5',
                steps.length > 4 ? 'w-[3.4rem] sm:w-20' : 'w-[4.25rem] sm:w-24'
              )}
            >
              <span
                className={cx(
                  'grid h-7 w-7 place-items-center rounded-full border-2 text-[11px] font-extrabold transition-colors',
                  done && 'border-brand-500 bg-brand-500 text-white',
                  current && !returned && 'border-brand-500 bg-white text-brand-600 ring-4 ring-brand-100',
                  current && returned && 'border-accent-500 bg-white text-accent-600 ring-4 ring-accent-50',
                  !done && !current && 'border-surface-line bg-white text-ink-faint'
                )}
              >
                {done ? <CheckCircle2 size={15} /> : current && returned ? <RotateCcw size={13} /> : index + 1}
              </span>
              <span
                className={cx(
                  'text-center text-[10.5px] font-bold leading-tight sm:text-[11.5px]',
                  current ? 'text-ink' : done ? 'text-ink-muted' : 'text-ink-faint'
                )}
              >
                {t(STATE_LABEL[step])}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* ── deliverables ────────────────────────────────────────────────── */

/** A link's host is the part that tells you what it is: a sheet, a drive, a post. */
function hostOf(url: string | null) {
  try {
    return new URL(url ?? '').hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function iconFor(type: string) {
  if (type.startsWith('image/')) return FileImage;
  if (type.includes('spreadsheet') || type.includes('excel') || type === 'text/csv') {
    return FileSpreadsheet;
  }
  if (type === 'application/pdf' || type.startsWith('text/') || type.includes('word')) return FileText;
  return FileIcon;
}

export function Deliverables({
  task,
  attachments,
  canAttach,
  onChanged,
}: {
  task: Task;
  attachments: TaskAttachment[] | null;
  canAttach: boolean;
  onChanged: (attachments: TaskAttachment[]) => void;
}) {
  const { t, lang } = useI18n();
  const { userById } = useWorkspace();
  const { push } = useToast();
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const send = async (files: FileList | File[]) => {
    const list = [...files];
    if (list.length === 0) return;
    setBusy(true);
    let current = attachments ?? [];
    try {
      for (const file of list) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          push(t('flow.fileLimit'), 'bad');
          continue;
        }
        const { attachment } = await api.upload<{ attachment: TaskAttachment }>(
          `/tasks/${task.id}/attachments`,
          file
        );
        current = [...current, attachment];
        onChanged(current);
      }
    } catch (err) {
      push(errorMessage(err, lang), 'bad');
    } finally {
      setBusy(false);
      if (picker.current) picker.current.value = '';
    }
  };

  /**
   * Much of this company's output lives at an address rather than in a file —
   * the campaign sheet, the Drive folder, the post that went live. Pasting the
   * link satisfies the same gate an upload does.
   */
  const sendLink = async () => {
    const url = window.prompt(t('flow.linkPrompt'))?.trim();
    if (!url) return;
    setBusy(true);
    try {
      const { attachment } = await api.post<{ attachment: TaskAttachment }>(
        `/tasks/${task.id}/attachments/link`,
        { url }
      );
      onChanged([...(attachments ?? []), attachment]);
    } catch (err) {
      push(errorMessage(err, lang), 'bad');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (attachment: TaskAttachment) => {
    if (!window.confirm(t('flow.confirmRemoveFile', { name: attachment.name }))) return;
    try {
      await api.delete(`/tasks/${task.id}/attachments/${attachment.id}`);
      onChanged((attachments ?? []).filter((item) => item.id !== attachment.id));
    } catch (err) {
      push(errorMessage(err, lang), 'bad');
    }
  };

  return (
    <section>
      <h3 className="mb-1 flex items-center gap-2 text-[13px] font-bold text-ink">
        <Paperclip size={15} className="text-brand-500" />
        {t('flow.deliverables')}
        {attachments && attachments.length > 0 && (
          <span className="rounded-full bg-surface-sunken px-2 text-[11px] tabular-nums text-ink-muted">
            {attachments.length}
          </span>
        )}
      </h3>
      <p className="mb-3 text-[12px] leading-relaxed text-ink-faint">{t('flow.deliverablesHint')}</p>

      {attachments === null ? (
        <div className="skeleton h-16" />
      ) : attachments.length === 0 ? (
        <p className="rounded-xl border border-dashed border-surface-line px-3 py-4 text-center text-[12.5px] text-ink-faint">
          {t('flow.noDeliverables')}
        </p>
      ) : (
        <ul className="grid gap-2">
          {attachments.map((attachment) => {
            const link = attachment.kind === 'link' && attachment.url;
            const Icon = link ? LinkIcon : iconFor(attachment.type);
            const owner = userById(attachment.userId);
            return (
              <li
                key={attachment.id}
                className="flex items-center gap-3 rounded-xl border border-surface-line bg-white px-3 py-2.5"
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600">
                  <Icon size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-ink">
                    {attachment.name}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-ink-faint">
                    <span className="ltr truncate">
                      {link ? hostOf(attachment.url) : formatBytes(attachment.size)}
                    </span>
                    <span>{t('flow.uploadedBy', { name: owner?.name ?? t('common.removedUser') })}</span>
                    <span>{timeAgo(attachment.createdAt, t)}</span>
                  </span>
                </span>
                {/* A deliverable link points wherever the employee pasted it,
                    so `noopener` keeps it from getting a handle on this tab. */}
                <a
                  href={link ? attachment.url! : `/api/tasks/${task.id}/attachments/${attachment.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-quiet !min-h-9 shrink-0 rounded-lg px-2"
                  aria-label={attachment.name}
                >
                  {link ? <ExternalLink size={16} /> : <Download size={16} />}
                </a>
                {canAttach && (
                  <button
                    type="button"
                    onClick={() => remove(attachment)}
                    className="btn-quiet !min-h-9 shrink-0 rounded-lg px-2 hover:text-status-bad"
                    aria-label={t('flow.removeFile')}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canAttach && (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void send(event.dataTransfer.files);
          }}
          className={cx(
            'mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed px-3 py-2.5 transition-colors',
            dragging ? 'border-brand-400 bg-brand-50/70' : 'border-surface-line bg-surface-sunken/50'
          )}
        >
          <span className="text-[11.5px] text-ink-faint">{t('flow.fileLimit')}</span>
          <span className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void sendLink()}
              disabled={busy}
              className="btn-ghost btn-sm gap-1.5"
            >
              <LinkIcon size={15} />
              {t('flow.addLink')}
            </button>
            <button
              type="button"
              onClick={() => picker.current?.click()}
              disabled={busy}
              className="btn-ghost btn-sm gap-1.5"
            >
              {busy ? <Spinner size={15} /> : <Upload size={15} />}
              {busy ? t('flow.uploading') : t('flow.addFile')}
            </button>
          </span>
          <input
            ref={picker}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => event.target.files && void send(event.target.files)}
          />
        </div>
      )}
    </section>
  );
}

/* ── what happened last ──────────────────────────────────────────── */

/** The last verdict, for whoever is allowed to read it. Feedback, not news. */
export function ReviewVerdict({ task }: { task: Task }) {
  const { t } = useI18n();
  const { userById } = useWorkspace();
  const approved = task.reviewDecision === 'approved';
  const awaitingFinalApproval = stateOf(task) === 'signed_off';
  const reviewer = userById(task.reviewedBy);
  const scorer = userById(task.scoreBy);
  if (!task.reviewDecision) return null;

  return (
    <div
      className={cx(
        // This is a grid item in the task workspace.  A pasted URL can be one
        // uninterrupted token, which otherwise gives the item an oversized
        // intrinsic width and lets it paint over the properties rail.
        'min-w-0 max-w-full overflow-hidden rounded-xl border p-3.5',
        approved ? 'border-status-ok/25 bg-status-okBg/60' : 'border-accent-500/25 bg-status-warnBg/70'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={cx(
            'inline-flex items-center gap-1.5 text-[12.5px] font-bold',
            approved ? 'text-status-ok' : 'text-accent-600'
          )}
        >
          {approved ? <ShieldCheck size={15} /> : <RotateCcw size={15} />}
          {approved
            ? t(awaitingFinalApproval ? 'flow.reviewPassed' : 'flow.verdictApproved')
            : t('flow.verdictChanges')}
        </span>
        <span className="text-[11.5px] text-ink-faint">
          {reviewer ? `${reviewer.name} · ` : ''}
          {timeAgo(task.reviewedAt, t)}
        </span>
      </div>
      {task.score !== null && task.score !== undefined && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <ScoreChip score={task.score} />
          {scorer && (
            <span className="text-[11.5px] font-semibold text-ink-faint">
              {t('flow.scoredBy', { name: scorer.name })}
            </span>
          )}
        </div>
      )}
      {task.scorePenaltyPercent > 0 && (
        <p className="mt-2 text-[12px] font-semibold text-status-bad">
          {t(task.score == null ? 'reworkGuard.penalty' : 'flow.reworkPenaltyApplied', {
            percent: task.scorePenaltyPercent,
          })}
        </p>
      )}
      {task.reviewNote && (
        <p className="mt-2 min-w-0 max-w-full whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink [overflow-wrap:anywhere]">
          {task.reviewNote}
        </p>
      )}
    </div>
  );
}

/** What the assignee said they handed in, and whether it beat the deadline. */
export function SubmissionSummary({ task }: { task: Task }) {
  const { t } = useI18n();
  const { userById } = useWorkspace();
  if (!task.submittedAt) return null;
  const author = userById(task.submittedBy);
  const onTime = submittedOnTime(task);

  return (
    <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-brand-200 bg-brand-50/60 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        {author && <Avatar name={author.name} color={author.avatarColor} size={22} />}
        <span className="text-[12.5px] font-semibold text-ink">
          {t('flow.submittedBy', {
            name: author?.name ?? t('common.removedUser'),
            when: timeAgo(task.submittedAt, t),
          })}
        </span>
        {onTime !== null && (
          <span className={cx('chip', onTime ? 'bg-status-okBg text-status-ok' : 'bg-status-badBg text-status-bad')}>
            {onTime ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
            {onTime ? t('flow.onTime') : t('flow.late')}
          </span>
        )}
      </div>
      {task.submissionNote && (
        <p className="mt-2 min-w-0 max-w-full whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink [overflow-wrap:anywhere]">
          {task.submissionNote}
        </p>
      )}
    </div>
  );
}

/* ── the gates ───────────────────────────────────────────────────── */

/** The permission-controlled Marketing reset, kept visible beside every gate. */
export function ResetToPendingAction({
  task,
  onChanged,
}: {
  task: Task;
  onChanged: (task: Task) => void;
}) {
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const { push } = useToast();
  const [busy, setBusy] = useState(false);

  if (stateOf(task) === 'assigned' || !canResetToPending(user, task)) return null;

  const reset = async () => {
    if (!window.confirm(t('flow.confirmResetPending', { title: task.title }))) return;
    setBusy(true);
    try {
      const { task: updated } = await api.post<{ task: Task }>(
        `/tasks/${task.id}/reset-to-pending`,
        {}
      );
      onChanged(updated);
      push(t('flow.resetPending.toast'));
    } catch (err) {
      push(errorMessage(err, lang), 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 flex border-t border-surface-line pt-3">
      <button type="button" onClick={reset} disabled={busy} className="btn-ghost btn-sm gap-1.5">
        {busy ? <Spinner size={15} /> : <RotateCcw size={15} />}
        {t('flow.resetPending')}
      </button>
    </div>
  );
}

function ReworkReasonGate({ task, busy, onCancel, onReturn }: {
  task: Task;
  busy: boolean;
  onCancel: () => void;
  /** Resolves true once the server has the return, so the draft can go. */
  onReturn: (note: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const { text: note, setText: setNote, clear, restored } = useDraftText({
    taskId: task.id,
    purpose: 'return',
    basis: `${task.stage}:${task.reworkCount ?? 0}`,
  });
  const send = async () => {
    if (await onReturn(note.trim())) clear();
  };
  return (
    <div className="grid gap-3.5 rounded-xl border border-accent-500/25 bg-status-warnBg/40 p-3.5">
      <h4 className="text-[13px] font-bold text-ink">{t('flow.sendToRework')}</h4>
      <Field label={t('flow.reviewNote')}>
        <textarea
          autoFocus
          required
          maxLength={2000}
          disabled={busy}
          className="field min-h-[90px] resize-y"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t('flow.returnReasonRequired')}
        />
      </Field>
      {restored && <DraftRestored />}
      <p className="text-[12px] font-semibold text-status-bad">
        {t('flow.returnPenaltyPreview', { percent: Math.min(100, ((task.reworkCount ?? 0) + 1) * 10) })}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="btn-quiet btn-sm">
          {t('common.cancel')}
        </button>
        <button type="button" onClick={send} disabled={busy || !note.trim()} className="btn-primary btn-sm gap-1.5">
          {busy ? <Spinner size={15} /> : <RotateCcw size={15} />}
          {t('flow.requestChanges')}
        </button>
      </div>
    </div>
  );
}

/**
 * The override, for whoever carries `tasks.move_any`: put this task in any
 * stage of its board.
 *
 * The board's drag is the other way in, and on a phone it is not a way in at
 * all — the columns are shown one at a time, so a card can never be dragged
 * into a column that is not on screen. This is the same authority as a select,
 * which is also the honest shape for it: an override is a deliberate choice
 * from a list, not a gesture.
 *
 * Deliberately *not* a general stage picker. It renders for nobody else, so the
 * rule the rest of this file is built on — for the person doing the work a
 * stage is the result of an action — is exactly as true as it was.
 */
export function MoveStageAction({
  task,
  onChanged,
  initialStage = null,
}: {
  task: Task;
  onChanged: (task: Task) => void;
  /** The column a card was dropped on, so the drag lands here already aimed. */
  initialStage?: string | null;
}) {
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const { push } = useToast();
  const [target, setTarget] = useState('');
  const [score, setScore] = useState(85);
  const [busy, setBusy] = useState(false);

  const department = task.department ?? 'general';

  // A drop onto a column is already a choice of stage; re-picking it from the
  // list would be asking the same question twice. Aimed once per drop — a
  // polled copy of the task must not close a return reason half-written.
  useEffect(() => {
    setTarget(initialStage && initialStage !== task.stage ? initialStage : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `task.stage` is read, not watched
  }, [initialStage, task.id]);
  // Only a move that has already happened (here or elsewhere) retires the aim.
  useEffect(() => {
    setTarget((value) => (value === task.stage ? '' : value));
  }, [task.stage]);

  const canOverride = canMoveAnyStage(user);
  const returning = Boolean(target) && stageWriteVerdict(user, task, department, target) === 'rework';
  if (task.personalTraining || (!canOverride && !returning)) return null;

  const stages = getStages(department);
  // Landing in a done column closes the task, and nothing closes a task without
  // a number on it — so this move borrows the approval gate's rubric rather
  // than inventing a quieter way to finish something.
  const closing = Boolean(target) && stageType(department, target) === 'done';

  const move = async (note?: string) => {
    if (!target || target === task.stage) return false;
    const stage = stageLabel(department, target, lang);
    setBusy(true);
    try {
      const { task: updated } = returning && canReview(user, task)
        ? await api.post<{ task: Task }>(`/tasks/${task.id}/review`, { decision: 'changes_requested', note })
        : returning && canReopen(user, task)
          ? await api.post<{ task: Task }>(`/tasks/${task.id}/reopen`, { note })
          : await api.patch<{ task: Task }>(`/tasks/${task.id}`, {
            stage: target,
            ...(closing ? { score } : {}),
            ...(returning ? { note } : {}),
          });
      onChanged(updated);
      setTarget('');
      push(t(returning ? 'flow.returned.toast' : closing ? 'flow.movedClosed.toast' : 'flow.moved.toast', { stage }));
      return true;
    } catch (err) {
      push(errorMessage(err, lang), 'bad');
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 grid gap-3 border-t border-surface-line pt-3">
      {canOverride && <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-muted">
          <Shuffle size={14} />
          {t('flow.moveStage')}
        </span>
        <select
          className="field !min-h-8 w-auto py-1 text-[12px]"
          value={target}
          disabled={busy}
          onChange={(event) => setTarget(event.target.value)}
          aria-label={t('flow.moveStage')}
        >
          <option value="">— {t('flow.moveStagePick')} —</option>
          {stages
            .filter((stage: { id: string }) => stage.id !== task.stage)
            .map((stage: { id: string; ar: string; en: string }) => (
              <option key={stage.id} value={stage.id}>
                {lang === 'en' ? stage.en : stage.ar}
              </option>
            ))}
        </select>
        {target && !closing && !returning && (
          <button type="button" onClick={() => move()} disabled={busy} className="btn-ghost btn-sm gap-1.5">
            {busy ? <Spinner size={15} /> : <Shuffle size={15} />}
            {t('flow.moveStageGo')}
          </button>
        )}
      </div>}

      {target && !closing && !returning && (
        <p className="text-[12px] leading-relaxed text-ink-muted">{t('flow.moveStageHint')}</p>
      )}

      {returning && (
        <ReworkReasonGate task={task} busy={busy} onCancel={() => setTarget('')} onReturn={move} />
      )}

      {closing && (
        <div className="grid gap-3.5 rounded-xl border border-brand-200 bg-brand-50/40 p-3.5">
          <div>
            <h4 className="text-[13px] font-bold text-ink">{t('flow.moveCloseTitle')}</h4>
            <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
              {t('flow.moveCloseHint')}
            </p>
          </div>
          <ScoreDial
            score={score}
            onScore={setScore}
            reworkCount={task.reworkCount ?? 0}
            track="bg-white"
          />
          <button
            type="button"
            onClick={() => move()}
            disabled={busy}
            className="btn-primary btn-sm ms-auto gap-1.5"
          >
            {busy ? <Spinner size={15} /> : <ShieldCheck size={16} />}
            {t('flow.moveClose', { stage: stageLabel(department, target, lang) })}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The action rail. One card, and it only ever shows the moves the person
 * looking at it can actually make — which is why the score input simply does
 * not exist for anyone but a manager holding a submitted task.
 */
export function WorkflowActions({
  task,
  attachmentCount,
  onChanged,
}: {
  task: Task;
  attachmentCount: number;
  onChanged: (task: Task) => void;
}) {
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const { push } = useToast();
  const [open, setOpen] = useState<'submit' | 'review' | 'reopen' | null>(null);
  const [busy, setBusy] = useState(false);

  const state = stateOf(task);
  const reviewer = isReviewer(user, task);
  const doer = isDoer(user, task);
  const marketingTask = (task.department ?? 'general') === 'marketing';
  const ownsAssignment = canRespondToAssignment(user, task);
  // Their own answer, not the task's. On shared work one partner accepting must
  // not make the prompt vanish from in front of the other.
  const myAssignment = user ? assignmentFor(task, user.id) : null;
  const awaitingAssignment = Boolean(myAssignment) && myAssignment.status !== 'accepted';

  // Coming back from a return, the panel should already be open — the person
  // has one thing to do and it is not "find the button again".
  useEffect(() => {
    setOpen(null);
  }, [task.id]);

  const act = async (path: string, body?: unknown) => {
    setBusy(true);
    try {
      const { task: updated } = await api.post<{ task: Task }>(`/tasks/${task.id}/${path}`, body ?? {});
      onChanged(updated);
      return true;
    } catch (err) {
      push(errorMessage(err, lang), 'bad');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (await act('start')) push(t('flow.started.toast'));
  };

  const reopen = async (note: string) => {
    if (!(await act('reopen', { note }))) return false;
    setOpen(null);
    push(t('flow.reopened.toast'));
    return true;
  };

  const publish = async (score: number) => {
    if (await act('publish', { score })) push(t('flow.published.toast'));
  };

  /**
   * Mirna passed the review without scoring. The named final approver owns the
   * score and the move to Done; Mirna still retains the correction route.
   */
  if (state === 'signed_off') {
    return (
      <div className="grid gap-3">
        <ReviewVerdict task={task} />
        {canPublish(user, task) && (
          <FinalApprovalGate task={task} busy={busy} onApprove={publish} />
        )}
        {open === 'reopen' && canReopen(user, task) ? (
          <ReworkReasonGate task={task} busy={busy} onCancel={() => setOpen(null)} onReturn={reopen} />
        ) : <div className="flex flex-wrap items-center gap-2">
          {canReopen(user, task) && (
            <button type="button" onClick={() => setOpen('reopen')} disabled={busy} className="btn-ghost btn-sm gap-1.5">
              <RotateCcw size={15} />
              {t('flow.sendToRework')}
            </button>
          )}
        </div>}
      </div>
    );
  }

  if (state === 'approved') {
    return (
      <div className="grid gap-3">
        <ReviewVerdict task={task} />
        {canReopen(user, task) && (open === 'reopen' ? (
          <ReworkReasonGate task={task} busy={busy} onCancel={() => setOpen(null)} onReturn={reopen} />
        ) : (
          <button type="button" onClick={() => setOpen('reopen')} disabled={busy} className="btn-ghost btn-sm w-fit gap-1.5">
            <RotateCcw size={15} />
            {t('flow.reopen')}
          </button>
        ))}
      </div>
    );
  }

  if (state === 'submitted') {
    if (!canReview(user, task)) {
      return (
        <div className="flex items-center gap-2.5 rounded-xl border border-brand-200 bg-brand-50/60 px-3.5 py-3 text-[12.5px] font-semibold text-brand-700">
          <Clock3 size={16} />
          {t('flow.awaitingManager')}
        </div>
      );
    }
    return (
      <div className="grid gap-3">
        {open === 'review' ? (
          <ReviewGate task={task} busy={busy} onCancel={() => setOpen(null)} onDecide={act} />
        ) : (
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setOpen('review')} className="btn-primary btn-sm gap-1.5">
              <ShieldCheck size={16} />
              {t(marketingTask ? 'flow.sendToApproval' : 'flow.approve')}
            </button>
            <button type="button" onClick={() => setOpen('review')} className="btn-ghost btn-sm gap-1.5">
              <RotateCcw size={15} />
              {t('flow.requestChanges')}
            </button>
          </div>
        )}
      </div>
    );
  }

  if ((state === 'assigned' || state === 'working') && ownsAssignment && awaitingAssignment) {
    return <div className="grid gap-3">
      {task.reviewDecision === 'changes_requested' && <ReviewVerdict task={task} />}
      <AssignmentGate task={task} busy={busy} onAct={act} />
    </div>;
  }

  if ((state === 'assigned' || state === 'working') && awaitingAssignment) {
    return (
      <div className="grid gap-3">
      {task.reviewDecision === 'changes_requested' && <ReviewVerdict task={task} />}
      <div className="grid gap-1.5 rounded-xl border border-status-warn/30 bg-status-warnBg px-3.5 py-3">
        <p className="flex items-center gap-2 text-[12.5px] font-bold text-accent-600">
          <Clock3 size={16} />
          {t('assignment.awaiting')}
        </p>
        {myAssignment?.note && (
          <p className="text-[12px] leading-relaxed text-ink-muted">{myAssignment.note}</p>
        )}
      </div>
      </div>
    );
  }

  if (!doer && !reviewer) {
    return <p className="text-[12.5px] text-ink-faint">{t('flow.readOnly')}</p>;
  }

  return (
    <div className="grid gap-3">
      {task.reviewDecision === 'changes_requested' && <ReviewVerdict task={task} />}
      {open === 'submit' ? (
        <SubmitGate
          task={task}
          busy={busy}
          attachmentCount={attachmentCount}
          onCancel={() => setOpen(null)}
          onSubmit={act}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {canStart(user, task) && (
            <button type="button" onClick={start} disabled={busy} className="btn-ghost btn-sm gap-1.5">
              <Play size={15} />
              {t('flow.start')}
            </button>
          )}
          {canSubmit(user, task) && (
            <button type="button" onClick={() => setOpen('submit')} className="btn-primary btn-sm gap-1.5">
              <Send size={15} />
              {task.reworkCount > 0 ? t('flow.resubmit') : t('flow.submit')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AssignmentGate({
  task,
  busy,
  onAct,
}: {
  task: Task;
  busy: boolean;
  onAct: (path: string, body?: unknown) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { push } = useToast();
  const [mode, setMode] = useState<
    'decline' | 'request_clarification' | 'propose_due_date' | 'request_reassignment' | null
  >(null);
  const mine = user ? assignmentFor(task, user.id) : null;
  const { text: note, setText: setNote, clear, restored } = useDraftText({
    taskId: task.id,
    purpose: 'assignment',
    serverValue: mine?.note ?? '',
    basis: mine?.status ?? null,
  });
  const [dueDate, setDueDate] = useState(mine?.proposedDueDate ?? task.dueDate ?? '');

  const accept = async () => {
    if (await onAct('assignment', { action: 'accept' })) {
      push(t('assignment.accepted'));
    }
  };

  const send = async () => {
    if (mode !== 'propose_due_date' && !note.trim()) {
      return push(t('assignment.reasonRequired'), 'bad');
    }
    const body = {
      action: mode,
      note: note.trim(),
      ...(mode === 'propose_due_date' ? { dueDate } : {}),
    };
    if (await onAct('assignment', body)) {
      clear();
      push(t('assignment.sent'));
      setMode(null);
    }
  };

  if (mode) {
    return (
      <div className="grid gap-3 rounded-xl border border-surface-line bg-white p-3.5 shadow-sm">
        <div>
          <h4 className="text-[13px] font-bold text-ink">
            {t(`assignment.${mode}.title` as StringKey)}
          </h4>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
            {t('assignment.responseHint')}
          </p>
        </div>
        {mode === 'propose_due_date' && (
          <Field label={t('tasks.dueDate')} required>
            <input
              type="date"
              className="field ltr text-start"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              required
            />
          </Field>
        )}
        <Field
          label={t('assignment.reason')}
          required={mode !== 'propose_due_date'}
        >
          <textarea
            className="field min-h-[76px] resize-y"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t('assignment.reasonPlaceholder')}
            autoFocus={mode !== 'propose_due_date'}
          />
        </Field>
        {restored && <DraftRestored />}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setMode(null)} className="btn-ghost btn-sm">
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={send}
            disabled={busy || (mode === 'propose_due_date' && !dueDate)}
            className="btn-primary btn-sm"
          >
            {busy && <Spinner size={15} />}
            {t('common.send')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-3 rounded-xl border border-brand-200 bg-brand-50/50 p-3.5">
      <div>
        <h4 className="text-[13px] font-bold text-ink">{t('assignment.title')}</h4>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
          {t('assignment.hint')}
        </p>
      </div>
      {mine?.note && (
        <p className="rounded-lg bg-white px-3 py-2 text-[12px] leading-relaxed text-ink-muted">
          {mine.note}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={accept} disabled={busy} className="btn-primary btn-sm">
          <CheckCircle2 size={15} />
          {t('assignment.accept')}
        </button>
        <button
          type="button"
          onClick={() => setMode('request_clarification')}
          className="btn-ghost btn-sm"
        >
          <CircleHelp size={15} />
          {t('assignment.clarify')}
        </button>
        <button
          type="button"
          onClick={() => setMode('propose_due_date')}
          className="btn-ghost btn-sm"
        >
          <CalendarDays size={15} />
          {t('assignment.proposeDate')}
        </button>
        <button
          type="button"
          onClick={() => setMode('request_reassignment')}
          className="btn-ghost btn-sm"
        >
          <UserRoundX size={15} />
          {t('assignment.reassign')}
        </button>
        <button type="button" onClick={() => setMode('decline')} className="btn-ghost btn-sm text-status-bad">
          <AlertTriangle size={15} />
          {t('assignment.decline')}
        </button>
      </div>
    </div>
  );
}

function SubmitGate({
  task,
  busy,
  attachmentCount,
  onCancel,
  onSubmit,
}: {
  task: Task;
  busy: boolean;
  attachmentCount: number;
  onCancel: () => void;
  onSubmit: (path: string, body?: unknown) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const { push } = useToast();
  // The account of the work is usually the longest thing anybody types on a
  // task, and Cancel or a closed dialog used to throw it away. It is kept as a
  // private draft until the server has it; a hand-in made since (another tab, a
  // return that bumped the rework count) makes the draft stale.
  const { text: note, setText: setNote, clear, restored } = useDraftText({
    taskId: task.id,
    purpose: 'submission',
    serverValue: task.submissionNote ?? '',
    basis: `${task.reworkCount ?? 0}:${task.submittedAt ?? ''}`,
  });

  const send = async () => {
    // Either is enough; neither is not. See the submit route for why the file
    // stopped being mandatory.
    if (attachmentCount === 0 && !note.trim()) return push(t('flow.needSomething'), 'bad');
    if (await onSubmit('submit', { note })) {
      clear();
      push(t('flow.submitted.toast'));
    }
  };

  return (
    <div className="grid gap-3 rounded-xl border border-brand-200 bg-brand-50/50 p-3.5">
      <div>
        <h4 className="text-[13px] font-bold text-ink">{t('flow.submitTitle')}</h4>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">{t('flow.submitHint')}</p>
      </div>

      <Field label={t('flow.submitNote')}>
        <textarea
          className="field min-h-[80px] resize-y bg-white"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t('flow.submitNotePlaceholder')}
          autoFocus
        />
      </Field>
      {restored && <DraftRestored />}

      {/* A nudge, not a wall. Attaching is still the better hand-in when there
          is something to attach, so it is worth saying — but a task that
          produced no file is a normal task, not a mistake. */}
      {attachmentCount === 0 && (
        <p className="flex items-center gap-2 rounded-lg bg-surface-sunken px-3 py-2 text-[12.5px] text-ink-muted">
          <AlertTriangle size={15} className="shrink-0 text-ink-faint" />
          {t('flow.noDeliverableHint')}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className="btn-ghost btn-sm">
          {t('common.cancel')}
        </button>
        <button
          type="button"
          onClick={send}
          disabled={busy || (attachmentCount === 0 && !note.trim())}
          className="btn-primary btn-sm gap-1.5"
        >
          {busy ? <Spinner size={15} /> : <Send size={15} />}
          {task.reworkCount > 0 ? t('flow.resubmit') : t('flow.submit')}
        </button>
      </div>
    </div>
  );
}

/** Said once, under a field that came back with text its owner never sent. */
export function DraftRestored() {
  const { t } = useI18n();
  return (
    <p role="status" className="-mt-1.5 text-[11.5px] font-semibold text-brand-600">
      {t('drafts.restored')}
    </p>
  );
}

/**
 * The score control, in one place.
 *
 * Three gates collect a number now — the review, the final approval, and the
 * override's move into a done column — and a rubric that looks different in
 * each of them is a rubric people stop reading the same way. The bands, the
 * rework deduction and the colour all live here, so 70 means the same thing
 * wherever it is typed.
 */
function ScoreDial({
  score,
  onScore,
  reworkCount,
  track = 'bg-surface-sunken',
}: {
  score: number;
  onScore: (score: number) => void;
  reworkCount: number;
  /** The slider's groove, which has to contrast with whichever panel holds it. */
  track?: string;
}) {
  const { t, lang } = useI18n();
  const penaltyPercent = Math.min(100, (reworkCount ?? 0) * 10);
  const effectiveScore = Math.round(score * Math.max(0, 1 - penaltyPercent / 100) * 10) / 10;
  const band = scoreBand(effectiveScore);

  return (
    <div>
      <span className="label">{t('flow.scoreLabel')}</span>
      <div className="flex items-center gap-3">
        <span
          className={cx(
            'ltr w-14 text-[30px] font-black leading-none tabular-nums',
            scoreTextTone(effectiveScore)
          )}
        >
          {score}
        </span>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={score}
          onChange={(event) => onScore(Number(event.target.value))}
          className={cx(
            'ltr h-2 flex-1 cursor-pointer appearance-none rounded-full accent-brand-500',
            track
          )}
          aria-label={t('flow.scoreLabel')}
        />
      </div>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {SCORE_BANDS.map((item: { id: string; min: number; ar: string; en: string }) => {
          const value = item.min === 0 ? 40 : Math.min(100, item.min + 5);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onScore(value)}
              className={cx(
                'rounded-lg border px-2.5 py-1 text-[12px] font-semibold transition-colors',
                band?.id === item.id
                  ? 'border-transparent bg-brand-500 text-white'
                  : 'border-surface-line bg-white text-ink-muted hover:bg-surface-sunken'
              )}
            >
              {lang === 'en' ? item.en : item.ar}
            </button>
          );
        })}
      </div>
      {penaltyPercent > 0 && (
        <p className="mt-2.5 rounded-xl bg-status-badBg px-3 py-2 text-[12px] font-bold text-status-bad">
          {t('flow.reworkPenaltyPreview', {
            percent: penaltyPercent,
            raw: score,
            final: effectiveScore,
          })}
        </p>
      )}
    </div>
  );
}

function FinalApprovalGate({
  task,
  busy,
  onApprove,
}: {
  task: Task;
  busy: boolean;
  onApprove: (score: number) => Promise<void>;
}) {
  const { t } = useI18n();
  const [score, setScore] = useState(85);

  return (
    <div className="grid gap-3.5 rounded-xl border border-brand-200 bg-brand-50/40 p-3.5">
      <div>
        <h4 className="text-[13px] font-bold text-ink">{t('flow.finalApprovalTitle')}</h4>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
          {t('flow.finalApprovalHint')}
        </p>
      </div>

      <ScoreDial
        score={score}
        onScore={setScore}
        reworkCount={task.reworkCount ?? 0}
        track="bg-white"
      />

      <button
        type="button"
        onClick={() => onApprove(score)}
        disabled={busy}
        className="btn-primary btn-sm ms-auto gap-1.5"
      >
        {busy ? <Spinner size={15} /> : <ShieldCheck size={16} />}
        {t('flow.finalApprove')}
      </button>
    </div>
  );
}

function ReviewGate({
  task,
  busy,
  onCancel,
  onDecide,
}: {
  task: Task;
  busy: boolean;
  onCancel: () => void;
  onDecide: (path: string, body?: unknown) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const { push } = useToast();
  const marketingReview = (task.department ?? 'general') === 'marketing';
  const scoredReview = !marketingReview && !task.personalTraining;
  const [score, setScore] = useState(task.score ?? 85);
  const { text: note, setText: setNote, clear, restored } = useDraftText({
    taskId: task.id,
    purpose: 'review',
    basis: task.submittedAt ?? null,
  });
  // The band is read off the score the assignee will actually carry, which is
  // what the rework deduction leaves behind — the same number `ScoreDial` shows.
  const penaltyPercent = Math.min(100, (task.reworkCount ?? 0) * 10);
  const band = scoreBand(Math.round(score * Math.max(0, 1 - penaltyPercent / 100) * 10) / 10);

  /**
   * The score and the decision are one judgement, so the form says so.
   *
   * Below the rubric's bottom band the work is, by the reviewer's own number,
   * not what was asked for — and approving it anyway closes the task, pays the
   * assignee a poor score and gives them no chance to fix it. So the gate leads
   * with "إعادة عمل" instead. It is a recommendation and not a rule: the manager
   * may still approve, because a score can be low for reasons that have nothing
   * to do with whether the task should stay open.
   */
  const weak = scoredReview && band?.id === 'weak';

  const approve = async () => {
    if (
      await onDecide('review', {
        decision: 'approved',
        note,
        ...(scoredReview ? { score } : {}),
      })
    ) {
      clear();
      push(t(marketingReview ? 'flow.sentToApproval.toast' : 'flow.approved.toast'));
    }
  };

  const sendBack = async () => {
    if (!note.trim()) return push(t('flow.returnReasonRequired'), 'bad');
    if (await onDecide('review', { decision: 'changes_requested', note })) {
      clear();
      push(t('flow.returned.toast'));
    }
  };

  return (
    <div className="grid gap-3.5 rounded-xl border border-surface-line bg-white p-3.5 shadow-sm">
      <div>
        <h4 className="text-[13px] font-bold text-ink">
          {t(marketingReview ? 'flow.marketingReviewTitle' : 'flow.reviewTitle')}
        </h4>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
          {t(task.personalTraining ? 'flow.personalTrainingReviewHint' : marketingReview ? 'flow.marketingReviewHint' : 'flow.reviewHint')}
        </p>
      </div>

      {scoredReview && (
        <ScoreDial score={score} onScore={setScore} reworkCount={task.reworkCount ?? 0} />
      )}

      {weak && (
        <p
          role="status"
          className="rounded-xl bg-warning-50 px-3 py-2.5 text-[12.5px] font-semibold leading-relaxed text-warning-800"
        >
          {t('flow.weakScoreHint')}
        </p>
      )}

      <Field label={t('flow.reviewNote')}>
        <textarea
          className="field min-h-[76px] resize-y"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t('flow.reviewNotePlaceholder')}
        />
      </Field>
      {restored && <DraftRestored />}

      {/* Two ways out of review, and the buttons name where the card lands
          rather than what the verdict is called. Which one leads is the score's
          answer, not a fixed layout. */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" onClick={onCancel} className="btn-quiet btn-sm me-auto">
          {t('common.cancel')}
        </button>
        <button
          type="button"
          onClick={sendBack}
          disabled={busy}
          className={cx('btn-sm gap-1.5', weak ? 'btn-primary' : 'btn-ghost')}
        >
          {busy && weak ? <Spinner size={15} /> : <RotateCcw size={15} />}
          {t('flow.requestChanges')}
        </button>
        <button
          type="button"
          onClick={approve}
          disabled={busy}
          className={cx('btn-sm gap-1.5', weak ? 'btn-ghost' : 'btn-primary')}
        >
          {busy && !weak ? <Spinner size={15} /> : <ShieldCheck size={16} />}
          {t(marketingReview ? 'flow.sendToApproval' : 'flow.approve')}
        </button>
      </div>
    </div>
  );
}

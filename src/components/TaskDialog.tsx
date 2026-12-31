/**
 * Two dialogs sharing one file, because they are two genuinely different jobs.
 *
 *   Creating  — a short brief. Who does it, by when, what "done" means. Nothing
 *               about outcomes, because none exist yet: no score field, no
 *               deliverables, no review. That absence is the point.
 *
 *   Open task — a workspace. A tracker across the top so the state is readable
 *               in one glance, the actions the viewer can actually take right
 *               under it, the work and its deliverables in the main column, and
 *               the editable properties on a rail to the side.
 *
 * The old dialog was one flat form with every field in it, score included, so a
 * manager filing a task was invited to grade work that had not happened. The
 * split is what fixes that.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {Archive, ArchiveRestore, CalendarClock, Check, Hourglass, MessageSquare, Send, UserRound} from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useWorkspace } from '../lib/workspace';
import { PERMISSIONS } from '@shared/permissions';
import {
  DEFAULT_DEPARTMENT,
  DEPARTMENTS,
  firstStage,
  getDepartment,
  getSubteams,
  translateStage,
} from '@shared/departments';
import {assigneesOf, assignmentRows, canCreatePersonalTrainingTask, isAssignee, isDoer, isReviewer, mayWriteTask, taskState} from '@shared/workflow';
import { equalCreditShares, splitsCredit } from '@shared/taskCredit';
import {
  formDraftPayload,
  formFromTask,
  sameFieldValue,
  mergeServerIntoForm,
  newTaskDraftId,
  restoreFormDraft,
  restoreNewTaskDraft,
} from '@shared/taskDrafts';
import { Avatar, Field, Modal, Spinner, useToast } from './ui';
import { ModuleIcon } from './ModuleIcon';
import {
  Deliverables,
  MoveStageAction,
  ResetToPendingAction,
  ScoreChip,
  StateBadge,
  SubmissionSummary,
  WorkflowActions,
  WorkflowTracker,
  returnedLabel,
  stateOf,
} from './TaskWorkflow';
import { DUE_TONE_CLASS, PRIORITY_META, PRIORITY_ORDER, cx, formatDate, timeAgo } from '../lib/utils';
import { timingRows } from '../lib/taskTiming';
import { draftStorage, readDraft, removeDraft, useDraftKey, useDraftText, writeDraft } from '../lib/taskDrafts';
import type {Task, TaskAssignment, TaskAttachment, TaskComment, TaskPriority} from '../lib/types';

export interface TaskDraft {
  title?: string;
  description?: string;
  objective?: string;
  definitionOfDone?: string;
  notes?: string;
  department?: string;
  subteam?: string | null;
  stage?: string;
  priority?: TaskPriority;
  taskDate?: string;
  dueDate?: string | null;
  effortPoints?: Task['effortPoints'];
  sourceTemplateId?: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** `null` = create a new task; a task = open it. */
  task: Task | null;
  defaultDepartment: string;
  /** Column the "+" was pressed in, so a new card lands where it was asked for. */
  defaultStage: string | null;
  /** Optional brief supplied by a catalogue/template when creating. */
  prefill?: TaskDraft | null;
  /**
   * Column an existing card was dragged onto when the move needs something the
   * board cannot collect — a return reason or a final score. Aims the matching
   * panel below, subject to the caller's permission.
   */
  moveTo?: string | null;
  onSaved: (task: Task) => void;
  onDeleted: (id: string) => void;
}

export function TaskDialog({
  open,
  onClose,
  task,
  defaultDepartment,
  defaultStage,
  prefill = null,
  moveTo = null,
  onSaved,
  onDeleted,
}: Props) {
  const { user, can } = useAuth();
  const { t, lang } = useI18n();
  const { directory, reloadDirectory } = useWorkspace();
  const { push } = useToast();

  // Team moves and newly approved accounts must appear on the next assignment.
  useEffect(() => {
    if (open) void reloadDirectory().catch(() => {});
  }, [open, reloadDirectory]);

  const [editor, setEditor] = useState<Editor>(() => blankEditor(defaultDepartment));
  const [saving, setSaving] = useState(false);
  // `saving` disables the button only once React re-renders; a double click or
  // a second Enter lands before that. The ref refuses the second request now.
  const savingRef = useRef(false);
  const [error, setError] = useState('');
  const [draftRestored, setDraftRestored] = useState(false);

  const [live, setLive] = useState<Task | null>(task);
  const [attachments, setAttachments] = useState<TaskAttachment[] | null>(null);
  const [canAttach, setCanAttach] = useState(false);

  const {
    title,
    description,
    objective,
    definitionOfDone,
    notes,
    department,
    subteam,
    stage,
    priority,
    assigneeIds,
    creditShares,
    taskDate,
    dueDate,
    effortPoints,
    progress,
  } = editor.form;
  const update = useCallback(
    (patch: Partial<TaskForm> | ((form: TaskForm) => Partial<TaskForm>)) =>
      setEditor((current) => ({
        ...current,
        form: { ...current.form, ...(typeof patch === 'function' ? patch(current.form) : patch) },
      })),
    []
  );
  const setTitle = (value: string) => update({ title: value });
  const setDescription = (value: string) => update({ description: value });
  const setObjective = (value: string) => update({ objective: value });
  const setDefinitionOfDone = (value: string) => update({ definitionOfDone: value });
  const setNotes = (value: string) => update({ notes: value });
  const setSubteam = (value: string) => update({ subteam: value });
  const setPriority = (value: TaskPriority) => update({ priority: value });
  // A different set of people is a different split; it starts equal again.
  const setAssigneeIds = (next: (current: string[]) => string[]) =>
    update((form) => ({ assigneeIds: next(form.assigneeIds), creditShares: {} }));
  const setCreditShares = (value: Record<string, number>) => update({ creditShares: value });
  const setTaskDate = (value: string) => update({ taskDate: value });
  const setDueDate = (value: string) => update({ dueDate: value });
  const setEffortPoints = (value: string) => update({ effortPoints: value });
  const setProgress = (value: number) => update({ progress: value });

  // Which draft slot this opening writes to: the task itself, or — for a task
  // not created yet — the blank form or the template it started from.
  const newPersonalTraining = !task && canCreatePersonalTrainingTask(user, prefill?.department ?? defaultDepartment);
  const draftId = task ? task.id : newTaskDraftId(prefill);
  const formDraftKey = useDraftKey(draftId, 'form');
  const pendingFormDraft = useRef<{ key: string; payload: ReturnType<typeof formDraftPayload> } | null>(null);

  /**
   * The form is filled once per opening of a given task (or of a blank or
   * template form) — never again just because a new copy of the same task
   * arrived. Polling hands this dialog a fresh object every twenty seconds, and
   * re-filling on each one is what wiped whatever was being typed; fresher
   * copies are merged below instead.
   *
   * This runs during render, not in an effect. An effect runs after the paint,
   * so for one frame the dialog showed the previous task's form — and a key
   * pressed in that frame landed on the old title ("Old titleNew text").
   */
  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  const identity = open ? (task ? `task:${task.id}` : draftId) : null;
  if (identity !== initializedFor) {
    setInitializedFor(identity);
    if (identity) initialize();
  }

  function initialize() {
    setError('');
    setLive(task);

    if (task) {
      const server = taskToForm(task);
      // Whatever was typed and never saved last time comes back — but only
      // fields whose saved value has not moved since, and only fields this
      // person may still edit. A newer saved value always beats older unsent text.
      // An archived task is read-only, so nothing is restored into it — the
      // draft stays put in case the task is brought back.
      const archivedNow = Boolean(task.archivedAt);
      const stored = readDraft(draftStorage(), formDraftKey);
      const { form, restored } = restoreFormDraft(server, stored?.value, {
        canEditPlan: task.personalTraining
          ? !archivedNow && isAssignee(user, task) && ['assigned', 'working'].includes(taskState(task))
          : !archivedNow && can(PERMISSIONS.TASKS_ASSIGN),
        canEditWork:
          mayWriteTask(user, task) &&
          !archivedNow &&
          (can(PERMISSIONS.TASKS_EDIT_ANY) || task.createdBy === user?.id || isAssignee(user, task)),
      });
      setEditor({ draftId: task.id, form, base: server });
      setDraftRestored(restored.length > 0);
      return;
    }

    const draft = prefill;
    const nextDepartment = draft?.department ?? defaultDepartment ?? DEFAULT_DEPARTMENT;
    const nextEffort = draft?.effortPoints;
    const form: TaskForm = {
      title: draft?.title ?? '',
      description: draft?.description ?? '',
      objective: draft?.objective ?? '',
      definitionOfDone: draft?.definitionOfDone ?? '',
      notes: draft?.notes ?? '',
      department: nextDepartment,
      subteam: draft?.subteam ?? '',
      stage: draft?.stage ?? defaultStage ?? firstStage(nextDepartment),
      priority: draft?.priority ?? 'normal',
      assigneeIds: [],
      creditShares: {},
      taskDate: draft?.taskDate ?? new Date().toISOString().slice(0, 10),
      dueDate: draft?.dueDate ?? '',
      effortPoints: nextEffort ? String(nextEffort) : '',
      progress: 0,
    };
    // Nothing is sent anywhere until Add. What was typed into this same blank
    // form (or this same template) last time and never added comes back.
    const allowed = newPersonalTraining ? [nextDepartment] : (can(PERMISSIONS.TASKS_VIEW_ALL)
      ? DEPARTMENTS
      : DEPARTMENTS.filter((item) => item.id === (user?.department ?? DEFAULT_DEPARTMENT))
    ).map((item) => item.id);
    const stored = readDraft(draftStorage(), formDraftKey);
    const restoredDraft = restoreNewTaskDraft(form, stored?.value, { allowedDepartments: allowed });
    setEditor({ draftId, form: restoredDraft.form as TaskForm, base: form });
    setDraftRestored(restoredDraft.restored.length > 0);
  }

  // A fresher copy of the task that is open — the board's poll, or another
  // person's action. The workflow panels take it whole; the form takes it field
  // by field, leaving anything being edited exactly as typed.
  useEffect(() => {
    if (!open || !task || initializedFor !== `task:${task.id}`) return;
    setLive((previous) =>
      !previous || previous.id !== task.id || String(task.updatedAt) > String(previous.updatedAt)
        ? task
        : previous
    );
  }, [open, task, initializedFor]);

  useEffect(() => {
    if (!live) return;
    setEditor((current) =>
      current.draftId === live.id
        ? { draftId: live.id, ...mergeServerIntoForm(current, taskToForm(live)) }
        : current
    );
  }, [live]);

  /**
   * Unsaved edits are mirrored to a private draft, debounced, and written for
   * certain when the dialog closes — so a stray tap on the backdrop costs
   * nothing. The server is only written by Save.
   */
  const flushFormDraft = useCallback(() => {
    const pending = pendingFormDraft.current;
    pendingFormDraft.current = null;
    if (!pending) return;
    if (pending.payload) writeDraft(draftStorage(), pending.key, pending.payload);
    else removeDraft(draftStorage(), pending.key);
  }, []);

  useEffect(() => {
    // A draft for a task that has since been archived is left alone: nothing is
    // editable here, and it comes back if the task is restored.
    if (!open || !formDraftKey || editor.draftId !== draftId || task?.archivedAt) return;
    pendingFormDraft.current = { key: formDraftKey, payload: formDraftPayload(editor) };
    const timer = window.setTimeout(flushFormDraft, 400);
    return () => window.clearTimeout(timer);
  }, [editor, open, draftId, formDraftKey, flushFormDraft, task?.archivedAt]);

  useEffect(() => {
    if (!open) return;
    return () => flushFormDraft();
  }, [open, flushFormDraft]);

  const forgetFormDraft = () => {
    pendingFormDraft.current = null;
    removeDraft(draftStorage(), formDraftKey);
  };

  const discardFormDraft = () => {
    forgetFormDraft();
    setEditor((current) => ({ ...current, form: { ...current.base } }));
    setDraftRestored(false);
  };

  // Deliverables are the evidence the review is based on, so they load with the
  // task rather than behind a tab — a reviewer should never have to go looking.
  // Keyed on the id: a polled copy of the same task is not a reason to refetch.
  const taskId = task?.id ?? null;
  const taskArchived = Boolean(task?.archivedAt);
  useEffect(() => {
    if (!open || !taskId) {
      setAttachments(null);
      return;
    }
    setAttachments(null);
    api
      .get<{ attachments: TaskAttachment[]; canAttach: boolean }>(`/tasks/${taskId}/attachments`)
      .then((data) => {
        setAttachments(data.attachments);
        setCanAttach(data.canAttach);
      })
      .catch(() => setAttachments([]));
  }, [open, taskId, taskArchived]);

  // `live` can briefly hold the previously opened task until the effect above
  // runs; never let that one stand in for the task that was asked for.
  const current = task && live?.id === task.id ? live : task;
  const personalTraining = current?.personalTraining ?? (!current && canCreatePersonalTrainingTask(user, department));

  /**
   * Changing department mid-edit can't keep a stage id that doesn't exist over
   * there, so the stage moves to the closest equivalent instead of resetting.
   */
  const changeDepartment = (next: string) => {
    update((form) => ({
      stage: translateStage(form.department, form.stage, next),
      department: next,
      subteam: '',
      assigneeIds: [],
      creditShares: {},
    }));
  };

  const subteams = getSubteams(department);
  const availableDepartments = can(PERMISSIONS.TASKS_VIEW_ALL)
    ? DEPARTMENTS
    : DEPARTMENTS.filter((item) => item.id === (user?.department ?? DEFAULT_DEPARTMENT));
  const assignees = directory.filter(
    (person) =>
      person.department === department && (!subteam || !person.subteam || person.subteam === subteam)
  );

  /**
   * Marketing divides a shared task's KPI between its owners. `{}` in the form
   * means "equal"; anything else is a deliberate split, used only while it
   * still names exactly the people picked.
   */
  const splitActive = splitsCredit(department) && assigneeIds.length > 1;
  const splitMatches =
    Object.keys(creditShares).length === assigneeIds.length &&
    assigneeIds.every((id) => Number.isFinite(creditShares[id]));
  const effectiveShares: Record<string, number> = splitActive
    ? splitMatches
      ? creditShares
      : equalCreditShares(assigneeIds)
    : {};
  const splitTotal = assigneeIds.reduce((sum, id) => sum + (effectiveShares[id] ?? 0), 0);
  const splitDirty = !sameFieldValue(creditShares, editor.base.creditShares);

  // Archived work is a record, not work: readable, never editable. The server
  // refuses every write to it anyway; the form stops offering them.
  const archived = Boolean(current?.archivedAt);

  const editable = useMemo(() => {
    // A viewer works only on what they are named on; nothing else is theirs.
    if (current?.personalTraining) {
      return !current.archivedAt && isAssignee(user, current) && ['assigned', 'working'].includes(taskState(current));
    }
    if (current ? !mayWriteTask(user, current) : user?.role === 'viewer' && !personalTraining) return false;
    if (!current) return true;
    if (current.archivedAt) return false;
    if (can(PERMISSIONS.TASKS_EDIT_ANY)) return true;
    return current.createdBy === user?.id || isAssignee(user, current);
  }, [current, can, user, personalTraining]);

  // The brief and the plan are the commissioning side of the contract. Having
  // filed the task grants nothing here — only `tasks.assign` does.
  const planEditable = useMemo(
    () => !current || (current.personalTraining ? editable : !current.archivedAt && can(PERMISSIONS.TASKS_ASSIGN)),
    [current, can, editable]
  );

  // Clearing a task away is archiving, not deleting: the card leaves the board
  // and the record of it stays. Permanent deletion is an administrator's
  // retention decision and does not belong on this dialog at all.
  const archivable = Boolean(current) && !personalTraining && !archived && can(PERMISSIONS.TASKS_ARCHIVE);
  const restorable = archived && can(PERMISSIONS.TASKS_ARCHIVE);

  // Every server answer lands here. The merge effect above carries the new
  // stage (and anything else untouched) into the form.
  const applyTask = (updated: Task) => {
    setLive(updated);
    onSaved(updated);
  };

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (savingRef.current) return;
    if (!title.trim()) return setError(t('tasks.titleRequired'));
    if (planEditable && splitActive && splitDirty) {
      if (assigneeIds.some((id) => !Number.isInteger(effectiveShares[id]) || effectiveShares[id] < 1)) {
        return setError(t('tasks.split.invalid'));
      }
      if (splitTotal !== 100) return setError(t('tasks.split.total', { n: splitTotal }));
    }

    savingRef.current = true;
    setSaving(true);
    setError('');
    // The server splits the brief from the work, and so does this form: someone
    // who cannot re-plan the task sends back only what is theirs to move.
    //
    // Posting the whole form regardless would fail on nothing worse than a
    // rounding wobble — 350 minutes is shown as 5.8 hours and would come back as
    // 348 — and the assignee would be told the plan is not theirs to change when
    // all they touched was their own progress.
    const work = { notes: notes.trim(), progress };
    const payload = planEditable
      ? {
          ...work,
          title: title.trim(),
          description: description.trim(),
          objective: objective.trim(),
          definitionOfDone: definitionOfDone.trim(),
          department,
          subteam: subteam || null,
          stage,
          priority,
          assigneeIds: personalTraining && user ? [user.id] : assigneeIds,
          // Sent only when the split itself was edited. Left out, the server
          // keeps what it stores — or re-splits equally when the people
          // changed — so an ordinary save never touches a scored task's split.
          ...(splitActive && splitDirty ? { creditShares: effectiveShares } : {}),
          taskDate,
          dueDate: dueDate || null,
          effortPoints: effortPoints ? Number(effortPoints) : null,
          ...(!current && prefill?.sourceTemplateId
            ? { sourceTemplateId: prefill.sourceTemplateId }
            : {}),
        }
      : work;

    try {
      const result = current
        ? await api.patch<{ task: Task }>(`/tasks/${current.id}`, payload)
        : await api.post<{ task: Task }>('/tasks', payload);
      if (current) {
        // Saved, so there is nothing left to protect. The form is filled from the
        // server's answer the next time the task opens.
        forgetFormDraft();
        setEditor((state) => ({ ...state, base: { ...state.form } }));
        applyTask(result.task);
      } else {
        // Created: the draft has done its job.
        forgetFormDraft();
        onSaved(result.task);
      }
      push(current ? t('tasks.updated') : t('tasks.added'));
      onClose();
    } catch (err) {
      setError(errorMessage(err, lang));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const restore = async () => {
    if (!current) return;
    try {
      const { task: updated } = await api.post<{ task: Task }>(`/tasks/${current.id}/restore`, {});
      applyTask(updated);
      push(t('tasks.restored'));
    } catch (err) {
      push(errorMessage(err, lang), 'bad');
    }
  };

  const archive = async () => {
    if (!current) return;
    if (!window.confirm(t('tasks.confirmArchive', { title: current.title }))) return;
    try {
      await api.post(`/tasks/${current.id}/archive`, {});
      // The board only carries live work, so the card goes — but unlike the old
      // delete this is reversible, and the toast says so.
      onDeleted(current.id);
      push(t('tasks.archived'));
      onClose();
    } catch (err) {
      push(errorMessage(err, lang), 'bad');
    }
  };

  const properties = (
    <div className="grid gap-3.5">
      {/* Several people can share one task, so this is a list of toggles
          rather than a dropdown: a <select multiple> hides how many are picked
          behind a scrollbar, and "who is on this" is the question the field
          exists to answer at a glance. */}
      {personalTraining ? (
        <Field label={t('tasks.assignees')}>
          <p className="text-[13px] text-ink">
            {current ? directory.find((person) => person.id === assigneeIds[0])?.name ?? current.ownerName ?? '—' : user?.name}
          </p>
        </Field>
      ) : <Field
        label={t('tasks.assignees')}
        hint={
          assigneeIds.length > 1
            ? t(splitsCredit(department) ? 'tasks.sharedSplitHint' : 'tasks.sharedHint')
            : undefined
        }
      >
        <div className="grid max-h-52 gap-1 overflow-y-auto rounded-xl border border-surface-line p-1.5">
          {assignees.length === 0 && (
            <p className="px-2 py-1.5 text-[12.5px] text-ink-faint">{t('tasks.noAssignees')}</p>
          )}
          {assignees.map((person) => {
            const picked = assigneeIds.includes(person.id);
            return (
              <label
                key={person.id}
                className={cx(
                  'flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] transition-colors',
                  picked ? 'bg-brand-50 font-semibold text-ink' : 'text-ink-muted hover:bg-surface-sunken',
                  !planEditable && 'pointer-events-none opacity-60'
                )}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={picked}
                  disabled={!planEditable}
                  onChange={() =>
                    setAssigneeIds((list) =>
                      picked ? list.filter((id) => id !== person.id) : [...list, person.id]
                    )
                  }
                />
                <span
                  className={cx(
                    'grid h-4 w-4 shrink-0 place-items-center rounded border-2 transition-colors',
                    picked ? 'border-brand-500 bg-brand-500 text-white' : 'border-surface-line'
                  )}
                >
                  {picked && <Check size={11} strokeWidth={3.5} />}
                </span>
                <Avatar name={person.name} color={person.avatarColor} size={20} />
                {person.name}
              </label>
            );
          })}
        </div>
      </Field>}

      {splitActive && (
        <CreditSplitEditor
          people={assigneeIds.map((id) => {
            const person = directory.find((item) => item.id === id);
            return { id, name: person?.name ?? '—', avatarColor: person?.avatarColor ?? '#A3A3A3' };
          })}
          shares={effectiveShares}
          total={splitTotal}
          locked={Boolean(current && Number.isFinite(current.score))}
          legacy={Boolean(current && !current.creditShares && !splitDirty)}
          disabled={!planEditable}
          onChange={setCreditShares}
          onEqual={() => setCreditShares(equalCreditShares(assigneeIds))}
        />
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label={t('tasks.taskDate')}>
          <input
            type="date"
            className="field ltr text-start"
            value={taskDate}
            onChange={(event) => setTaskDate(event.target.value)}
            disabled={!planEditable}
            required
          />
        </Field>
        <Field label={t('tasks.dueDate')}>
          <input
            type="date"
            className="field ltr text-start"
            value={dueDate}
            onChange={(event) => setDueDate(event.target.value)}
            disabled={!planEditable}
          />
        </Field>
      </div>

      {/* Priority pairs with effort points, and effort points are now the only
          size estimate. Asking for hours as well was two units for one
          judgement, and the two had to survive a round-trip through the form or
          an ordinary save came back as a rejected plan change. */}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('tasks.priority')}>
          <select
            className="field"
            value={priority}
            onChange={(event) => setPriority(event.target.value as TaskPriority)}
            disabled={!planEditable}
          >
            {PRIORITY_ORDER.map((key) => (
              <option key={key} value={key}>
                {t(PRIORITY_META[key].key)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('tasks.effortPoints')}>
          <select
            className="field"
            value={effortPoints}
            onChange={(event) => setEffortPoints(event.target.value)}
            disabled={!planEditable}
          >
            <option value="">—</option>
            {[1, 2, 3, 5, 8, 13].map((points) => (
              <option key={points} value={points}>
                {points}
              </option>
            ))}
          </select>
        </Field>
      </div>

      {current && (
        <Field label={t('tasks.progress')} hint={`${progress}%`}>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={progress}
            onChange={(event) => setProgress(Number(event.target.value))}
            disabled={!editable}
            className="ltr h-2 w-full cursor-pointer appearance-none rounded-full bg-surface-sunken accent-brand-500"
          />
        </Field>
      )}

      <Field label={t('tasks.department')} hint={current ? undefined : t('tasks.departmentHint')}>
        <select
          className="field"
          value={department}
          onChange={(event) => changeDepartment(event.target.value)}
          disabled={!planEditable || newPersonalTraining || Boolean(current?.personalTraining)}
        >
          {availableDepartments.map((d) => (
            <option key={d.id} value={d.id}>
              {lang === 'en' ? d.en : d.ar}
            </option>
          ))}
        </select>
      </Field>

      {subteams.length > 0 && (
        <Field label={t('tasks.subteam')}>
          <select
            className="field"
            value={subteam}
            onChange={(event) => {
              setSubteam(event.target.value);
              setAssigneeIds(() => []);
            }}
            disabled={!planEditable}
          >
            <option value="">— {t('tasks.noSubteam')} —</option>
            {subteams.map((team: { id: string; ar: string; en: string }) => (
              <option key={team.id} value={team.id}>
                {lang === 'en' ? team.en : team.ar}
              </option>
            ))}
          </select>
        </Field>
      )}

      {/* No stage picker. The stage is the result of an action — start it, hand
          it in, review it — and the tracker above already says where the task
          is. For the person doing the work the dropdown listed exactly one
          option, which is a field that can only ever say what you already know. */}
    </div>
  );

  const draftBanner = (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3.5 py-2.5 text-[12.5px] font-semibold text-brand-700"
    >
      <span>{t(current ? 'drafts.formRestored' : 'drafts.newRestored')}</span>
      <button type="button" onClick={discardFormDraft} className="btn-quiet btn-sm !min-h-8">
        {t('drafts.discard')}
      </button>
    </div>
  );

  const errorBox = error ? (
    <p
      role="alert"
      className="rounded-xl bg-status-badBg px-3 py-2 text-[13px] font-semibold text-status-bad"
    >
      {error}
    </p>
  ) : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={current ? 'xl' : 'md'}
      title={current ? t('tasks.detail') : t('tasks.new')}
      footer={
        <>
          {archivable && (
            <button type="button" onClick={archive} className="btn-danger btn-sm me-auto">
              <Archive size={15} />
              {t('tasks.archive')}
            </button>
          )}
          {restorable && (
            <button type="button" onClick={restore} className="btn-ghost btn-sm me-auto">
              <ArchiveRestore size={15} />
              {t('tasks.restore')}
            </button>
          )}
          <button type="button" onClick={onClose} className="btn-ghost btn-sm">
            {editable ? t('common.cancel') : t('common.close')}
          </button>
          {editable && (
            <button
              type={current ? 'button' : 'submit'}
              form={current ? undefined : 'task-form'}
              onClick={current ? () => submit() : undefined}
              className="btn-primary btn-sm"
              disabled={saving}
            >
              {saving && <Spinner size={15} />}
              {current ? t('common.save') : t('common.add')}
            </button>
          )}
        </>
      }
    >
      {current ? (
        // `min-w-0` throughout: a grid track sizes to its widest child by
        // default, and one wide row would push the whole dialog sideways.
        <div className="grid min-w-0 gap-5">
          {/* The title is what the task *asks for*, so it belongs to the brief
              and not to whoever is carrying it — same rule the server applies
              through `PLAN_FIELDS`. */}
          <TaskHeading
            task={current}
            title={title}
            editable={planEditable}
            onTitle={setTitle}
          />

          {draftRestored && draftBanner}

          <div className="min-w-0 rounded-2xl border border-surface-line bg-surface-sunken/40 p-3 sm:p-4">
            <WorkflowTracker task={current} />
            {archived ? (
              <p className="mt-4 flex items-center gap-2 rounded-xl bg-surface-sunken px-3.5 py-3 text-[12.5px] font-semibold text-ink-muted">
                <Archive size={15} />
                {t('tasks.archivedReadOnly')}
              </p>
            ) : (
            <div className="mt-4">
              <WorkflowActions
                task={current}
                attachmentCount={attachments?.length ?? current.attachmentCount ?? 0}
                onChanged={applyTask}
              />
              <ResetToPendingAction task={current} onChanged={applyTask} />
              <MoveStageAction task={current} onChanged={applyTask} initialStage={moveTo} />
            </div>
            )}
          </div>

          <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
            <div className="grid min-w-0 gap-5">
              <Field label={t('tasks.descField')}>
                <textarea
                  className="field min-h-[92px] resize-y"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder={t('tasks.descPlaceholder')}
                  disabled={!planEditable}
                />
              </Field>

              <Field label={t('tasks.objective')}>
                <textarea
                  className="field min-h-[72px] resize-y"
                  value={objective}
                  onChange={(event) => setObjective(event.target.value)}
                  placeholder={t('tasks.objectivePlaceholder')}
                  disabled={!planEditable}
                />
              </Field>

              <Field label={t('tasks.definitionOfDone')}>
                <textarea
                  className="field min-h-[72px] resize-y"
                  value={definitionOfDone}
                  onChange={(event) => setDefinitionOfDone(event.target.value)}
                  placeholder={t('tasks.definitionOfDonePlaceholder')}
                  disabled={!planEditable}
                />
              </Field>

              <Field label={t('tasks.notes')}>
                <textarea
                  className="field min-h-[64px] resize-y"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder={t('tasks.notesPlaceholder')}
                  disabled={!editable}
                />
              </Field>

              {stateOf(current) === 'submitted' && <SubmissionSummary task={current} />}

              <Deliverables
                task={current}
                attachments={attachments}
                canAttach={canAttach}
                onChanged={(list) => {
                  setAttachments(list);
                  setLive((value) =>
                    value ? { ...value, attachmentCount: list.length } : value
                  );
                  // The server recounts on every upload and removal. Taking its
                  // copy back keeps the board's count in step, and a poll that
                  // was already in flight cannot put the old number back.
                  api
                    .get<{ task: Task }>(`/tasks/${current.id}`)
                    .then(({ task: fresh }) => applyTask(fresh))
                    .catch(() => {});
                }}
              />

              {errorBox}
            </div>

            <aside className="grid gap-5 lg:border-s lg:border-surface-line lg:ps-5">
              <div>
                <h3 className="mb-3 text-[13px] font-bold text-ink">{t('flow.properties')}</h3>
                {properties}
              </div>
              <Timeline task={current} />
            </aside>
          </div>

          <Comments taskId={current.id} readOnly={archived || !mayWriteTask(user, current)} />
        </div>
      ) : (
        <form id="task-form" onSubmit={submit} className="grid gap-3.5">
          {draftRestored ? draftBanner : (
            <p className="rounded-xl bg-brand-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-brand-700">
              {t(personalTraining ? 'tasks.personalTrainingHint' : 'tasks.newHint')}
            </p>
          )}

          <Field label={t('tasks.titleField')} required>
            <input
              className="field"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('tasks.titlePlaceholder')}
              autoFocus
              required
            />
          </Field>

          <Field label={t('tasks.descField')}>
            <textarea
              className="field min-h-[92px] resize-y"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('tasks.descPlaceholder')}
            />
          </Field>

          <Field label={t('tasks.objective')}>
            <textarea
              className="field min-h-[72px] resize-y"
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
              placeholder={t('tasks.objectivePlaceholder')}
            />
          </Field>

          <Field label={t('tasks.definitionOfDone')}>
            <textarea
              className="field min-h-[72px] resize-y"
              value={definitionOfDone}
              onChange={(event) => setDefinitionOfDone(event.target.value)}
              placeholder={t('tasks.definitionOfDonePlaceholder')}
            />
          </Field>

          {properties}

          <Field label={t('tasks.notes')}>
            <textarea
              className="field min-h-[64px] resize-y"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder={t('tasks.notesPlaceholder')}
            />
          </Field>

          {errorBox}
        </form>
      )}
    </Modal>
  );
}

/* ── form state ──────────────────────────────────────────────────── */

interface TaskForm {
  title: string;
  description: string;
  objective: string;
  definitionOfDone: string;
  notes: string;
  department: string;
  subteam: string;
  stage: string;
  priority: TaskPriority;
  assigneeIds: string[];
  /** Percent of the KPI per assignee; `{}` means split equally. */
  creditShares: Record<string, number>;
  taskDate: string;
  dueDate: string;
  effortPoints: string;
  progress: number;
}

/** What is on screen, what it started from, and which draft slot it belongs to. */
interface Editor {
  draftId: string | null;
  form: TaskForm;
  base: TaskForm;
}

function taskToForm(task: Task): TaskForm {
  const form = formFromTask(task) as TaskForm;
  // A row with no business date is given today's, as the form always has.
  return { ...form, taskDate: form.taskDate || new Date().toISOString().slice(0, 10) };
}

function blankEditor(department: string): Editor {
  const form: TaskForm = {
    title: '',
    description: '',
    objective: '',
    definitionOfDone: '',
    notes: '',
    department: department || DEFAULT_DEPARTMENT,
    subteam: '',
    stage: '',
    priority: 'normal',
    assigneeIds: [],
    creditShares: {},
    taskDate: '',
    dueDate: '',
    effortPoints: '',
    progress: 0,
  };
  return { draftId: null, form, base: form };
}

/* ── KPI split ───────────────────────────────────────────────────── */

/**
 * Who gets how much of this task's KPI. One row per person: a whole-percent
 * box and a bar, so 70/30 reads at a glance and a total that is not 100 is
 * visible before Save is pressed rather than after the server refuses it.
 */
function CreditSplitEditor({
  people,
  shares,
  total,
  locked,
  legacy,
  disabled,
  onChange,
  onEqual,
}: {
  people: { id: string; name: string; avatarColor: string }[];
  shares: Record<string, number>;
  total: number;
  locked: boolean;
  legacy: boolean;
  disabled: boolean;
  onChange: (shares: Record<string, number>) => void;
  onEqual: () => void;
}) {
  const { t } = useI18n();
  const readOnly = disabled || locked;
  const balanced = total === 100;
  return (
    <section className="rounded-xl border border-surface-line bg-surface-sunken/40 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-[13px] font-semibold text-ink">{t('tasks.split.title')}</h4>
        {!readOnly && (
          <button
            type="button"
            className="text-[12px] font-semibold text-brand-600 hover:text-brand-700"
            onClick={onEqual}
          >
            {t('tasks.split.equal')}
          </button>
        )}
      </div>
      <div className="grid gap-2">
        {people.map((person) => {
          const share = shares[person.id] ?? 0;
          return (
            <div key={person.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-2">
              <Avatar name={person.name} color={person.avatarColor} size={20} />
              <div className="min-w-0">
                <p className="truncate text-[12.5px] text-ink">{person.name}</p>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-line">
                  <div
                    className={cx('h-full rounded-full transition-[width]', balanced ? 'bg-brand-500' : 'bg-status-warn')}
                    style={{ width: `${Math.min(100, Math.max(0, share))}%` }}
                  />
                </div>
              </div>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={99}
                  step={1}
                  className="field ltr w-16 py-1 text-center text-[13px]"
                  aria-label={t('tasks.split.shareOf', { name: person.name })}
                  value={Number.isFinite(share) ? share : ''}
                  disabled={readOnly}
                  onChange={(event) => {
                    const raw = event.target.value;
                    const value = raw === '' ? 0 : Math.round(Number(raw));
                    onChange({ ...shares, [person.id]: Number.isFinite(value) ? value : 0 });
                  }}
                />
                <span className="text-[12px] text-ink-faint">%</span>
              </div>
            </div>
          );
        })}
      </div>
      <p
        className={cx(
          'mt-2 text-[12px]',
          balanced ? 'text-ink-faint' : 'font-semibold text-status-bad'
        )}
      >
        {locked
          ? t('tasks.split.locked')
          : legacy
            ? t('tasks.split.legacy')
            : balanced
              ? t('tasks.split.explain')
              : t('tasks.split.total', { n: total })}
      </p>
    </section>
  );
}

/* ── heading ─────────────────────────────────────────────────────── */

function TaskHeading({
  task,
  title,
  editable,
  onTitle,
}: {
  task: Task;
  title: string;
  editable: boolean;
  onTitle: (value: string) => void;
}) {
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const department = getDepartment(task.department ?? DEFAULT_DEPARTMENT);
  const priority = PRIORITY_META[task.priority];

  return (
    <header>
      <input
        value={title}
        onChange={(event) => onTitle(event.target.value)}
        disabled={!editable}
        aria-label={t('tasks.titleField')}
        className={cx(
          'w-full rounded-lg border border-transparent bg-transparent px-1.5 py-1',
          'text-[18px] font-extrabold leading-snug text-ink sm:text-[21px]',
          'transition-colors focus:border-surface-line focus:bg-white focus:outline-none',
          editable && 'hover:border-surface-line'
        )}
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-1.5">
        {task.reference && (
          <span className="chip ltr bg-surface-sunken font-mono text-ink-muted">
            {task.reference}
          </span>
        )}
        <span
          className="chip"
          style={{ background: `${department.color}18`, color: department.color }}
        >
          <span className="h-2 w-2 rounded-full" style={{ background: department.color }} />
          {lang === 'en' ? department.en : department.ar}
        </span>
        <StateBadge task={task} forReviewer={isReviewer(user, task) && !isDoer(user, task)} />
        {task.priority !== 'normal' && (
          <span className={cx('chip', priority.className)}>{t(priority.key)}</span>
        )}
        {task.reworkCount > 0 && (
          <span className="chip bg-surface-sunken text-ink-muted">
            {returnedLabel(task.reworkCount, t)}
          </span>
        )}
        {task.score !== null && task.score !== undefined && <ScoreChip score={task.score} size="sm" />}
      </div>
    </header>
  );
}

/* ── timeline ────────────────────────────────────────────────────── */

/** Dates, in the order they happened. The audit trail a manager asks for. */
function Timeline({ task }: { task: Task }) {
  const { t, lang } = useI18n();
  const { userById } = useWorkspace();
  const assignments = assignmentRows(task);

  const rows = [
    { key: 'flow.createdOn' as const, at: task.createdAt, who: task.createdBy },
    { key: 'assignment.assignedOn' as const, at: task.assignedAt, who: task.assignedBy },
    // One row per partner: on shared work "accepted" happened several times,
    // on different days, by different people.
    ...assignments.flatMap((row: TaskAssignment) => [
      { key: 'assignment.acceptedOn' as const, at: row.acceptedAt, who: row.userId },
      { key: 'assignment.declinedOn' as const, at: row.declinedAt, who: row.userId },
    ]),
    // A start the hand-in invented is not an event that happened, so it is not
    // given a line in a list of things that happened.
    {
      key: 'flow.startedOn' as const,
      at: task.startedAtInferred ? null : task.startedAt,
      who: assigneesOf(task)[0] ?? null,
    },
    { key: 'flow.submittedOn' as const, at: task.submittedAt, who: task.submittedBy },
    { key: 'flow.reviewedOn' as const, at: task.reviewedAt, who: task.reviewedBy },
  ].filter((row) => row.at);

  return (
    <div>
      <h3 className="mb-2.5 text-[13px] font-bold text-ink">{t('flow.timeline')}</h3>
      <ul className="grid gap-2">
        {rows.map((row) => {
          const person = userById(row.who);
          return (
            <li key={row.key} className="flex items-baseline justify-between gap-2 text-[12px]">
              <span className="font-semibold text-ink-muted">{t(row.key)}</span>
              <span className="text-end text-ink-faint">
                <span className="block">{formatDate(row.at, lang)}</span>
                {person && <span className="block text-[11px]">{person.name}</span>}
              </span>
            </li>
          );
        })}
        {task.dueDate && (
          <li className="flex items-baseline justify-between gap-2 border-t border-surface-line pt-2 text-[12px]">
            <span className="inline-flex items-center gap-1 font-semibold text-ink-muted">
              <CalendarClock size={13} />
              {t('tasks.dueDate')}
            </span>
            <span className="text-ink-faint">{formatDate(task.dueDate, lang)}</span>
          </li>
        )}
      </ul>
      <Durations task={task} />
    </div>
  );
}

/**
 * The same history read as durations rather than dates — where the days went,
 * and against what. The board can only carry one of these numbers; this is
 * where "why did this take three weeks" gets an itemised answer, including the
 * part of it that was nobody on this task's fault.
 */
function Durations({ task }: { task: Task }) {
  const { t, lang } = useI18n();
  const rows = timingRows(task, t, lang);
  if (!rows.length) return null;

  return (
    <div className="mt-4 border-t border-surface-line pt-3">
      <h3 className="mb-2.5 flex items-center gap-1.5 text-[13px] font-bold text-ink">
        <Hourglass size={14} className="text-brand-500" />
        {t('timing.heading')}
      </h3>
      <ul className="grid gap-2">
        {rows.map((row) => (
          <li key={row.key} className="flex items-baseline justify-between gap-2 text-[12px]">
            <span className="font-semibold text-ink-muted">{row.label}</span>
            <span className={cx('text-end font-semibold', row.tone ? DUE_TONE_CLASS[row.tone] : 'text-ink')}>
              {row.value}
              {row.live && (
                <span className="ms-1 font-normal text-ink-faint">{t('timing.stillRunning')}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── Comments ────────────────────────────────────────────────────── */

/** Must match the server's limit in `POST /tasks/:id/comments`. */
const MAX_COMMENT_LENGTH = 5000;

function Comments({ taskId, readOnly = false }: { taskId: string; readOnly?: boolean }) {
  const { userById } = useWorkspace();
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const { push } = useToast();
  const [comments, setComments] = useState<TaskComment[] | null>(null);
  // An unsent comment is its author's alone, and it outlives a closed dialog.
  // It is forgotten only once the server has stored the comment.
  const { text: body, setText: setBody, clear, restored } = useDraftText({
    taskId,
    purpose: 'comment',
  });
  const [sending, setSending] = useState(false);
  // Enter can fire twice before `sending` — or the cleared box — re-renders,
  // and that second press still sees the old text. Refs answer immediately: one
  // request at a time, and never the text that was just sent until the person
  // types again.
  const inFlight = useRef(false);
  const justSent = useRef<string | null>(null);

  useEffect(() => {
    setComments(null);
    api
      .get<{ comments: TaskComment[] }>(`/tasks/${taskId}/comments`)
      .then((data) => setComments(data.comments))
      .catch(() => setComments([]));
  }, [taskId]);

  const send = async (event?: React.SyntheticEvent) => {
    event?.preventDefault();
    const text = body.trim();
    if (!text || inFlight.current || text === justSent.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const { comment } = await api.post<{ comment: TaskComment }>(`/tasks/${taskId}/comments`, {
        body: text,
      });
      // Appended from the server's own record — its id, author and time — and
      // never twice, whatever order a reload and this answer arrive in.
      setComments((list) =>
        [...(list ?? []).filter((item) => item.id !== comment.id), comment].sort((a, b) =>
          a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0
        )
      );
      justSent.current = text;
      clear();
    } catch (err) {
      // The text stays in the box and in the draft, ready to try again.
      push(errorMessage(err, lang), 'bad');
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <section className="border-t border-surface-line pt-4">
      <h3 className="mb-3 flex items-center gap-2 text-[13px] font-bold text-ink">
        <MessageSquare size={15} className="text-brand-500" />
        {t('tasks.comments')}
        {comments && comments.length > 0 && (
          <span className="rounded-full bg-surface-sunken px-2 text-[11px] text-ink-muted">
            {comments.length}
          </span>
        )}
      </h3>

      {comments === null ? (
        <div className="skeleton h-14" />
      ) : comments.length === 0 ? (
        <p className="text-[12.5px] text-ink-faint">{t('tasks.noComments')}</p>
      ) : (
        <ul className="grid gap-3">
          {comments.map((comment) => {
            const author = userById(comment.userId);
            const mine = comment.userId === user?.id;
            return (
              <li key={comment.id} className="flex gap-2.5">
                <Avatar name={author?.name ?? '?'} color={author?.avatarColor} size={30} className="mt-0.5" />
                <div
                  className={cx(
                    'min-w-0 flex-1 rounded-xl px-3 py-2',
                    mine ? 'bg-brand-50' : 'bg-surface-sunken'
                  )}
                >
                  <p className="flex items-baseline gap-2 text-[12px]">
                    <span className="font-bold text-ink">{author?.name ?? t('common.removedUser')}</span>
                    <span className="text-ink-faint">{timeAgo(comment.createdAt, t)}</span>
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
                    {comment.body}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!readOnly && <form onSubmit={send} className="mt-3 flex items-end gap-2">
        <textarea
          value={body}
          onChange={(event) => {
            justSent.current = null;
            setBody(event.target.value);
          }}
          onKeyDown={(event) => {
            // Enter sends; Shift+Enter for a new line — the messaging default.
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          rows={1}
          maxLength={MAX_COMMENT_LENGTH}
          placeholder={t('tasks.commentPlaceholder')}
          className="field max-h-28 min-h-[44px] flex-1 resize-y py-3"
        />
        <button type="submit" className="btn-primary !min-h-[44px] px-3.5" disabled={sending || !body.trim()}>
          {sending ? <Spinner size={16} /> : <Send size={16} />}
        </button>
      </form>}
      {!readOnly && restored && (
        <p role="status" className="mt-1.5 text-[11.5px] font-semibold text-brand-600">
          {t('drafts.restored')}
        </p>
      )}
    </section>
  );
}

/** Compact task summary — used by the board card and the app-tagged lists. */
export function TaskMeta({ task }: { task: Task }) {
  const { appById, appTone, userById } = useWorkspace();
  const { lang } = useI18n();
  const app = appById(task.appId);
  const owners = assigneesOf(task).map(userById).filter(Boolean) as { name: string; avatarColor: string }[];

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-faint">
      {owners.length > 0 ? (
        <span className="inline-flex items-center gap-1">
          {/* Overlapped avatars, then one first name — three full names would
              be the whole card. */}
          <span className="flex -space-x-1.5 rtl:space-x-reverse">
            {owners.slice(0, 3).map((person) => (
              <Avatar key={person.name} name={person.name} color={person.avatarColor} size={16} />
            ))}
          </span>
          {owners.length === 1
            ? owners[0].name.split(/\s+/)[0]
            : `${owners[0].name.split(/\s+/)[0]} +${owners.length - 1}`}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1">
          <UserRound size={12} />
        </span>
      )}
      {app && (
        <span className="inline-flex items-center gap-1">
          <ModuleIcon name={app.icon} tone={appTone(app.id)} size={12} variant="plain" />
          {lang === 'en' && app.nameEn ? app.nameEn : app.nameAr}
        </span>
      )}
    </div>
  );
}

// Re-exported so the board can colour cards by department without a second import.
export { getDepartment };

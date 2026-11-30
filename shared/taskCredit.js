/**
 * Credit split on shared tasks — who gets how much of one task's KPI.
 *
 * Before this, a task with two owners landed on both records whole: same
 * score, same effort points, as if each had done the entire job. Marketing
 * asked for the opposite rule. A task is one unit of work worth 100%, and the
 * people sharing it divide that 100% between them — 50/50 by default, or
 * whatever the manager filing it decides (70/30 when one of them carries most
 * of it).
 *
 * The rules, in the order they matter:
 *
 *  1. Only departments listed in `CREDIT_SPLIT_DEPARTMENTS` split. Elsewhere a
 *     shared task still credits every owner in full, exactly as before.
 *  2. A split task always stores its shares (`task.creditShares`, whole
 *     percents keyed by user id). The number is decided once, by whoever plans
 *     the task, and read back — never re-derived from today's assignee list,
 *     so a report on last month cannot drift.
 *  3. Shares cover exactly the task's owners, each at least 1%, together 100%.
 *     Nobody is on a split task for 0%, and no task is worth more than itself.
 *  4. Changing the owners without naming new shares re-splits equally. Keeping
 *     a 70/30 split after the 70 person left would hand the newcomer a number
 *     nobody chose.
 *  5. Once the task carries a score the split is locked. Moving credit after
 *     the verdict would rewrite a KPI that has already been reported; sending
 *     the task back for rework clears the score and unlocks it again.
 *  6. Tasks filed before the split existed carry no shares and keep crediting
 *     every owner in full. History is not re-graded.
 *
 * What a share scales is the *credit* — the task's weight in that person's
 * average score, its effort points, its estimated time and the points it
 * earned. It never scales the score itself: a 90 on a task done together is a
 * 90 for both, not a 45, because halving the grade would punish people for
 * collaborating. Counts (tasks, completed, overdue) are about participation
 * and stay whole.
 */

export const CREDIT_SPLIT_DEPARTMENTS = ['marketing'];

export const MIN_CREDIT_SHARE = 1;

export function splitsCredit(department) {
  return CREDIT_SPLIT_DEPARTMENTS.includes(department);
}

/**
 * 100 divided as evenly as whole percents allow. The remainder goes to the
 * first owners in the order they were picked, so three people read 34/33/33.
 * @param {string[]} ids
 * @returns {Record<string, number>}
 */
export function equalCreditShares(ids) {
  const owners = [...new Set(ids ?? [])];
  if (!owners.length) return {};
  const base = Math.floor(100 / owners.length);
  let remainder = 100 - base * owners.length;
  const shares = {};
  for (const id of owners) {
    shares[id] = base + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
  }
  return shares;
}

/**
 * Validate a submitted split against the people actually on the task.
 * @param {unknown} input
 * @param {string[]} assigneeIds
 * @returns {{ value: Record<string, number> } | { error: string }}
 */
export function parseCreditShares(input, assigneeIds) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'invalid_credit_shares' };
  }
  const owners = new Set(assigneeIds);
  const keys = Object.keys(input);
  if (keys.length !== owners.size || keys.some((id) => !owners.has(id))) {
    return { error: 'credit_shares_owner_mismatch' };
  }
  const value = {};
  let total = 0;
  for (const id of assigneeIds) {
    const share = Number(input[id]);
    if (!Number.isInteger(share) || share < MIN_CREDIT_SHARE || share > 100) {
      return { error: 'invalid_credit_share' };
    }
    value[id] = share;
    total += share;
  }
  if (total !== 100) return { error: 'credit_shares_total' };
  return { value };
}

/** Same split, regardless of key order. */
export function sameCreditShares(a, b) {
  const left = a && typeof a === 'object' ? a : null;
  const right = b && typeof b === 'object' ? b : null;
  if (!left || !right) return !left && !right;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Number(left[key]) === Number(right[key]));
}

/**
 * The shares a task should carry after a write.
 *
 * `requested` is what the caller sent (`undefined` when they did not mention
 * it). `current` is what the task holds today, and `currentAssignees` who it
 * holds it for — kept when the people did not change and nothing new was asked.
 * @returns {{ value: Record<string, number> | null } | { error: string }}
 */
export function resolveCreditShares({
  department,
  assigneeIds,
  requested,
  current = null,
  currentAssignees = null,
}) {
  const owners = [...new Set(assigneeIds ?? [])];
  if (!splitsCredit(department) || owners.length < 2) {
    // Asking a non-splitting task to split is a caller who believes credit was
    // divided when it was not, so it is refused rather than dropped.
    if (requested !== undefined && requested !== null && owners.length >= 2) {
      return { error: 'credit_split_unsupported' };
    }
    return { value: null };
  }
  if (requested !== undefined && requested !== null) {
    return parseCreditShares(requested, owners);
  }
  const samePeople =
    Array.isArray(currentAssignees) &&
    currentAssignees.length === owners.length &&
    owners.every((id) => currentAssignees.includes(id));
  if (samePeople && current && parseCreditShares(current, owners).value) {
    return { value: { ...current } };
  }
  return { value: equalCreditShares(owners) };
}

/**
 * The fraction of `task` credited to `userId`: 0 for a non-owner, the stored
 * share on a split task, and 1 — the whole task — everywhere else.
 * @returns {number}
 */
export function creditShareOf(task, userId) {
  const owners = Array.isArray(task?.assigneeIds)
    ? task.assigneeIds
    : task?.assigneeId
      ? [task.assigneeId]
      : [];
  if (!owners.includes(userId)) return 0;
  const shares = task?.creditShares;
  if (shares && typeof shares === 'object' && Number.isFinite(Number(shares[userId]))) {
    return Number(shares[userId]) / 100;
  }
  return 1;
}

/** Whether this task divides its credit between more than one person. */
export function isCreditSplit(task) {
  return Boolean(
    task?.creditShares &&
      typeof task.creditShares === 'object' &&
      Object.keys(task.creditShares).length > 1
  );
}

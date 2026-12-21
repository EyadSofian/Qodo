/**
 * The yearly training plan — persistence. One document per organization and
 * year in `trainingPlans`; publishing again replaces that year's plan and bumps
 * its revision. A proposal only: nothing here writes to Odoo. The changes people
 * ask Mosaed for live in the plan's `draft`; ./planner recomputes the year from
 * it and from what Odoo holds now.
 */

import { getStore } from '../store.js';
import { organizationOf } from '../../shared/organization.js';
import { validatePlan } from '../../shared/trainingPlan.js';
import { applyChange } from './planner/edits.js';
import { Planner, emptyDraft } from './planner/engine.js';
import { buildPlan } from './planner/page.js';
import { snapshot } from './planner/source.js';

export const PLAN_COLLECTION = 'trainingPlans';

const view = (doc, years) => ({
  plan: doc?.plan ?? null,
  revision: doc?.revision ?? 0,
  updatedAt: doc?.updatedAt ?? null,
  updatedBy: doc?.updatedBy ?? null,
  years,
});

async function plansOf(organizationId) {
  const all = await (await getStore()).all(PLAN_COLLECTION);
  return all.filter((doc) => doc.organizationId === organizationId).sort((a, b) => b.year - a.year);
}

/** The asked year, or the latest one published. `plan` is null when there is none. */
export async function readPlan(user, year) {
  const docs = await plansOf(organizationOf(user));
  const wanted = year === undefined || year === '' ? docs[0] : docs.find((doc) => doc.year === Number(year));
  return view(wanted, docs.map((doc) => doc.year));
}

let chain = Promise.resolve();

/** `undo` is the drafts to go back to; publishing a file starts that afresh. */
export function publishPlan(user, body, { undo = [] } = {}) {
  const plan = validatePlan(body);
  const run = chain.then(async () => {
    const organizationId = organizationOf(user);
    const store = await getStore();
    const id = `${organizationId}:${plan.year}`;
    const before = await store.get(PLAN_COLLECTION, id);
    const stamp = new Date().toISOString();
    const doc = {
      id,
      organizationId,
      year: plan.year,
      plan,
      undo: undo.slice(-20),
      revision: (before?.revision ?? 0) + 1,
      updatedAt: stamp,
      updatedBy: { id: user.id, name: user.name ?? user.email ?? null },
    };
    if (before) await store.update(PLAN_COLLECTION, id, doc);
    else await store.insert(PLAN_COLLECTION, { createdAt: stamp, ...doc });
    return view(doc, (await plansOf(organizationId)).map((d) => d.year));
  });
  chain = run.catch(() => {});
  return run;
}

/** The stored draft with a planner over live Odoo data: what every question and change starts from. */
export async function openPlan(user, { year, fresh = false, source = snapshot } = {}) {
  const docs = await plansOf(organizationOf(user));
  const doc = year ? docs.find((d) => d.year === Number(year)) : docs[0];
  const { data, today } = await source({ fresh });
  const target = doc?.year ?? (year ? Number(year) : undefined);
  const make = (draft) => new Planner(data, draft, { today, year: target });
  return { doc, make, draft: doc?.plan.draft ?? emptyDraft() };
}

let edits = Promise.resolve();
const inTurn = (work) => {
  const run = edits.then(work);
  edits = run.catch(() => {});
  return run;
};

/** Computes the plan again from Odoo as it is now, keeping the changes people asked for. */
export function rebuildPlan(user, options = {}) {
  return inTurn(async () => {
    const { doc, make, draft } = await openPlan(user, { fresh: true, ...options });
    for (const code of options.applied ?? []) delete draft.moves[code];
    return publishPlan(user, buildPlan(make(draft)), { undo: doc?.undo ?? [] });
  });
}

/** One change to the plan, checked by the engine; saved only when it holds. */
export function changePlan(user, action, args, options = {}) {
  return inTurn(async () => {
    const { doc, make, draft } = await openPlan(user, options);
    const undo = doc?.undo ?? [];
    if (action === 'undo') {
      if (!undo.length) return { ok: false, reason: 'nothing to undo' };
      const saved = await publishPlan(user, buildPlan(make(undo.at(-1))), { undo: undo.slice(0, -1) });
      return { ok: true, undone: draft.log.at(-1) ?? null, revision: saved.revision };
    }
    const out = applyChange(make, draft, action, args);
    if (!out.draft) return out.result;
    out.draft.log.push({ change: action, args, by: user.name ?? user.email ?? null, at: new Date().toISOString() });
    const saved = await publishPlan(user, buildPlan(make(out.draft)), { undo: [...undo, draft] });
    return { ...out.result, revision: saved.revision };
  });
}

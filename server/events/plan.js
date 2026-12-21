/**
 * The yearly training plan — persistence. One document per organization and
 * year in `trainingPlans`; publishing again replaces that year's plan and bumps
 * its revision. A proposal only: nothing here reads or writes Odoo.
 */

import { getStore } from '../store.js';
import { organizationOf } from '../../shared/organization.js';
import { validatePlan } from '../../shared/trainingPlan.js';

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

export function publishPlan(user, body) {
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

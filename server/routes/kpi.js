import { Router } from 'express';
import { logActivity, requireAuth } from '../auth.js';
import { can, departmentKpiOnly, PERMISSIONS } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import {
  KPIError,
  createScorecard,
  deleteScorecard,
  kpiCatalogueFor,
  kpiOverviewFor,
  kpiScorecardFor,
  searchKpiEmployees,
  setScorecardStatus,
  updateScorecard,
} from '../kpi.js';

const router = Router();

function fail(res, error) {
  if (error instanceof KPIError) {
    return res.status(error.status).json({ error: error.code, details: error.details ?? undefined });
  }
  console.error('[kpi]', error);
  return res.status(500).json({ error: 'server_error' });
}

router.use(requireAuth);

function requireScorecardAccess(allowDepartment) {
  return (req, res, next) => {
    const allowed = departmentKpiOnly(req.user)
      ? allowDepartment
      : can(req.user, PERMISSIONS.HR_MANAGE);
    if (allowed) return next();
    return res.status(403).json({ error: 'forbidden', missing: PERMISSIONS.HR_MANAGE });
  };
}

router.get('/catalogue', async (req, res) => {
  try {
    res.json({ templates: await kpiCatalogueFor(req.user) });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/overview', async (req, res) => {
  try {
    res.json(await kpiOverviewFor(req.user));
  } catch (error) {
    fail(res, error);
  }
});

router.get('/subjects', requireScorecardAccess(true), async (req, res) => {
  try {
    res.json({ employees: await searchKpiEmployees(req.user, req.query.templateId, req.query.q) });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/scorecards/:id', async (req, res) => {
  try {
    res.json({ scorecard: await kpiScorecardFor(req.user, req.params.id) });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/scorecards', requireScorecardAccess(true), async (req, res) => {
  try {
    const scorecard = await createScorecard({
      organizationId: organizationOf(req.user),
      templateId: req.body?.templateId,
      period: req.body?.period,
      subjectType: req.body?.subjectType,
      subjectId: req.body?.subjectId,
      subjectName: req.body?.subjectName,
      subjectOdooId: req.body?.subjectOdooId,
      actorId: req.user.id,
      user: req.user,
    });
    await logActivity({
      actorId: req.user.id,
      action: 'kpi.scorecard.create',
      subject: 'kpiScorecard',
      subjectId: scorecard.id,
      meta: { templateId: scorecard.templateId, period: scorecard.period, subject: scorecard.subjectName },
    });
    res.status(201).json({ scorecard });
  } catch (error) {
    fail(res, error);
  }
});

router.patch('/scorecards/:id', requireScorecardAccess(true), async (req, res) => {
  try {
    const scorecard = await updateScorecard({
      organizationId: organizationOf(req.user),
      id: req.params.id,
      patch: req.body,
      actorId: req.user.id,
      user: req.user,
    });
    res.json({ scorecard });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/scorecards/:id/status', requireScorecardAccess(false), async (req, res) => {
  try {
    const scorecard = await setScorecardStatus({
      organizationId: organizationOf(req.user),
      id: req.params.id,
      status: String(req.body?.status || ''),
      actorId: req.user.id,
    });
    await logActivity({
      actorId: req.user.id,
      action: `kpi.scorecard.${scorecard.status === 'final' ? 'finalize' : 'reopen'}`,
      subject: 'kpiScorecard',
      subjectId: scorecard.id,
      meta: { period: scorecard.period, percent: scorecard.result.approved.percent },
    });
    res.json({ scorecard });
  } catch (error) {
    fail(res, error);
  }
});

router.delete('/scorecards/:id', requireScorecardAccess(false), async (req, res) => {
  try {
    const removed = await deleteScorecard({
      organizationId: organizationOf(req.user),
      id: req.params.id,
    });
    await logActivity({
      actorId: req.user.id,
      action: 'kpi.scorecard.delete',
      subject: 'kpiScorecard',
      subjectId: removed.id,
      meta: {},
    });
    res.status(204).end();
  } catch (error) {
    fail(res, error);
  }
});

export default router;

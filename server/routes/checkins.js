/**
 * The manager screen's API: GET /api/checkins/team?day=YYYY-MM-DD&department=id
 *
 * The team's day from the daily check-ins (see server/agent/teamDay.js for
 * who sees whom). Read-only.
 */

import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { hrWorkspaceOnly } from '../../shared/permissions.js';
import { teamDay, teamReach } from '../agent/teamDay.js';

const router = Router();
router.use(requireAuth);

router.get('/team', async (req, res) => {
  if (hrWorkspaceOnly(req.user) || !teamReach(req.user)) return res.status(403).json({ error: 'forbidden' });
  try {
    res.json(await teamDay(req.user, { day: req.query.day, department: req.query.department, onlyBlocked: req.query.onlyBlocked === 'true' }));
  } catch (error) {
    if (error?.status === 403) return res.status(403).json({ error: 'forbidden' });
    console.warn('[checkins] team day failed:', error?.message);
    res.status(500).json({ error: 'checkins_failed' });
  }
});

export default router;

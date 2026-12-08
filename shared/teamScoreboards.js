/**
 * Team scoreboards — a monthly scoreboard a team's manager writes for each
 * person on the team, with KPI items the manager adds himself.
 *
 * The approved workbook scorecards (`shared/kpi.js`) have fixed templates; a
 * team like Quality has none, so here the manager builds the list: every item
 * carries its own name, details, weight, target, actual and score. Who is on
 * the team is never typed in — it comes from Odoo (see server/teamScoreboards.js).
 *
 *   item score  0–100, as the manager enters it; left blank, it is worked out
 *               from actual ÷ target (capped at 100) when both are numbers
 *   total       Σ weight × score ÷ Σ weight of the scored items
 *
 * A blank score with no numbers to fall back on is unanswered, never zero, and
 * a month cannot be finalised until every item is answered and the weights add
 * up to 100.
 */

import { kpiRatingFor } from './kpiRatings.js';

/**
 * The teams that get a scoreboard tab. `odooDepartments` are Odoo department
 * names (any level); the team is everyone active in them and below them, plus
 * anyone who reports to the team's manager in Odoo.
 */
export const PERFORMANCE_TEAMS = [
  {
    id: 'quality',
    ar: 'فريق الجودة',
    en: 'Quality team',
    odooDepartments: ['Quality Management Department'],
  },
];

export const TEAM_SCOREBOARD_STATUSES = ['draft', 'final'];
export const TEAM_SCOREBOARD_LIMITS = { items: 40, title: 160, details: 2000, text: 120, summary: 3000 };

export function performanceTeamById(id) {
  return PERFORMANCE_TEAMS.find((team) => team.id === String(id)) ?? null;
}

export class TeamScoreboardError extends Error {
  constructor(code, status = 400, details) {
    super(code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function finite(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value).replace(/[,٬%]/g, '').trim());
  return Number.isFinite(parsed) ? parsed : null;
}

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const longText = (value, max) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const round = (value, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

/** actual ÷ target, capped at 100, or null when either is not a number. */
export function suggestedItemScore({ target, actual, direction = 'higher' }) {
  const goal = finite(target);
  const value = finite(actual);
  if (goal === null || value === null) return null;
  let ratio;
  if (direction === 'lower') ratio = value <= 0 ? 1 : goal <= 0 ? 0 : goal / value;
  else ratio = goal <= 0 ? (value > 0 ? 1 : 0) : value / goal;
  return round(Math.min(1, Math.max(0, ratio)) * 100);
}

/**
 * One item as the manager sent it, cleaned. Target and actual stay as text so
 * "3 audits" or "≤ 2 complaints" survive; they only become numbers for the
 * automatic score.
 */
export function cleanTeamItem(raw, index = 0) {
  if (!raw || typeof raw !== 'object') throw new TeamScoreboardError('team_scoreboard_item_invalid', 400, { index });
  const title = text(raw.title, TEAM_SCOREBOARD_LIMITS.title);
  if (!title) throw new TeamScoreboardError('team_scoreboard_item_title_required', 400, { index });
  const weight = finite(raw.weight);
  if (weight === null || weight < 0 || weight > 100) throw new TeamScoreboardError('team_scoreboard_item_weight_invalid', 400, { index });
  const scoreText = raw.score === null || raw.score === undefined ? '' : String(raw.score).trim();
  const score = scoreText === '' ? null : finite(scoreText);
  if (scoreText !== '' && (score === null || score < 0 || score > 100)) {
    throw new TeamScoreboardError('team_scoreboard_item_score_invalid', 400, { index });
  }
  const id = /^[A-Za-z0-9_-]{1,40}$/.test(String(raw.id ?? '')) ? String(raw.id) : `item-${index + 1}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    title,
    details: longText(raw.details, TEAM_SCOREBOARD_LIMITS.details),
    weight: round(weight, 2),
    target: text(raw.target, TEAM_SCOREBOARD_LIMITS.text),
    actual: text(raw.actual, TEAM_SCOREBOARD_LIMITS.text),
    direction: raw.direction === 'lower' ? 'lower' : 'higher',
    score: score === null ? null : round(score, 2),
  };
}

export function cleanTeamItems(raw) {
  if (!Array.isArray(raw)) throw new TeamScoreboardError('team_scoreboard_items_invalid');
  if (raw.length > TEAM_SCOREBOARD_LIMITS.items) throw new TeamScoreboardError('team_scoreboard_too_many_items');
  const items = raw.map(cleanTeamItem);
  const seen = new Set();
  for (const item of items) {
    while (seen.has(item.id)) item.id = `${item.id}-x`;
    seen.add(item.id);
  }
  return items;
}

/** The scored view of a scoreboard: per item and in total. */
export function scoreTeamScoreboard(board) {
  const items = (board?.items ?? []).map((item) => {
    const suggested = suggestedItemScore(item);
    const effective = item.score ?? suggested;
    return { ...item, suggested, effective, source: item.score !== null && item.score !== undefined ? 'manual' : suggested !== null ? 'auto' : null };
  });
  const weightTotal = round(items.reduce((sum, item) => sum + Number(item.weight || 0), 0), 2);
  const scored = items.filter((item) => item.effective !== null);
  const scoredWeight = scored.reduce((sum, item) => sum + Number(item.weight || 0), 0);
  const percent = scoredWeight > 0
    ? round(scored.reduce((sum, item) => sum + Number(item.weight || 0) * item.effective, 0) / scoredWeight)
    : null;
  const rating = kpiRatingFor(percent);
  return {
    items,
    percent,
    rating: rating ? { id: rating.id, ar: rating.ar, en: rating.en, color: rating.color } : null,
    weightTotal,
    answered: scored.length,
    total: items.length,
    complete: items.length > 0 && scored.length === items.length && Math.abs(weightTotal - 100) < 0.01,
  };
}

/** The item list a new month starts from: last month's items, actuals and scores cleared. */
export function carriedItems(previous) {
  return (previous?.items ?? []).map((item) => ({ ...item, actual: '', score: null }));
}

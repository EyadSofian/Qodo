/**
 * How the daily check-in talks to each kind of work.
 *
 * A developer building an app does not "finish" it today; a sales rep's day is
 * calls and follow-ups, not one deliverable; a designer's work is often waiting
 * on someone else's feedback. The check-in asks each person the questions that
 * make sense for their work, and records progress the way their work moves.
 *
 * Chosen from the person's job role first, then their sub-team, then their
 * department (the ids in shared/departments.js), then the free-text job title.
 */

const PLAYBOOKS = {
  engineering: {
    label: 'Software / web development',
    plan: 'Work here usually spans days or weeks (an app, a feature, an integration). Ask which project or feature they are on and what milestone they want to reach TODAY (e.g. "finish the login screen", "fix the payment bug", "open the PR for X"), not whether the whole thing will be done. Record long work as kind "ongoing" with expected "progress".',
    evening: 'Ask what moved today (merged / deployed / in review / still coding), roughly how far along the feature is now (a percentage or "the screens are done, the API is left"), what is next tomorrow, and whether anything is blocking them (waiting on a decision, an API, a design, access).',
    signals: 'PRs, deploys, bugs fixed, screens or endpoints finished, blockers.',
  },
  sales: {
    label: 'Sales',
    plan: 'A sales day is a pipeline, not one task: calls, follow-ups, meetings or demos, proposals or quotes to send, deals to push forward. Ask roughly how many calls / follow-ups they plan and which important clients or deals they are focusing on today.',
    evening: 'Ask for outcomes: calls made, meetings held, proposals sent, deals moved (won / next step / lost and why), and the follow-ups they owe tomorrow. Numbers are welcome but never demanded.',
    signals: 'Calls, meetings, proposals, deals won or lost, next steps with dates.',
  },
  social: {
    label: 'Social media / content marketing',
    plan: 'Ask what is going out today (posts, stories, reels, campaigns), what is scheduled versus still being prepared, and whether anything is waiting on design or approval.',
    evening: 'Ask what went live, what is scheduled for the coming days, anything still waiting on approval or a design, and anything notable in engagement or comments that needs attention.',
    signals: 'Posts published or scheduled, campaign launches, approvals pending, notable engagement.',
  },
  creative: {
    label: 'Design / video / content creation',
    plan: 'Creative work comes in deliverables and revision rounds. Ask which designs, videos or pieces they are working on today, which are new versus revisions, and for whom (which campaign, course or client).',
    evening: 'Ask what was delivered, what is in revision or waiting for feedback (and from whom), and what is next. A piece waiting on someone else\'s feedback is "progress" with a note, never "not done".',
    signals: 'Deliverables sent, revision rounds, pieces waiting for feedback or approval.',
  },
  performance: {
    label: 'Performance marketing / media buying',
    plan: 'Ask which campaigns they are launching, optimising or reporting on today, and any tests or budget changes planned.',
    evening: 'Ask what was launched or changed, anything notable in results (spend, leads, cost per result), and what they will watch or change tomorrow.',
    signals: 'Campaigns launched or paused, tests, budget changes, results worth flagging.',
  },
  moderation: {
    label: 'Moderation / community',
    plan: 'Ask what they are covering today (inboxes, comments, groups) and anything they are following up from yesterday.',
    evening: 'Ask how the queue went, anything escalated or still open, and any recurring complaint or question worth passing on.',
    signals: 'Queue handled, escalations, recurring issues.',
  },
  support: {
    label: 'Customer service / operations',
    plan: 'Ask what they are handling today: their queue, open tickets or complaints, any escalations they are following up, and any operational work (registrations, scheduling, coordination).',
    evening: 'Ask what was resolved, what is still open or escalated (and with whom), and anything customers keep raising that the team should know.',
    signals: 'Tickets or complaints resolved, escalations, open cases, recurring issues.',
  },
  hr: {
    label: 'HR',
    plan: 'Ask what they are working on today: recruitment (interviews, offers, sourcing), payroll or personnel requests, onboarding, or HR projects. Long processes (a hiring round, a payroll cycle) are "ongoing".',
    evening: 'Ask what moved (interviews done, offers sent, requests closed), what is still in progress, and anything waiting on a manager\'s decision.',
    signals: 'Interviews, offers, requests closed, payroll steps, decisions pending.',
  },
  training: {
    label: 'Training / e-learning',
    plan: 'Ask which courses, sessions or materials they are working on today, and whether they deliver anything (a session, a recording, a review).',
    evening: 'Ask what was delivered or recorded, what is in production or review, and anything waiting on a trainer, a reviewer or a client.',
    signals: 'Sessions delivered, materials produced, reviews pending.',
  },
  finance: {
    label: 'Finance',
    plan: 'Ask what they are handling today: invoices, collections, payments, reconciliations, reports or a closing.',
    evening: 'Ask what was completed, what is pending (and on whom), and anything due soon that needs attention.',
    signals: 'Invoices issued, collections, payments, reconciliations, deadlines.',
  },
  management: {
    label: 'Management',
    plan: 'Ask about their priorities today: decisions to make, meetings, people to follow up with, and the one or two things that matter most.',
    evening: 'Ask what was decided or unblocked, what is still open, and whether anything needs a follow-up from someone on their team.',
    signals: 'Decisions, unblocked work, follow-ups owed by others.',
  },
  general: {
    label: 'General',
    plan: 'Ask what they plan to work on today. If something sounds like it will take more than a day, record it as ongoing work with today\'s step.',
    evening: 'Ask what got done, what is still in progress and how far along, and anything blocking them.',
    signals: 'Done, in progress with how far, blocked and why.',
  },
};

const BY_ROLE = {
  web_developer: 'engineering',
  seo_specialist: 'social',
  social_media: 'social',
  marketing_specialist: 'social',
  digital_marketing_specialist: 'social',
  marketing_coordinator: 'social',
  digital_marketing_coordinator: 'social',
  designer: 'creative',
  video_editor: 'creative',
  content_creator: 'creative',
  moderator: 'moderation',
  media_buyer: 'performance',
  recruiter: 'hr',
  payroll_specialist: 'hr',
  training_specialist: 'training',
  training_manager: 'training',
};

const BY_SUBTEAM = {
  creative: 'creative',
  marketing_core: 'social',
  moderation: 'moderation',
  website: 'engineering',
  merchandising: 'social',
  performance: 'performance',
};

const BY_DEPARTMENT = {
  sales: 'sales',
  operations: 'support',
  complaints: 'support',
  marketing: 'social',
  hr: 'hr',
  training: 'training',
  finance: 'finance',
  it: 'engineering',
};

const BY_TITLE = [
  [/develop|engineer|programm|software|backend|frontend|full.?stack|mobile|devops|qa\b|tester|مطور|مبرمج|برمج|مهندس/i, 'engineering'],
  [/design|ديزاين|مصمم|تصميم|video|مونتير|motion|content creator|صانع محتوى/i, 'creative'],
  [/social|سوشيال|content|محتوى|copywrit|marketing|تسويق/i, 'social'],
  [/sales|مبيعات|account manager|business develop/i, 'sales'],
  [/media buy|ميديا باير|performance|ads\b/i, 'performance'],
  [/support|customer|خدمة العملاء|operation|عمليات|complain|شكاوى/i, 'support'],
  [/manager|head|director|lead|مدير|رئيس/i, 'management'],
];

/** The playbook for one workspace user. */
export function playbookFor(user = {}) {
  const key =
    BY_ROLE[user.jobRole] ??
    BY_TITLE.find(([pattern]) => pattern.test(String(user.title || '')))?.[1] ??
    BY_SUBTEAM[user.subteam] ??
    BY_DEPARTMENT[user.department] ??
    'general';
  return { key, ...PLAYBOOKS[key] };
}

export const __test = { PLAYBOOKS };

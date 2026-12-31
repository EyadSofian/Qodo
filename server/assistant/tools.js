/**
 * The assistant's tools.
 *
 * The model does not memorise the workspace — it reads it. Every answer about
 * tasks, people or apps comes from one of these functions running against the
 * live store at question time, which is why the assistant can say "3 overdue"
 * and still be right five minutes later.
 *
 * Every tool receives the signed-in user and re-checks their permissions. The
 * assistant is not a way around the access rules: team members stay inside
 * their department, and company-wide data remains administrator-only.
 */

import { matchPeople } from '../../shared/personMatch.js';
import { create, find, findOne } from '../store.js';
import {
  PROJECT_TOOL_DEFINITIONS,
  PROJECT_TOOL_LABELS,
  PROJECT_TOOL_SOURCES,
  runProjectTool,
} from './projectTools.js';
import { PERMISSIONS, can, canOpenApp, isActiveUser } from '../../shared/permissions.js';
import {
  DEFAULT_DEPARTMENT,
  DEPARTMENTS,
  DEPARTMENT_IDS,
  STAGE_TYPES,
  STAGE_TYPE_LABELS,
  departmentLabel,
  firstStage,
  getStage,
  getStages,
  isSettledStage,
  stageLabel,
  stageType,
} from '../../shared/departments.js';
import { logActivity } from '../auth.js';
import { notifyUser } from '../push.js';
import {
  canAssignUser,
  canManagePerformance,
  canUseDepartment,
  canViewTask,
  livePredicate,
  visiblePeople,
} from '../taskAccess.js';
import { APP_DATA_EXECUTORS, APP_DATA_LABELS, APP_DATA_TOOLS } from './appData.js';
import { organizationOf } from '../../shared/organization.js';
import { assigneesOf, assignmentFor, canCreatePersonalTrainingTask, personalTrainingFields } from '../../shared/workflow.js';
import { internalHeaders, selfOrigin } from '../internalCaller.js';

const PRIORITY_LABELS = {
  urgent: { ar: 'عاجلة', en: 'Urgent' },
  high: { ar: 'مهمة', en: 'High' },
  normal: { ar: 'عادية', en: 'Normal' },
  low: { ar: 'مؤجلة', en: 'Low' },
};

function daysUntil(dueDate) {
  if (!dueDate) return null;
  const due = new Date(`${dueDate}T00:00:00`);
  if (Number.isNaN(due.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

const dept = (task) => task.department ?? DEFAULT_DEPARTMENT;

/** The tasks this user is allowed to see — same rule the board uses. */
async function visibleTasks(user) {
  return find('tasks', livePredicate(user));
}

function taskScope(user) {
  if (can(user, PERMISSIONS.TASKS_VIEW_ALL)) return 'whole company';
  if (can(user, PERMISSIONS.TASKS_VIEW_TEAM)) return 'this team';
  return 'this user only';
}

async function nameOf(userId) {
  if (!userId) return null;
  const user = await findOne('users', (u) => u.id === userId);
  return user?.name ?? null;
}

/* Names arrive spelled many ways — «إياد» from a speech transcript, "Eyad" from a
   directory — so people are matched across scripts by shared/personMatch.js. */

/** Where a task came from when another system created it, e.g. a meeting in Minutes. */
function sanitizeSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
  let url = text(source.url, 500);
  if (url) {
    try {
      if (!['https:', 'http:'].includes(new URL(url).protocol)) url = null;
    } catch {
      url = null;
    }
  }
  const clean = {
    system: text(source.system, 40),
    meetingId: text(source.meetingId, 80),
    meetingTitle: text(source.meetingTitle, 200),
    url,
    quote: text(source.quote, 1000),
    spokenBy: text(source.spokenBy, 120),
  };
  return clean.system ? clean : null;
}

async function shapeTask(task, lang) {
  const department = dept(task);
  return {
    id: task.id,
    reference: task.reference ?? null,
    title: task.title,
    description: task.description || null,
    department: departmentLabel(department, lang),
    stage: stageLabel(department, task.stage, lang),
    progress: STAGE_TYPE_LABELS[stageType(department, task.stage)][lang],
    priority: PRIORITY_LABELS[task.priority]?.[lang] ?? task.priority,
    assignees: (await Promise.all(assigneesOf(task).map(nameOf))).filter(Boolean),
    createdBy: await nameOf(task.createdBy),
    dueDate: task.dueDate,
    daysUntilDue: daysUntil(task.dueDate),
    relatedApp: task.appId,
    deliverables: task.attachmentCount ?? 0,
    submittedAt: task.submittedAt ?? null,
    // How many times a manager sent it back — the useful half of "why is this late".
    timesReturned: task.reworkCount ?? 0,
    completedAt: task.completedAt,
    source: task.source ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* Tool definitions — the shape the model sees                          */
/* ------------------------------------------------------------------ */

export const TOOL_DEFINITIONS = [
  // Qodo Projects. Defined in their own module so the Projects surface can grow
  // without this file becoming the thing §72 warns about.
  ...PROJECT_TOOL_DEFINITIONS,
  {
    name: 'list_apps',
    description:
      'List the applications available in the Engosoft workspace, with what each one is for and its URL. ' +
      'Call this when the user asks which apps exist, where to find something, what a given dashboard does, ' +
      'or which app they should open for a particular question.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_departments',
    description:
      'List the workspace departments and the board stages each one uses. Call this before creating a task ' +
      'in a specific department, or when the user asks what a department\'s workflow looks like.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'search_tasks',
    description:
      'Search the workspace task board. Call this whenever the user asks about work items — what is late, ' +
      'what someone is working on, what is due this week, or to find a task by keyword. ' +
      'Returns only the tasks the signed-in user is permitted to see.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Free text matched against title, description and labels.' },
        department: {
          type: 'string',
          enum: DEPARTMENT_IDS,
          description: 'Restrict to one department.',
        },
        progress: {
          type: 'string',
          enum: STAGE_TYPES,
          description:
            'Restrict by how far along the work is, across departments: open, active, review or done.',
        },
        assigneeName: {
          type: 'string',
          description: 'Full or partial name of the person the task is assigned to.',
        },
        mine: { type: 'boolean', description: 'Only tasks assigned to the signed-in person ("my tasks", "عليّا").' },
        overdueOnly: { type: 'boolean', description: 'Only unfinished tasks whose due date has passed.' },
        dueWithinDays: { type: 'integer', description: 'Only tasks due within this many days from today.' },
        limit: { type: 'integer', description: 'Maximum tasks to return. Defaults to 25.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'task_summary',
    description:
      'Aggregate counts across the task board: how many at each progress level, how many overdue, how many ' +
      'finished in the last 7 days, plus per-person and per-department breakdowns. Call this for ' +
      '"how are we doing" style questions instead of listing every task.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'decision_brief',
    description:
      'Build a live cross-workspace evidence pack for a management decision: task delivery, marketing and ' +
      'sales, customer service, and the management desk when permitted. Call this when the user asks for an ' +
      'overall analysis, priorities, risks, an executive summary, or what decision to take next. The result ' +
      'contains observations, not permission to execute a recommendation.',
    input_schema: {
      type: 'object',
      properties: {
        focus: {
          type: 'string',
          enum: ['company', 'delivery', 'growth', 'support', 'management'],
          description: 'The area the user explicitly wants to prioritise. Defaults to company.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_team',
    description:
      'List the people in the workspace with their department, role and job title. Call this to answer ' +
      'questions about who works here, or before assigning a task to confirm the exact name.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'create_task',
    description:
      'Create a new task on the board. Only call this when the user clearly asks to add or record a task. ' +
      'Confirm the title with the user first if their wording is ambiguous. Never invent an assignee or a ' +
      'due date the user did not give. When no department is given and an assignee is named, the task goes on ' +
      "the assignee's own board. Integrations such as Minutes send externalRef so a retry returns the same task.",
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short task title, in the language the user used.' },
        description: { type: 'string', description: 'Optional detail.' },
        department: {
          type: 'string',
          enum: DEPARTMENT_IDS,
          description: "Department whose board it belongs on. Defaults to the user's own department.",
        },
        assigneeName: {
          type: 'string',
          description: 'Name of a person from list_team. Arabic and English spellings of the same name both match.',
        },
        assigneeEmail: { type: 'string', description: 'Work email of the assignee. Preferred over the name when known.' },
        externalRef: {
          type: 'string',
          description: 'Stable id of the item in the calling system. A second call with the same value returns the existing task.',
        },
        source: {
          type: 'object',
          description: 'Where the task came from, e.g. the meeting it was spoken in.',
          properties: {
            system: { type: 'string', description: 'Calling system, e.g. "minutes".' },
            meetingId: { type: 'string' },
            meetingTitle: { type: 'string' },
            url: { type: 'string', description: 'Link back to the source record.' },
            quote: { type: 'string', description: 'The words that created the task.' },
            spokenBy: { type: 'string' },
          },
          additionalProperties: false,
        },
        dueDate: { type: 'string', description: 'Due date as YYYY-MM-DD.' },
        priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] },
        appId: { type: 'string', description: 'Id of a related app from list_apps.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_task_status',
    description:
      'Reports progress on a task assigned to the signed-in person, the way they would say it in chat: ' +
      '"started" picks it up ("لسه، بدأت فيها"), "done" hands it in for review ("خلصت"). Only works on the ' +
      'person\'s own tasks, never someone else\'s. Identify the task with taskId (from search_tasks) or a few ' +
      'words of its title. "done" needs a short note of what was actually done.',
    input_schema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Exact task id, from search_tasks.' },
        title: { type: 'string', description: 'A few words from the task title, when taskId is not known.' },
        status: { type: 'string', enum: ['started', 'done'], description: '"started" = picked up / still working. "done" = finished, hand in for review.' },
        note: { type: 'string', description: 'What was done, for "done" — in the person\'s own words.' },
      },
      required: ['status'],
      additionalProperties: false,
    },
  },
  {
    name: 'recent_activity',
    description:
      'The workspace audit log — who created, changed or deleted what, most recent first. Call this for ' +
      '"what happened lately" or "who changed X" questions.',
    input_schema: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'How many entries. Defaults to 20.' } },
      additionalProperties: false,
    },
  },
  // Figures from inside the sibling dashboards — see ./appData.js.
  ...APP_DATA_TOOLS,
];

/* ------------------------------------------------------------------ */
/* Executors                                                            */
/* ------------------------------------------------------------------ */

const DENIED = {
  tasks: {
    ar: 'المستخدم لا يملك صلاحية الاطلاع على المهام.',
    en: 'This user does not have permission to view tasks.',
  },
  create: {
    ar: 'المستخدم لا يملك صلاحية إضافة المهام.',
    en: 'This user does not have permission to create tasks.',
  },
  activity: {
    ar: 'سجل الحركة متاح للمديرين فقط.',
    en: 'The activity log is available to managers only.',
  },
};

const EXECUTORS = {
  async list_apps(_input, user, lang) {
    const apps = await find('apps', (a) => a.enabled !== false);
    return {
      apps: apps
        .filter((a) => canOpenApp(user, a.id))
        .filter((a) => !a.requires || can(user, a.requires))
        .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
        .map((a) => ({
          id: a.id,
          name: lang === 'en' && a.nameEn ? a.nameEn : a.nameAr,
          about: a.descAr || null,
          url: a.url,
          openedInsideWorkspace: a.kind === 'internal',
        })),
    };
  },

  async list_departments(_input, user, lang) {
    const departments = can(user, PERMISSIONS.TASKS_VIEW_ALL)
      ? DEPARTMENTS
      : DEPARTMENTS.filter((department) => department.id === (user.department ?? DEFAULT_DEPARTMENT));
    return {
      departments: departments.map((d) => ({
        id: d.id,
        name: lang === 'en' ? d.en : d.ar,
        stages: d.stages.map((s) => ({
          id: s.id,
          name: lang === 'en' ? s.en : s.ar,
          progress: s.type,
        })),
      })),
    };
  },

  async search_tasks(input, user, lang) {
    if (!can(user, PERMISSIONS.TASKS_VIEW)) return { error: DENIED.tasks[lang] };

    let tasks = await visibleTasks(user);

    if (input.department) tasks = tasks.filter((t) => dept(t) === input.department);
    if (input.progress) tasks = tasks.filter((t) => stageType(dept(t), t.stage) === input.progress);

    if (input.query) {
      const term = String(input.query).toLowerCase();
      tasks = tasks.filter((t) =>
        `${t.title} ${t.description} ${(t.labels || []).join(' ')}`.toLowerCase().includes(term)
      );
    }

    if (input.mine) tasks = tasks.filter((t) => assigneesOf(t).includes(user.id));

    if (input.assigneeName) {
      // «مي» finds Mai, "Mohamed" finds «محمد» (shared/personMatch.js). People
      // can always find themselves, whatever limits their directory.
      const visible = visiblePeople(user, await find('users', isActiveUser));
      const people = visible.some((u) => u.id === user.id) ? visible : [...visible, user];
      const found = matchPeople(input.assigneeName, people.map((u) => ({ ...u, names: [u.name, u.email].filter(Boolean) })));
      const matches = found.matches;
      if (found.ambiguous && matches.length > 1) {
        return {
          tasks: [],
          ambiguous: true,
          candidates: matches.map((m) => ({ name: m.name, department: departmentLabel(m.department ?? DEFAULT_DEPARTMENT, lang), title: m.title })),
          note:
            lang === 'en'
              ? `"${input.assigneeName}" matches more than one person. Ask which one they mean.`
              : `«${input.assigneeName}» يطابق أكتر من شخص. اسأل يقصد مين.`,
        };
      }
      if (matches.length === 0) {
        return {
          tasks: [],
          note:
            lang === 'en'
              ? `Nobody matches "${input.assigneeName}".`
              : `لا يوجد شخص بهذا الاسم: «${input.assigneeName}».`,
        };
      }
      const ids = new Set(matches.map((u) => u.id));
      tasks = tasks.filter((t) => assigneesOf(t).some((id) => ids.has(id)));
    }

    if (input.overdueOnly) {
      tasks = tasks.filter(
        (t) => !isSettledStage(dept(t), t.stage) && (daysUntil(t.dueDate) ?? 99999) < 0
      );
    }
    if (typeof input.dueWithinDays === 'number') {
      tasks = tasks.filter((t) => {
        const days = daysUntil(t.dueDate);
        return days !== null && days >= 0 && days <= input.dueWithinDays;
      });
    }

    // Soonest deadline first — that's the order a person would ask for.
    tasks.sort((a, b) => (daysUntil(a.dueDate) ?? 99999) - (daysUntil(b.dueDate) ?? 99999));

    const limit = Math.min(Math.max(Number(input.limit) || 25, 1), 60);
    const page = tasks.slice(0, limit);

    return {
      totalMatching: tasks.length,
      returned: page.length,
      scope: taskScope(user),
      tasks: await Promise.all(page.map((t) => shapeTask(t, lang))),
    };
  },

  async task_summary(_input, user, lang) {
    if (!can(user, PERMISSIONS.TASKS_VIEW)) return { error: DENIED.tasks[lang] };

    const visible = await visibleTasks(user);
    const tasks = canManagePerformance(user)
      ? visible
      : visible.filter((task) => assigneesOf(task).includes(user.id));
    const open = tasks.filter((t) => !isSettledStage(dept(t), t.stage));
    const weekAgo = Date.now() - 7 * 86_400_000;

    const perPerson = {};
    const perDepartment = {};
    for (const task of open) {
      const overdue = (daysUntil(task.dueDate) ?? 99999) < 0;

      const person =
        (await Promise.all(assigneesOf(task).map(nameOf)))
          .filter(Boolean)
          .join('، ') || (lang === 'en' ? 'Unassigned' : 'غير مُسندة');
      perPerson[person] = perPerson[person] ?? { open: 0, overdue: 0 };
      perPerson[person].open += 1;
      if (overdue) perPerson[person].overdue += 1;

      const department = departmentLabel(dept(task), lang);
      perDepartment[department] = perDepartment[department] ?? { open: 0, overdue: 0 };
      perDepartment[department].open += 1;
      if (overdue) perDepartment[department].overdue += 1;
    }

    const byProgress = {};
    for (const type of STAGE_TYPES) {
      byProgress[STAGE_TYPE_LABELS[type][lang]] = tasks.filter(
        (t) => stageType(dept(t), t.stage) === type
      ).length;
    }

    return {
      scope: canManagePerformance(user) ? taskScope(user) : 'this user only',
      total: tasks.length,
      byProgress,
      overdue: open.filter((t) => (daysUntil(t.dueDate) ?? 99999) < 0).length,
      dueToday: open.filter((t) => daysUntil(t.dueDate) === 0).length,
      unassigned: open.filter((t) => assigneesOf(t).length === 0).length,
      finishedLast7Days: tasks.filter(
        (t) => t.completedAt && new Date(t.completedAt).getTime() > weekAgo
      ).length,
      perPerson,
      perDepartment,
    };
  },

  async decision_brief(input, user, lang) {
    const focus = ['company', 'delivery', 'growth', 'support', 'management'].includes(input.focus)
      ? input.focus
      : 'company';
    const [delivery, growth, support] = await Promise.all([
      EXECUTORS.task_summary({}, user, lang),
      APP_DATA_EXECUTORS.insights_metrics({}, user, lang),
      APP_DATA_EXECUTORS.support_metrics({}, user, lang),
    ]);

    let management = null;
    if (can(user, PERMISSIONS.MANAGEMENT_VIEW)) {
      const rows = await find(
        'managementItems',
        (row) => organizationOf(row) === organizationOf(user)
      );
      const open = rows.filter((row) => row.status === 'todo' || row.status === 'doing');
      const now = Date.now();
      const endOfToday = new Date();
      endOfToday.setHours(23, 59, 59, 999);
      management = {
        source: 'Management Desk',
        open: open.length,
        overdue: open.filter(
          (row) => row.dueAt && new Date(row.dueAt).getTime() < now
        ).length,
        dueToday: open.filter((row) => {
          if (!row.dueAt) return false;
          const time = new Date(row.dueAt).getTime();
          return time >= now && time <= endOfToday.getTime();
        }).length,
        needsReview: rows.filter((row) => row.needsReview).length,
        openDecisions: open.filter((row) => row.kind === 'decision').length,
      };
    }

    const sources = [];
    if (!delivery?.error) sources.push(lang === 'en' ? 'Task board' : 'لوحة المهام');
    if (!growth?.error) sources.push('Insights Hub');
    if (!support?.error) sources.push('Support Analytics');
    if (management) sources.push(lang === 'en' ? 'Management desk' : 'مكتب الإدارة');

    return {
      generatedAt: new Date().toISOString(),
      focus,
      scope: taskScope(user),
      sources,
      evidence: { delivery, growth, support, management },
      responseContract:
        lang === 'en'
          ? 'Separate facts from inference. Give one prioritised recommendation, its evidence, risk, and a next step. Never claim it was executed.'
          : 'افصل الحقائق عن الاستنتاج. قدّم توصية واحدة مرتبة، ودليلها، ومخاطرها، وخطوة تالية. لا تدّعِ أنها نُفذت.',
    };
  },

  async list_team(_input, user, lang) {
    // Without users.view a member still needs names to assign work — so they
    // get the directory (name, title, department), never roles or emails.
    const detailed = can(user, PERMISSIONS.USERS_VIEW);
    const users = visiblePeople(user, await find('users', isActiveUser));
    return {
      detail: detailed ? 'full' : 'names_only',
      people: users.map((u) => {
        const base = {
          name: u.name,
          title: u.title,
          department: departmentLabel(u.department ?? DEFAULT_DEPARTMENT, lang),
        };
        return detailed
          ? {
              ...base,
              email: u.email,
              role: u.role,
              appsAllowed: u.appIds ? u.appIds.length : 'all',
              lastLoginAt: u.lastLoginAt,
            }
          : base;
      }),
    };
  },

  async create_task(input, user, lang) {
    const canCreate = can(user, PERMISSIONS.TASKS_CREATE);
    if (!canCreate && !canCreatePersonalTrainingTask(user, input.department || user.department)) {
      return { error: DENIED.create[lang] };
    }

    const title = String(input.title || '').trim();
    if (!title) {
      return { error: lang === 'en' ? 'A task title is required.' : 'المهمة تحتاج عنواناً.' };
    }

    const externalRef = typeof input.externalRef === 'string' ? input.externalRef.trim().slice(0, 160) : '';
    if (externalRef) {
      const existing = await findOne(
        'tasks',
        (t) => t.externalRef === externalRef && canViewTask(user, t)
      );
      if (existing) return { created: false, duplicate: true, task: await shapeTask(existing, lang) };
    }

    const explicitDepartment = DEPARTMENT_IDS.includes(input.department) ? input.department : null;
    let assignee = null;
    if (input.assigneeEmail || input.assigneeName) {
      const people = await find(
        'users',
        (u) =>
          isActiveUser(u) &&
          organizationOf(u) === organizationOf(user) &&
          (!explicitDepartment || (u.department ?? DEFAULT_DEPARTMENT) === explicitDepartment)
      );
      const email = String(input.assigneeEmail || '').trim().toLowerCase();
      let matches = email ? people.filter((u) => String(u.email || '').toLowerCase() === email) : [];
      if (matches.length === 0 && input.assigneeName) {
        const found = matchPeople(input.assigneeName, people.map((u) => ({ ...u, names: [u.name, u.email].filter(Boolean) })));
        matches = found.ambiguous ? found.matches : found.matches.slice(0, 1);
      }
      const asked = input.assigneeName || input.assigneeEmail;
      if (matches.length === 0) {
        return {
          error: lang === 'en' ? `Nobody matches "${asked}".` : `لا يوجد شخص بهذا الاسم: «${asked}».`,
        };
      }
      if (matches.length > 1) {
        const names = matches.map((m) => m.name).join(lang === 'en' ? ', ' : '، ');
        return {
          error:
            lang === 'en'
              ? `That name matches more than one person: ${names}`
              : `الاسم يطابق أكثر من شخص: ${names}`,
        };
      }
      assignee = matches[0];
    }

    // Without an explicit board, assigned work goes where the assignee works.
    const department =
      explicitDepartment ?? (assignee ? (assignee.department ?? DEFAULT_DEPARTMENT) : (user.department ?? DEFAULT_DEPARTMENT));
    const personalTraining = canCreatePersonalTrainingTask(user, department);
    if (!personalTraining && !canCreate) return { error: DENIED.create[lang] };
    if (!canUseDepartment(user, department)) {
      return {
        error:
          lang === 'en'
            ? 'You can only create tasks for your own team.'
            : 'يمكنك إنشاء مهام لفريقك فقط.',
      };
    }

    let assigneeId = null;
    if (personalTraining) {
      if (assignee && assignee.id !== user.id) {
        return { error: lang === 'en'
          ? 'A personal E-learning task can only be assigned to you.'
          : 'مهمة الـ E-learning الشخصية بتتسجل باسمك فقط.' };
      }
      assigneeId = user.id;
    } else if (assignee) {
      if (!canAssignUser(user, assignee, department)) {
        return {
          error:
            lang === 'en'
              ? 'That person is not in the selected team.'
              : 'هذا الموظف ليس ضمن الفريق المحدد.',
        };
      }
      assigneeId = assignee.id;
    }

    let dueDate = null;
    if (input.dueDate) {
      const date = new Date(input.dueDate);
      if (Number.isNaN(date.getTime())) {
        return { error: lang === 'en' ? 'The due date is not valid.' : 'تاريخ التسليم غير صالح.' };
      }
      dueDate = date.toISOString().slice(0, 10);
    }

    let appId = null;
    if (input.appId) {
      const app = await findOne('apps', (a) => a.id === input.appId);
      if (app) appId = app.id;
    }

    const stage = firstStage(department);
    const siblings = await find(
      'tasks',
      (t) =>
        organizationOf(t) === organizationOf(user) &&
        t.department === department &&
        t.stage === stage &&
        (!personalTraining || canViewTask(user, t))
    );
    const assignedAt = assigneeId ? new Date().toISOString() : null;
    // Assigning work opens a question the other person has to answer. Taking it
    // yourself answers it in the same breath, so it is recorded as accepted
    // instead of leaving a pending response you would then grant yourself —
    // the same rule `assignmentLifecycle` applies on the REST path.
    const selfAssigned = Boolean(assigneeId) && assigneeId === user.id;
    const task = await create('tasks', {
      organizationId: organizationOf(user),
      ...(personalTraining ? personalTrainingFields(user) : {}),
      reference: `TSK-${Date.now().toString(36).toUpperCase()}-${Math.random()
        .toString(36)
        .slice(2, 6)
        .toUpperCase()}`,
      title,
      description: String(input.description || '').trim(),
      externalRef: externalRef || null,
      source: sanitizeSource(input.source),
      objective: '',
      definitionOfDone: '',
      notes: '',
      effortPoints: null,
      estimatedMinutes: null,
      progress: 0,
      taskDate: new Date().toISOString().slice(0, 10),
      department,
      subteam: user.department === department ? (user.subteam ?? null) : null,
      stage,
      priority: ['low', 'normal', 'high', 'urgent'].includes(input.priority)
        ? input.priority
        : 'normal',
      assigneeIds: assigneeId ? [assigneeId] : [],
      assignments: assigneeId
        ? [
            {
              userId: assigneeId,
              // Assigning yourself is the request and the answer at once.
              status: selfAssigned ? 'accepted' : 'pending',
              note: '',
              acceptedAt: selfAssigned ? assignedAt : null,
              declinedAt: null,
              proposedDueDate: null,
            },
          ]
        : [],
      assignedAt,
      assignedBy: assigneeId ? user.id : null,
      createdBy: user.id,
      dueDate,
      appId,
      labels: [],
      // The lifecycle starts empty: nothing has been delivered, so nothing has
      // been reviewed and there is no score. Only the review gate writes these.
      archivedAt: null,
      archivedBy: null,
      archiveReason: '',
      startedAt: null,
      startedAtInferred: false,
      submittedAt: null,
      firstSubmittedAt: null,
      submittedBy: null,
      submissionNote: '',
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: '',
      reviewDecision: null,
      reworkCount: 0,
      attachmentCount: 0,
      score: null,
      scoreBy: null,
      scoredAt: null,
      completedAt: isSettledStage(department, stage) ? new Date().toISOString() : null,
      order: Math.min(0, ...siblings.map((t) => t.order ?? 0)) - 1,
    });

    if (assigneeId) {
      await create('taskAssignments', {
        organizationId: organizationOf(user),
        taskId: task.id,
        actorId: user.id,
        action: 'assigned',
        assigneeId,
        status: selfAssigned ? 'accepted' : 'pending',
        meta: { via: sanitizeSource(input.source)?.system ?? 'assistant' },
      });
    }

    if (assigneeId && assigneeId !== user.id) {
      const title2 = { ar: 'مهمة جديدة مُسندة إليك', en: 'A new task is assigned to you' };
      await create('notifications', {
        organizationId: organizationOf(user),
        userId: assigneeId,
        actorId: user.id,
        type: 'task.assigned',
        title: title2,
        body: task.title,
        link: `/tasks?task=${task.id}`,
        read: false,
      });
      await notifyUser(assigneeId, { title: title2, body: task.title, link: `/tasks?task=${task.id}` });
    }

    await logActivity({
      actorId: user.id,
      action: 'task.create',
      subject: 'task',
      subjectId: task.id,
      meta: { title: task.title, via: sanitizeSource(input.source)?.system ?? 'assistant' },
    });

    return { created: true, task: await shapeTask(task, lang) };
  },

  /**
   * "خلصت" / "لسه بدأت": goes through the real task routes (`/start`,
   * `/submit`) as this person, so the board's own gates, review audience and
   * activity log apply exactly as they do from the task board itself.
   */
  async update_task_status(input, user, lang) {
    if (!can(user, PERMISSIONS.TASKS_VIEW)) return { error: DENIED.tasks[lang] };
    const status = input.status === 'done' ? 'done' : input.status === 'started' ? 'started' : null;
    if (!status) {
      return { error: lang === 'en' ? 'status must be "started" or "done".' : 'الحالة لازم تكون "started" أو "done".' };
    }

    const taskId = typeof input.taskId === 'string' ? input.taskId.trim() : '';
    let task = taskId ? await findOne('tasks', (t) => t.id === taskId && canViewTask(user, t)) : null;
    if (!task) {
      const title = String(input.title || '').trim().toLowerCase();
      if (!title) {
        return { error: lang === 'en' ? 'Give the task id, or a few words of its title.' : 'محتاج رقم المهمة أو جزء من عنوانها.' };
      }
      const mine = (await visibleTasks(user)).filter(
        (t) => assigneesOf(t).includes(user.id) && !isSettledStage(dept(t), t.stage)
      );
      const matches = mine.filter((t) => t.title.toLowerCase().includes(title));
      if (matches.length === 0) {
        return {
          error:
            lang === 'en'
              ? `No open task of yours matches "${input.title}".`
              : `مفيش مهمة مفتوحة عليك باسم «${input.title}».`,
        };
      }
      if (matches.length > 1) {
        return {
          ambiguous: true,
          candidates: await Promise.all(matches.slice(0, 6).map((t) => shapeTask(t, lang))),
          note: lang === 'en' ? 'More than one task matches — ask which one.' : 'أكتر من مهمة متطابقة — اسأل يقصد مين.',
        };
      }
      task = matches[0];
    }
    if (!task) return { error: lang === 'en' ? 'Task not found.' : 'المهمة غير موجودة.' };
    if (!assigneesOf(task).includes(user.id)) {
      return {
        error:
          lang === 'en'
            ? "Only the person it is assigned to can update this task's status through chat."
            : 'بس الشخص المُسندة إليه المهمة يقدر يحدّث حالتها من الشات.',
      };
    }

    // Saying "خلصت" / "بدأت" to the assistant already answers the assignment
    // question a manager would otherwise have to wait on — accept it first if
    // it is still pending, so the start/submit gate below does not block them
    // on a step they just did in words.
    const assignment = assignmentFor(task, user.id);
    if (assignment && assignment.status !== 'accepted') {
      await fetch(`${selfOrigin()}/api/tasks/${task.id}/assignment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...internalHeaders(user) },
        body: JSON.stringify({ action: 'accept' }),
      }).catch(() => {});
    }

    const path = status === 'done' ? 'submit' : 'start';
    const body = status === 'done' ? { note: String(input.note || '').trim().slice(0, 2000) } : {};
    const response = await fetch(`${selfOrigin()}/api/tasks/${task.id}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...internalHeaders(user) },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = typeof payload?.error === 'string' ? payload.error : 'task_failed';
      const messages = {
        forbidden: { ar: 'غير مسموح تغيّر المهمة دي دلوقتي.', en: 'Not allowed to change this task right now.' },
        submission_empty: {
          ar: 'قول باختصار عملت فيها إيه — «خلصت» لوحدها ما تكفي للتسليم.',
          en: 'Say in a few words what was done — "done" alone is not enough to hand it in.',
        },
        task_archived: { ar: 'المهمة دي مؤرشَفة.', en: 'This task is archived.' },
        not_found: { ar: 'المهمة غير موجودة.', en: 'Task not found.' },
      };
      return { error: messages[code]?.[lang] ?? (lang === 'en' ? 'Could not update the task.' : 'مقدرش أحدّث المهمة.') };
    }
    return { updated: true, status, task: await shapeTask(payload.task, lang) };
  },

  async recent_activity(input, user, lang) {
    if (!can(user, PERMISSIONS.USERS_VIEW)) return { error: DENIED.activity[lang] };

    const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 60);
    const entries = (await find(
      'activity',
      (entry) => organizationOf(entry) === organizationOf(user)
    ))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, limit);

    return {
      activity: await Promise.all(
        entries.map(async (entry) => ({
          who: await nameOf(entry.actorId),
          action: entry.action,
          what: entry.meta?.name ?? entry.meta?.title ?? null,
          at: entry.createdAt,
        }))
      ),
    };
  },
};

/** Runs one tool call. Never throws — the model gets the error as a result. */
export async function runTool(name, input, user, lang = 'ar') {
  // Projects tools resolve what this person may see before reading anything,
  // exactly as the HTTP routes do — the assistant is not a wider door.
  if (PROJECT_TOOL_LABELS[name]) {
    try {
      return await runProjectTool(name, input, user);
    } catch (err) {
      console.error(`[assistant] project tool ${name} failed:`, err);
      return { error: 'That tool failed. Try a different phrasing of the question.' };
    }
  }

  const executor = EXECUTORS[name] ?? APP_DATA_EXECUTORS[name];
  if (!executor) return { error: `Unknown tool: ${name}` };
  try {
    return await executor(input ?? {}, user, lang);
  } catch (err) {
    console.error(`[assistant] tool ${name} failed:`, err);
    return { error: 'That tool failed. Try a different phrasing of the question.' };
  }
}

/** Shown in the UI while each tool runs. */
export const TOOL_LABELS = {
  ...PROJECT_TOOL_LABELS,
  list_apps: { ar: 'يراجع تطبيقات المساحة', en: 'Checking the app registry' },
  list_departments: { ar: 'يراجع الأقسام ومراحلها', en: 'Checking departments and stages' },
  search_tasks: { ar: 'يبحث في المهام', en: 'Searching tasks' },
  task_summary: { ar: 'يحسب أرقام اللوحة', en: 'Crunching board numbers' },
  decision_brief: { ar: 'يربط مؤشرات الشركة ويحلّل الأولويات', en: 'Connecting company signals' },
  list_team: { ar: 'يراجع أسماء الفريق', en: 'Checking the team directory' },
  create_task: { ar: 'يضيف المهمة', en: 'Creating the task' },
  update_task_status: { ar: 'يحدّث حالة المهمة', en: 'Updating the task status' },
  recent_activity: { ar: 'يقرأ سجل الحركة', en: 'Reading the activity log' },
  ...APP_DATA_LABELS,
};

/** Source chips shown under the final answer; no raw payload is sent to the UI. */
export function toolSources(name, output, lang = 'ar') {
  if (output?.error) return [];
  if (name === 'decision_brief') return Array.isArray(output?.sources) ? output.sources : [];
  const projectSource = PROJECT_TOOL_SOURCES[name];
  if (projectSource) return [projectSource[lang === 'en' ? 'en' : 'ar']];

  const sources = {
    list_apps: lang === 'en' ? 'App registry' : 'سجل التطبيقات',
    list_departments: lang === 'en' ? 'Departments' : 'هيكل الأقسام',
    search_tasks: lang === 'en' ? 'Task board' : 'لوحة المهام',
    task_summary: lang === 'en' ? 'Task board' : 'لوحة المهام',
    list_team: lang === 'en' ? 'Team directory' : 'دليل الفريق',
    recent_activity: lang === 'en' ? 'Audit log' : 'سجل الحركة',
    insights_metrics: 'Insights Hub',
    support_metrics: 'Support Analytics',
  };
  return sources[name] ? [sources[name]] : [];
}

// Referenced by the system prompt builder for stage listings.
export { getStages };

export const ID_TEMPLATE = 'instructional_designer';

const commonFields = [
  { id: 'attitude', section: 'attitude', ar: 'السلوك المهني', en: 'Attitude', type: 'text' },
  { id: 'impression', section: 'impression', ar: 'الانطباع العام', en: 'Impression', type: 'text' },
];

function loadProfiles(raw) {
  if (!raw?.trim()) return { managerDepartmentId: null, people: new Map(), assignments: new Map() };
  try {
    const { managerDepartmentId, employees, assignments: configuredAssignments = [] } = JSON.parse(raw);
    const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
    if (!positiveId(managerDepartmentId) || !Array.isArray(employees)) throw new Error();
    const people = new Map();
    for (const { odooId, fields } of employees) {
      if (!positiveId(odooId) || people.has(odooId) || !Array.isArray(fields) || !fields.length) throw new Error();
      const ids = new Set(commonFields.map(({ id }) => id));
      const definitions = fields.map(({ id, ar, en, type, group }) => {
        if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id) || ids.has(id)) throw new Error();
        if (typeof ar !== 'string' || !ar.trim() || typeof en !== 'string' || !en.trim()) throw new Error();
        if (!['text', 'count'].includes(type) || (group !== undefined && !['development', 'implementation'].includes(group))) throw new Error();
        ids.add(id);
        return { id, ar, en, type, group, section: 'productivity' };
      });
      people.set(odooId, definitions);
    }
    const assignments = new Map([...people.keys()].map((odooId) => [odooId, { templateIds: [ID_TEMPLATE], aliases: [] }]));
    const allowedTemplates = new Set([ID_TEMPLATE, 'learning_moderator', 'learning_video_editor']);
    const seen = new Set();
    for (const { odooId, templateIds = [], aliases = [] } of configuredAssignments) {
      if (!positiveId(odooId) || seen.has(odooId) || !Array.isArray(templateIds) || !Array.isArray(aliases)) throw new Error();
      if (!templateIds.every((id) => allowedTemplates.has(id))
        || !aliases.every((name) => typeof name === 'string' && name.trim())) throw new Error();
      seen.add(odooId);
      assignments.set(odooId, {
        templateIds: [...new Set([...(assignments.get(odooId)?.templateIds ?? []), ...templateIds])],
        aliases,
      });
    }
    return { managerDepartmentId, people, assignments };
  } catch {
    throw new Error('KPI_ID_PRODUCTIVITY_PROFILES_JSON must contain valid Odoo employees and assessment fields.');
  }
}

export const idAssessmentProfiles = loadProfiles(process.env.KPI_ID_PRODUCTIVITY_PROFILES_JSON);

export function idAssessmentFields(odooId) {
  return [...(idAssessmentProfiles.people.get(odooId) ?? []), ...commonFields];
}

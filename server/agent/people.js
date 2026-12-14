/**
 * People by name, for the agent: «مي», "Mai", "mai.ahmed@…" all find Mai —
 * across Arabic and English (shared/personMatch.js), over the account name,
 * the e-mail and the Arabic and English names on the person's HR file.
 *
 * Only people the asking person may see in the team directory are searched
 * (the same rule as list_team), and e-mails are shown only to those who may
 * view users. Several matches come back as a question to ask, not a guess.
 *
 * Many employees have no Qodo account at all: for those who may read HR, the
 * HR files (HR sheet, Odoo, fingerprint devices) are searched as well, so
 * «محمد عطيه» is found as "Mohamed Attya" with his employee code.
 */

import { find } from '../store.js';
import { organizationState } from '../hrModule.js';
import { visiblePeople } from '../taskAccess.js';
import { PERMISSIONS, can, isActiveUser } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import { DEFAULT_DEPARTMENT, getDepartment } from '../../shared/departments.js';
import { matchPeople } from '../../shared/personMatch.js';
import { searchPeople } from '../hr/attendance.js';
import { nameDirectory, personByName } from './names.js';

/** Everyone the viewer may see, each with every name they go by. */
export async function peopleDirectory(viewer) {
  const organizationId = organizationOf(viewer);
  const visible = visiblePeople(viewer, await find('users', (person) => isActiveUser(person) && organizationOf(person) === organizationId));
  // Everyone can find themselves, whatever limits their directory.
  const users = visible.some((person) => person.id === viewer.id) ? visible : [...visible, viewer];
  const state = await organizationState(organizationId).catch(() => null);
  const hrNames = new Map();
  for (const profile of state?.profiles?.values() ?? []) {
    if (profile.linkedUserId) hrNames.set(profile.linkedUserId, [profile.nameArabic, profile.nameEnglish].filter(Boolean));
  }
  return users.map((person) => ({ id: person.id, user: person, names: [person.name, person.email, ...(hrNames.get(person.id) ?? [])].filter(Boolean) }));
}

/** Match a typed name against the viewer's directory. */
export async function findPeople(viewer, query) {
  return matchPeople(query, await peopleDirectory(viewer));
}

export function peopleTools() {
  return [
    {
      name: 'find_people',
      title: 'Find a person by name',
      description:
        'Find who someone means by a name, in Arabic or English or both («مي» finds Mai Ahmed and May Fathy; "Mohamed" finds «محمد»), ' +
        'or by e-mail. Call it whenever the person names someone, before reading their tasks or acting for them. ' +
        'If it returns more than one match (ambiguous: true), ask which one they mean — list the names with department and title — ' +
        'and do not pick one yourself. Use the exact name (or e-mail) it returns in the next tool.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'The name as the person wrote it, or an e-mail.' } },
        required: ['name'],
      },
      async run(args, { user }) {
        const showEmail = can(user, PERMISSIONS.USERS_VIEW);
        const { matches, ambiguous } = await findPeople(user, String(args?.name ?? '').slice(0, 120));
        const directory = await nameDirectory(user).catch(() => null);
        // How the name is written in each language (HR's spelling, or the owner's correction): never transliterate it yourself.
        const spelled = (query) => {
          const person = personByName(directory, query);
          return person ? { ...(person.ar ? { nameAr: person.ar } : {}), ...(person.en ? { nameEn: person.en } : {}) } : {};
        };
        const people = matches.map((match) => ({
          name: match.user.name,
          ...spelled({ userId: match.user.id }),
          otherNames: match.names.filter((name) => name !== match.user.name && !String(name).includes('@')),
          department: getDepartment(match.user.department ?? DEFAULT_DEPARTMENT)?.ar ?? '',
          title: match.user.title ?? '',
          ...(showEmail ? { email: match.user.email } : {}),
          isYou: match.user.id === user.id,
        }));
        // Employees without a Qodo account live only in HR: look there too, when Qodo has no clear answer.
        let files = [];
        if (!people.length || ambiguous) {
          const linked = new Set(matches.map((match) => match.user.id));
          const found = await searchPeople(user, String(args?.name ?? '').slice(0, 120), 6).catch(() => ({ matches: [] }));
          const strong = (found.matches ?? []).filter((row) => row.score >= 70);
          const top = strong[0]?.score ?? 0;
          files = strong
            .filter((row) => row.score >= top - 2 && !(row.linkedUserId && linked.has(row.linkedUserId)))
            .map((row) => ({
              name: row.nameArabic || row.nameEnglish,
              ...spelled({ code: row.employeeCode, name: row.nameEnglish || row.nameArabic }),
              otherNames: [row.nameEnglish, row.nameArabic].filter((name) => name && name !== (row.nameArabic || row.nameEnglish)),
              department: row.department ?? '',
              title: row.title ?? '',
              employeeCode: row.employeeCode,
              hrFileOnly: true,
            }));
        }
        const all = [...people, ...files];
        const unsure = all.length > 1 && (ambiguous || !people.length);
        return {
          query: args?.name,
          matches: all,
          ambiguous: unsure,
          note: all.length === 0
            ? 'Nobody you can see goes by this name, in Qodo or in the HR files. Say so, and offer to look by department or show the team.'
            : unsure
              ? 'More than one person: ask which one they mean before going on.'
              : files.length
                ? 'One employee, found in the HR files (no Qodo account): use hr_employee_profile with this employeeCode for attendance, leave and the profile. They cannot be assigned Qodo tasks.'
                : 'One person: go on with this exact name.',
        };
      },
    },
  ];
}

/**
 * People by name, for the agent: «مي», "Mai", "mai.ahmed@…" all find Mai —
 * across Arabic and English (shared/personMatch.js), over the account name,
 * the e-mail and the Arabic and English names on the person's HR file.
 *
 * Only people the asking person may see in the team directory are searched
 * (the same rule as list_team), and e-mails are shown only to those who may
 * view users. Several matches come back as a question to ask, not a guess.
 */

import { find } from '../store.js';
import { organizationState } from '../hrModule.js';
import { visiblePeople } from '../taskAccess.js';
import { PERMISSIONS, can, isActiveUser } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import { DEFAULT_DEPARTMENT, getDepartment } from '../../shared/departments.js';
import { matchPeople } from '../../shared/personMatch.js';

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
        const people = matches.map((match) => ({
          name: match.user.name,
          otherNames: match.names.filter((name) => name !== match.user.name && !String(name).includes('@')),
          department: getDepartment(match.user.department ?? DEFAULT_DEPARTMENT)?.ar ?? '',
          title: match.user.title ?? '',
          ...(showEmail ? { email: match.user.email } : {}),
          isYou: match.user.id === user.id,
        }));
        return {
          query: args?.name,
          matches: people,
          ambiguous,
          note: people.length === 0
            ? 'Nobody you can see goes by this name. Say so, and offer to look by department or show the team.'
            : ambiguous
              ? 'More than one person: ask which one they mean before going on.'
              : 'One person: go on with this exact name.',
        };
      },
    },
  ];
}

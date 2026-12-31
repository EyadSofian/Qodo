import { organizationOf, sameOrganization } from '../../shared/organization.js';
import { can, PERMISSIONS } from '../../shared/permissions.js';
import { find } from '../store.js';
import { organizationState } from '../hrModule.js';
import { odooResolver } from './odooHR.js';
import { odooEmployeeIndex } from './odooPeople.js';
import { ownOdooEmployee } from './teamReach.js';

export async function directTaskManager(user) {
  const index = await odooEmployeeIndex({ timeoutMs: 6000, allowStale: false });
  if (!index) return null;

  const { profiles } = await organizationState(organizationOf(user));
  const linkedProfiles = [...profiles.values()].filter((profile) => profile.linkedUserId);
  // Access to private work requires a code or verified work email match.
  const resolver = odooResolver(linkedProfiles, {
    ...index, byName: new Map(), byPersonName: new Map(),
  });
  const employee = ownOdooEmployee(user, linkedProfiles, resolver, index);
  const manager = index.byId.get(employee?.parent_id?.[0]);
  if (!employee?.active || !manager?.active || manager.id === employee.id) return null;

  const accounts = await find('users', (account) =>
    account.id !== user.id && sameOrganization(user, account) && can(account, PERMISSIONS.TASKS_VIEW)
  );
  const matches = accounts.filter((account) =>
    ownOdooEmployee(account, linkedProfiles, resolver, index)?.id === manager.id
  );
  return matches.length === 1 ? matches[0] : null;
}

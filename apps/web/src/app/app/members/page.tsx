import { redirect } from 'next/navigation';

import { assignableRoles, canManageRole, hasPermission } from '@bastion/auth';
import { listMembershipCandidates, listOrganizationMembers } from '@bastion/db';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function MembersPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const actorRole = session.role;
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  const members = await listOrganizationMembers(runtime.database, session, organizationId);
  const canAdd = hasPermission(actorRole, 'members:add');
  const canAdministerDevelopmentIdentities = canAdd && runtime.config.developmentAuthEnabled;
  const candidates = canAdministerDevelopmentIdentities
    ? await listMembershipCandidates(runtime.database, session, organizationId, true)
    : [];
  const roles = assignableRoles(actorRole);
  const { error } = await searchParams;

  return (
    <>
      <p className="eyebrow">Tenant administration</p>
      <h1>Members</h1>
      {error !== undefined ? <p role="alert">The membership operation was rejected.</p> : null}
      {canAdministerDevelopmentIdentities && candidates.length > 0 ? (
        <section>
          <h2>Add an existing development user</h2>
          <form action="/api/control-plane/members/add" method="post">
            <label htmlFor="userId">User</label>
            <select id="userId" name="userId" required>
              <option value="">Select a user</option>
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.displayName}
                </option>
              ))}
            </select>
            <label htmlFor="newRole">Role</label>
            <select id="newRole" name="role" defaultValue="viewer" required>
              {roles.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </select>
            <button type="submit">Add member</button>
          </form>
        </section>
      ) : null}
      <div className="card-list">
        {members.map((member) => {
          const mayManage = canManageRole(actorRole, member.role);
          return (
            <section key={member.id}>
              <h2>{member.displayName}</h2>
              <p>{member.normalizedEmail}</p>
              <p>
                Role: {member.role} · Status: {member.status}
              </p>
              {hasPermission(actorRole, 'members:change_role') && mayManage ? (
                <form
                  action="/api/control-plane/members/role"
                  method="post"
                  className="inline-form"
                >
                  <input type="hidden" name="membershipId" value={member.id} />
                  <label htmlFor={`role-${member.id}`}>Change role</label>
                  <select id={`role-${member.id}`} name="role" defaultValue={member.role} required>
                    {roles.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                  <button type="submit">Save role</button>
                </form>
              ) : null}
              {hasPermission(actorRole, 'members:change_status') && mayManage ? (
                <form
                  action="/api/control-plane/members/status"
                  method="post"
                  className="inline-form"
                >
                  <input type="hidden" name="membershipId" value={member.id} />
                  <input
                    type="hidden"
                    name="status"
                    value={member.status === 'active' ? 'inactive' : 'active'}
                  />
                  <button type="submit" className="secondary">
                    {member.status === 'active' ? 'Disable membership' : 'Reactivate membership'}
                  </button>
                </form>
              ) : null}
            </section>
          );
        })}
      </div>
    </>
  );
}

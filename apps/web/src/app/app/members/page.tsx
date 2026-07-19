import { redirect } from 'next/navigation';

import { assignableRoles, canManageRole, hasPermission } from '@bastion/auth';
import {
  listMembershipCandidates,
  listOrganizationInvitations,
  listOrganizationMembers,
} from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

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
  const invitationAdministrationEnabled =
    runtime.config.humanAuthenticationMode === 'password' &&
    hasPermission(actorRole, 'invitations:view');
  const invitations = invitationAdministrationEnabled
    ? await listOrganizationInvitations(runtime.database, session, organizationId)
    : [];
  const { error } = await searchParams;

  return (
    <>
      <PageHeader
        eyebrow="Organization"
        title="Members"
        description={
          <p>
            Manage active organization access through centrally enforced roles and membership
            status.
          </p>
        }
      />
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
      {runtime.config.humanAuthenticationMode === 'password' &&
      hasPermission(actorRole, 'invitations:create') ? (
        <section className="settings-card">
          <h2>Invite a member</h2>
          <p>
            Invitations are email-bound, expire automatically, and never disclose their token here.
          </p>
          <form action="/api/control-plane/invitations/create" method="post">
            <label htmlFor="invite-email">Work email</label>
            <input id="invite-email" name="email" required type="email" />
            <label htmlFor="invite-role">Role</label>
            <select defaultValue="viewer" id="invite-role" name="role" required>
              {roles.map((role) => (
                <option key={role} value={role}>
                  {role.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
            <button type="submit">Send invitation</button>
          </form>
        </section>
      ) : null}
      {invitationAdministrationEnabled ? (
        <section>
          <h2>Invitations</h2>
          {invitations.length === 0 ? (
            <p>No invitations have been issued.</p>
          ) : (
            <div className="table-shell">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((invitation) => (
                    <tr key={invitation.id}>
                      <td>{invitation.normalizedEmail}</td>
                      <td>{invitation.role.replaceAll('_', ' ')}</td>
                      <td>
                        <StatusBadge status={invitation.state}>{invitation.state}</StatusBadge>
                      </td>
                      <td>
                        {invitation.state === 'pending' ? (
                          <div className="inline-actions">
                            {hasPermission(actorRole, 'invitations:resend') ? (
                              <form action="/api/control-plane/invitations/resend" method="post">
                                <input name="invitationId" type="hidden" value={invitation.id} />
                                <button type="submit">Resend</button>
                              </form>
                            ) : null}
                            {hasPermission(actorRole, 'invitations:revoke') ? (
                              <form action="/api/control-plane/invitations/revoke" method="post">
                                <input name="invitationId" type="hidden" value={invitation.id} />
                                <button className="danger" type="submit">
                                  Revoke
                                </button>
                              </form>
                            ) : null}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
      <div className="table-shell">
        <table className="data-table">
          <thead>
            <tr>
              <th>Member</th>
              <th>Role</th>
              <th>Status</th>
              <th>Administration</th>
            </tr>
          </thead>
          <tbody>
            {members.map((member) => {
              const mayManage = canManageRole(actorRole, member.role);
              return (
                <tr key={member.id}>
                  <td>
                    <span className="table-primary">{member.displayName}</span>
                    <span className="table-secondary">{member.normalizedEmail}</span>
                  </td>
                  <td>{member.role.replaceAll('_', ' ')}</td>
                  <td>
                    <StatusBadge status={member.status} />
                  </td>
                  <td>
                    {hasPermission(actorRole, 'members:change_role') && mayManage ? (
                      <form
                        action="/api/control-plane/members/role"
                        method="post"
                        className="inline-form"
                      >
                        <input type="hidden" name="membershipId" value={member.id} />
                        <label htmlFor={`role-${member.id}`}>Change role</label>
                        <select
                          id={`role-${member.id}`}
                          name="role"
                          defaultValue={member.role}
                          required
                        >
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
                        <button
                          type="submit"
                          className={member.status === 'active' ? 'danger' : 'secondary'}
                        >
                          {member.status === 'active'
                            ? 'Disable membership'
                            : 'Reactivate membership'}
                        </button>
                      </form>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

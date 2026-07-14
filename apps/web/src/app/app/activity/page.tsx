import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listAdministrativeActivity } from '@bastion/db';
import { activityPageSchema } from '@bastion/shared';
import { EmptyState, PageHeader } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function ActivityPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ page?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'activity:view')) redirect('/app');
  const query = await searchParams;
  const page = activityPageSchema.catch(1).parse(query.page);
  const activity = await listAdministrativeActivity(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
    page,
  );

  return (
    <>
      <PageHeader
        eyebrow="Organization"
        title="Administrative activity"
        description={
          <p>
            Human configuration events only. This is not runtime agent activity, execution history,
            or authorization telemetry.
          </p>
        }
      />
      {activity.items.length === 0 ? (
        <EmptyState title="No administrative activity">
          Successful organization changes will appear here.
        </EmptyState>
      ) : (
        <div className="table-shell">
          <table className="data-table">
            <thead>
              <tr>
                <th>Event</th>
                <th>Actor</th>
                <th>Details</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {activity.items.map((item, index) => (
                <tr key={`${item.occurredAt.toISOString()}-${item.eventType}-${index}`}>
                  <td>
                    <span className="table-primary">{item.label}</span>
                  </td>
                  <td>{item.actorDisplayName}</td>
                  <td>{item.details ?? 'No additional details'}</td>
                  <td className="timestamp">
                    <time dateTime={item.occurredAt.toISOString()}>
                      {item.occurredAt.toLocaleString()}
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Administrative activity pages" className="pagination">
        {activity.page > 1 ? (
          <Link href={`/app/activity?page=${activity.page - 1}`}>Previous</Link>
        ) : null}
        {activity.hasNextPage ? (
          <Link href={`/app/activity?page=${activity.page + 1}`}>Next</Link>
        ) : null}
      </nav>
    </>
  );
}

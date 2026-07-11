import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listAdministrativeActivity } from '@bastion/db';
import { activityPageSchema } from '@bastion/shared';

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
      <p className="eyebrow">Control-plane administration</p>
      <h1>Administrative Activity</h1>
      <p>
        This list contains human administrative configuration events only. It is not runtime agent
        activity or authorization history.
      </p>
      <div className="card-list">
        {activity.items.map((item, index) => (
          <section key={`${item.occurredAt.toISOString()}-${item.eventType}-${index}`}>
            <h2>{item.label}</h2>
            <p>
              {item.actorDisplayName} ·{' '}
              <time dateTime={item.occurredAt.toISOString()}>
                {item.occurredAt.toLocaleString()}
              </time>
            </p>
            {item.details === undefined ? null : <p>{item.details}</p>}
          </section>
        ))}
      </div>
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

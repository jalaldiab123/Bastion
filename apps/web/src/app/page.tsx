import { redirect } from 'next/navigation';

import { currentPageSession } from '../server/page-session';

export default async function HomePage() {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  redirect(session.activeOrganization === undefined ? '/onboarding' : '/app');
}

import Link from 'next/link';
import { redirect } from 'next/navigation';

import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';

export const dynamic = 'force-dynamic';

export default async function DeveloperIntegrationPage() {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');

  return (
    <>
      <PageHeader
        eyebrow="Developer integration"
        title="Connect an agent to Bastion"
        description={
          <p>
            Use a server-side SDK to request authorization and report execution lifecycle state.
            SDKs never execute your tools, and credentials must remain in your server-side secret
            manager.
          </p>
        }
      />
      <section className="panel">
        <div className="panel-header">
          <div>
            <StatusBadge status="active">Private pre-release</StatusBadge>
            <h2>Choose a server runtime</h2>
          </div>
        </div>
        <div className="metric-grid">
          <article className="metric-card">
            <span>TypeScript / Node.js</span>
            <strong>@bastion/sdk</strong>
            <p>Node.js 24.17 or newer in the Node 24 line.</p>
          </article>
          <article className="metric-card">
            <span>Python</span>
            <strong>bastion-agent-sdk</strong>
            <p>CPython 3.11 through 3.14, with synchronous and asynchronous clients.</p>
          </article>
        </div>
      </section>
      <section className="panel">
        <div className="panel-header">
          <h2>Governed lifecycle</h2>
        </div>
        <ol className="timeline-list">
          <li>Request authorization with a durable idempotency key.</li>
          <li>Honor allow, deny, or wait for a human approval result.</li>
          <li>Execute the customer-owned tool only in your own application.</li>
          <li>Report execution start and one terminal result to Bastion.</li>
        </ol>
        <p className="callout">
          Retries to Bastion reuse the exact request bytes and idempotency key. The SDK never
          retries a customer-owned external side effect and cannot provide exactly-once external
          execution.
        </p>
      </section>
      <section className="panel">
        <div className="panel-header">
          <h2>Credential safety</h2>
        </div>
        <ul className="detail-list">
          <li>Create a dedicated credential from the relevant agent page.</li>
          <li>Store the one-time value in a server-side secret manager.</li>
          <li>Never place it in browser code, command arguments, source control, or logs.</li>
          <li>Rotate or revoke the credential from the agent control page.</li>
        </ul>
        <p>
          <Link href="/app/agents">Open agents</Link> to register an identity and issue a
          credential.
        </p>
      </section>
    </>
  );
}

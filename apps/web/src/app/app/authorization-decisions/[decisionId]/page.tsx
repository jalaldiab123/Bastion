import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getAuthorizationDecision } from '@bastion/db';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function AuthorizationDecisionPage({
  params,
}: Readonly<{ params: Promise<{ decisionId: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'authorization_decisions:view')) redirect('/app');
  const { decisionId } = await params;
  let decision;
  try {
    decision = await getAuthorizationDecision(
      getWebRuntime().database,
      session,
      session.activeOrganization.id,
      decisionId,
    );
  } catch {
    notFound();
  }

  return (
    <>
      <p className="eyebrow">Read-only runtime evidence</p>
      <h1>Authorization Decision</h1>
      <p>
        <Link href="/app/authorization-decisions">Back to authorization decisions</Link>
      </p>
      <section>
        <h2>{decision.effect}</h2>
        <dl>
          <dt>Decision ID</dt>
          <dd>{decision.decisionId}</dd>
          <dt>Request ID</dt>
          <dd>{decision.requestId}</dd>
          <dt>Agent</dt>
          <dd>{decision.agentDisplayName}</dd>
          <dt>Environment</dt>
          <dd>{decision.environmentName}</dd>
          <dt>Tool and action</dt>
          <dd>
            {decision.tool} / {decision.action}
          </dd>
          <dt>Resource type</dt>
          <dd>{decision.resourceType ?? 'Not supplied'}</dd>
          <dt>Reason</dt>
          <dd>{decision.reasonCode}</dd>
          <dt>Engine version</dt>
          <dd>{decision.engineVersion}</dd>
          <dt>Decided at</dt>
          <dd>
            <time dateTime={decision.decidedAt.toISOString()}>
              {decision.decidedAt.toLocaleString()}
            </time>
          </dd>
        </dl>
        {decision.defaulted ? <p>Default deny applied.</p> : null}
        {decision.systemFailure ? (
          <p>Bastion failed closed due to a policy-system failure.</p>
        ) : null}
      </section>
      <section>
        <h2>Evaluated policy versions</h2>
        {decision.policySnapshot.length === 0 ? <p>No policy version was evaluated.</p> : null}
        <ul>
          {decision.policySnapshot.map((policy) => (
            <li key={policy.policyVersionId}>
              {policy.policyKey} v{policy.policyVersion} · version {policy.policyVersionId}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Matched rules</h2>
        {decision.matchedRules.length === 0 ? <p>No rule matched.</p> : null}
        <ul>
          {decision.matchedRules.map((rule) => (
            <li key={`${rule.policyVersionId}:${rule.ruleKey}`}>
              {rule.policyKey} v{rule.policyVersion} / {rule.ruleKey}: {rule.effect} (
              {rule.reasonCode})
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

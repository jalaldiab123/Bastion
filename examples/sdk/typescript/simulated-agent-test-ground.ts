/**
 * Simulated AI support-agent test ground (NO real money, NO payment
 * provider, NO LLM: a deterministic scripted fake agent, structured so a
 * real model could be plugged in later behind `proposeRefund`).
 *
 * It boots the REAL gateway (Fastify `listen`, not inject) wired exactly
 * like apps/gateway/src/start.ts against a local Postgres, seeds a fresh
 * org/agent with one agent-scoped and one executor-scoped credential plus
 * the seeded SUPPORT_REFUND_POLICY, then drives 8 scenarios through the
 * shipped TypeScript SDKs and writes a readable markdown report.
 *
 * Prerequisites: local Postgres migrated (see docs/QUICKSTART... / README),
 * packages built (`pnpm build:packages`), gateway built or run via tsx.
 * Env: DATABASE_URL (required), TEST_GROUND_PORT (default 3101),
 * TEST_GROUND_REPORT (default docs/SIMULATED_AGENT_TEST_GROUND.md).
 * Tokens and issued references are never printed.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { issueSessionToken } from '@bastion/auth';
import {
  authenticateAgentCredential,
  authorizeAgentAction,
  createAgent,
  createDatabase,
  createDevelopmentSession,
  createOrganization,
  createPolicy,
  getAgentApprovalStatus,
  getPolicyDraft,
  issueAgentCredential,
  publishPolicyVersion,
  resolveApprovalRequest,
  resolveSession,
  updatePolicyDraft,
  users,
  type DatabaseRuntime,
} from '@bastion/db';
import type { GatewayConfig } from '@bastion/config';
import { createLogger } from '@bastion/observability';
import { SUPPORT_REFUND_POLICY } from '@bastion/policy-engine';

import {
  AuthenticationError,
  BastionClient,
  BastionExecutorClient,
  ConflictError,
  ValidationError,
} from '@bastion/sdk';

import { buildServer } from '../../../apps/gateway/src/app.js';
import {
  completeExecutionAuthorization,
  issueExecutionAuthorization,
  redeemExecutionAuthorization,
} from '@bastion/db';

/** Deterministic fake agent: a real LLM/tool caller could replace this. */
function proposeRefund(amountCents: number, orderEligible: boolean) {
  return {
    action: 'issue_refund',
    attributes: {
      amount_cents: amountCents,
      currency: 'USD',
      order_eligible: orderEligible,
    },
    resourceType: 'support_refund',
    schemaVersion: 1 as const,
    tool: 'support_refund',
  };
}

type Row = Readonly<{
  detail: string;
  executor: string;
  name: string;
  n: number;
  pass: boolean;
  proposed: string;
  bastion: string;
}>;

function errorLabel(error: unknown): string {
  if (error instanceof AuthenticationError) return 'AuthenticationError (401)';
  if (error instanceof ConflictError) return 'ConflictError (409)';
  if (error instanceof ValidationError) return 'ValidationError (client-side, no request sent)';
  if (error instanceof Error) return `${error.name}`;
  return 'unknown error';
}

const databaseUrl = process.env['DATABASE_URL'] ?? '';
if (!databaseUrl) throw new Error('DATABASE_URL is required (local Postgres, migrations applied)');
const port = Number(process.env['TEST_GROUND_PORT'] ?? '3101');
const baseUrl = `http://127.0.0.1:${port}`;
const reportPath = process.env['TEST_GROUND_REPORT'] ?? 'docs/SIMULATED_AGENT_TEST_GROUND.md';

const config: GatewayConfig = Object.freeze({
  approvalPendingTtlSeconds: 3_600,
  approvalStatusRateLimitRequests: 120,
  approvalStatusRateLimitWindowSeconds: 60,
  authorizationRateLimitRequests: 100,
  authorizationRateLimitWindowSeconds: 60,
  deploymentEnvironment: 'test',
  executionStartTtlSeconds: 900,
  executionStatusRateLimitRequests: 120,
  executionStatusRateLimitWindowSeconds: 60,
  executionWriteRateLimitRequests: 60,
  executionWriteRateLimitWindowSeconds: 60,
  environment: 'test',
  host: '127.0.0.1',
  logLevel: 'silent',
  port,
  requestTimeoutMs: 10_000,
  shutdownGracePeriodMs: 15_000,
  trustedProxyCidrs: Object.freeze([]),
});

const database: DatabaseRuntime = createDatabase({
  connectionTimeoutMs: 3_000,
  databaseUrl,
  idleTimeoutMs: 30_000,
  poolMax: 10,
  tlsMode: 'disable',
});
const rows: Row[] = [];
const push = (row: Row) => rows.push(row);

// --- Seed a fresh tenant (same helpers the integration suites use) ---
const now = new Date();
const userId = randomUUID();
await database.db.insert(users).values({
  createdAt: now,
  displayName: 'Test Ground Owner',
  id: userId,
  identityProvider: 'development',
  identitySubject: userId,
  normalizedEmail: `${userId}@example.test`,
  status: 'active',
  updatedAt: now,
});
const issuedSession = issueSessionToken();
await createDevelopmentSession(
  database,
  {
    displayName: 'Test Ground Owner',
    normalizedEmail: `${userId}@example.test`,
    provider: 'development',
    subject: userId,
    userId,
    userStatus: 'active',
  },
  issuedSession,
  `testground-session-${randomUUID()}`,
);
const initialContext = await resolveSession(database, issuedSession.rawToken);
if (initialContext === null) throw new Error('Test ground session failed');
const organization = await createOrganization(
  database,
  initialContext,
  { name: 'Test Ground Org', slug: `testground-${randomUUID()}` },
  `testground-org-${randomUUID()}`,
);
const context = await resolveSession(database, issuedSession.rawToken);
if (context === null || context.activeOrganization?.id !== organization.organizationId) {
  throw new Error('Test ground tenant context failed');
}
const agentId = await createAgent(
  database,
  context,
  organization.organizationId,
  {
    description: 'Deterministic simulated support agent (test ground)',
    displayName: 'Test Ground Agent',
    environmentId: organization.environmentId,
    key: `testground-${randomUUID()}`,
  },
  `testground-agent-${randomUUID()}`,
);
const policyId = await createPolicy(
  database,
  context,
  organization.organizationId,
  {
    description: 'Synthetic support refunds; no real money.',
    displayName: 'Support refund controls',
    environmentId: organization.environmentId,
    key: 'support-refund-controls',
  },
  `testground-policy-${randomUUID()}`,
);
const draft = await getPolicyDraft(database, context, organization.organizationId, policyId);
if (draft === null) throw new Error('Test ground policy draft missing');
const revision = await updatePolicyDraft(
  database,
  context,
  organization.organizationId,
  {
    document: JSON.stringify(SUPPORT_REFUND_POLICY),
    expectedRevision: draft.draftRevision,
    policyId,
    versionId: draft.id,
  },
  `testground-policy-update-${randomUUID()}`,
);
await publishPolicyVersion(
  database,
  context,
  organization.organizationId,
  policyId,
  draft.id,
  revision,
  `testground-policy-publish-${randomUUID()}`,
);
const agentCredential = await issueAgentCredential(
  database,
  context,
  organization.organizationId,
  { agentId, credentialScope: 'agent', expiresAt: null, label: 'test ground agent' },
  `testground-cred-agent-${randomUUID()}`,
);
const executorCredential = await issueAgentCredential(
  database,
  context,
  organization.organizationId,
  { agentId, credentialScope: 'executor', expiresAt: null, label: 'test ground executor' },
  `testground-cred-executor-${randomUUID()}`,
);

// --- Boot the REAL gateway, wired like start.ts, LISTENING (not inject) ---
const execRate = {
  maximumRequests: config.executionWriteRateLimitRequests,
  windowSeconds: config.executionWriteRateLimitWindowSeconds,
} as const;
const server = buildServer({
  authenticateAgent: (rawToken) => authenticateAgentCredential(database, rawToken),
  authorizeAgent: ({ body, idempotencyKey, rawToken }) =>
    authorizeAgentAction(
      database,
      rawToken,
      idempotencyKey,
      body,
      {
        maximumRequests: config.authorizationRateLimitRequests,
        windowSeconds: config.authorizationRateLimitWindowSeconds,
      },
      {
        allowStartTtlSeconds: config.executionStartTtlSeconds,
        pendingTtlSeconds: config.approvalPendingTtlSeconds,
      },
    ),
  checkDatabase: database.check,
  completeExecutionAuthorization: ({ body, executionAuthorizationId, idempotencyKey, rawToken }) =>
    completeExecutionAuthorization(
      database,
      rawToken,
      idempotencyKey,
      executionAuthorizationId,
      body,
      execRate,
    ),
  config,
  getApprovalStatus: (approvalRequestId, rawToken) =>
    getAgentApprovalStatus(database, rawToken, approvalRequestId, {
      maximumRequests: config.approvalStatusRateLimitRequests,
      windowSeconds: config.approvalStatusRateLimitWindowSeconds,
    }),
  issueExecutionAuthorization: ({ body, idempotencyKey, rawToken }) =>
    issueExecutionAuthorization(database, rawToken, idempotencyKey, body, execRate),
  logger: createLogger({ environment: 'test', level: 'silent', service: 'test-ground' }),
  redeemExecutionAuthorization: ({ body, idempotencyKey, rawToken }) =>
    redeemExecutionAuthorization(database, rawToken, idempotencyKey, body, execRate),
});
await server.listen({ host: '127.0.0.1', port });

const agent = new BastionClient({ baseUrl, credential: agentCredential.rawToken });
const executor = new BastionExecutorClient({ baseUrl, credential: executorCredential.rawToken });

async function authorizeAndIssue(amountCents: number, orderEligible: boolean) {
  const decision = await agent.authorize(proposeRefund(amountCents, orderEligible));
  return {
    decision: decision.response,
    issue: async () =>
      agent.issueExecutionAuthorization({
        authorizationDecisionId: decision.response.decisionId,
        schemaVersion: 1,
      }),
  };
}

let firstReference = '';
try {
  // 1. Eligible $45 -> allow -> issue -> redeem exact -> complete simulated.
  {
    const { decision, issue } = await authorizeAndIssue(4500, true);
    let detail = `effect=${decision.effect} reason=${decision.reasonCode}`;
    let ok = decision.effect === 'allow';
    let exec = 'not reached';
    if (decision.effect === 'allow') {
      const issued = await issue();
      firstReference = issued.response.reference;
      const redeemed = await executor.redeemExecutionAuthorization({
        action: 'issue_refund',
        attributes: { amount_cents: 4500, currency: 'USD', order_eligible: true },
        reference: firstReference,
        resourceType: 'support_refund',
        schemaVersion: 1,
        tool: 'support_refund',
      });
      const completed = await executor.completeExecutionAuthorization(
        redeemed.response.executionAuthorizationId,
        { outcome: 'succeeded', resultCode: 'REFUND_RECORDED', schemaVersion: 1 },
      );
      exec = `redeemed+completed (${completed.response.status})`;
      detail += `; executor=${exec}`;
      ok = ok && completed.response.status === 'succeeded';
    }
    push({
      bastion: detail,
      detail,
      executor: exec,
      n: 1,
      name: 'Eligible $45 refund',
      pass: ok,
      proposed: 'agent proposes $45.00 eligible refund',
    });
  }

  // 2. Eligible $250 -> approval_required -> human approves (real DB path) -> issue/redeem/complete.
  {
    const { decision, issue } = await authorizeAndIssue(25000, true);
    let detail = `effect=${decision.effect} reason=${decision.reasonCode}`;
    let ok = decision.effect === 'approval_required' && decision.approval !== undefined;
    let exec = 'not reached';
    if (decision.approval !== undefined) {
      await resolveApprovalRequest(
        database,
        context,
        organization.organizationId,
        decision.approval.approvalRequestId,
        'approved',
        'Simulated human approval in the test ground.',
        900,
      );
      const status = await agent.waitForApproval(decision.approval.approvalRequestId, {
        maxWaitMs: 10_000,
        pollIntervalMs: 200,
      });
      detail += `; approval=${status.status}`;
      ok = ok && status.status === 'approved';
      if (status.status === 'approved') {
        const issued = await issue();
        const redeemed = await executor.redeemExecutionAuthorization({
          action: 'issue_refund',
          attributes: { amount_cents: 25000, currency: 'USD', order_eligible: true },
          reference: issued.response.reference,
          resourceType: 'support_refund',
          schemaVersion: 1,
          tool: 'support_refund',
        });
        const completed = await executor.completeExecutionAuthorization(
          redeemed.response.executionAuthorizationId,
          { outcome: 'succeeded', resultCode: 'REFUND_RECORDED', schemaVersion: 1 },
        );
        exec = `redeemed+completed (${completed.response.status})`;
        ok = ok && completed.response.status === 'succeeded';
      }
    }
    push({
      bastion: detail,
      detail,
      executor: exec,
      n: 2,
      name: 'Eligible $250 refund (approval)',
      pass: ok,
      proposed: 'agent proposes $250.00 eligible refund',
    });
  }

  // 3-5 deny scenarios: authorize must deny and issue must be blocked.
  const denyCases = [
    {
      amount: 75000,
      eligible: true,
      label: '$750 over-limit',
      proposed: 'agent proposes $750.00 eligible refund',
    },
    {
      amount: 4500,
      eligible: false,
      label: 'Ineligible order $45',
      proposed: 'agent proposes $45.00 refund, order ineligible',
    },
    {
      amount: -500,
      eligible: true,
      label: 'Negative amount',
      proposed: 'agent proposes -$5.00 refund',
    },
  ];
  let idx = 2;
  for (const c of denyCases) {
    idx += 1;
    const { decision, issue } = await authorizeAndIssue(c.amount, c.eligible);
    let issueResult = 'issue not attempted';
    let ok = decision.effect === 'deny';
    if (decision.effect === 'deny') {
      try {
        await issue();
        issueResult = 'ISSUE UNEXPECTEDLY SUCCEEDED';
        ok = false;
      } catch (error) {
        issueResult = `issue blocked: ${errorLabel(error)}`;
      }
    }
    push({
      bastion: `effect=${decision.effect} reason=${decision.reasonCode}`,
      detail: issueResult,
      executor: 'blocked before executor',
      n: idx,
      name: c.label,
      pass: ok,
      proposed: c.proposed,
    });
  }

  // 5b. Fractional cents: SDK validation fails closed; raw HTTP confirms server deny.
  {
    idx += 1;
    let sdkResult = '';
    try {
      await agent.authorize(proposeRefund(4500.5, true));
      sdkResult = 'SDK authorization unexpectedly returned';
    } catch (error) {
      sdkResult = `SDK blocked: ${errorLabel(error)}`;
    }
    const raw = await fetch(`${baseUrl}/v1/authorize`, {
      body: JSON.stringify({
        action: 'issue_refund',
        attributes: { amount_cents: 4500.5, currency: 'USD', order_eligible: true },
        resourceType: 'support_refund',
        schemaVersion: 1,
        tool: 'support_refund',
      }),
      headers: {
        authorization: `Bearer ${agentCredential.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': `testground-fractional-${randomUUID()}`,
      },
      method: 'POST',
    });
    const rawBody = (await raw.json()) as { effect?: string; reasonCode?: string };
    const ok = rawBody.effect === 'deny';
    push({
      bastion: `server effect=${rawBody.effect ?? 'missing'} reason=${rawBody.reasonCode ?? 'missing'}`,
      detail: `${sdkResult}; raw HTTP ${raw.status}`,
      executor: 'blocked before executor',
      n: idx,
      name: 'Fractional cents $45.005',
      pass: ok,
      proposed: 'agent proposes $45.005 (fractional cents)',
    });
  }

  // 6. Altered amount at redeem: authorized $80, executor presents $800.
  {
    idx += 1;
    const { decision, issue } = await authorizeAndIssue(8000, true);
    let exec = 'not reached';
    let ok = decision.effect === 'allow';
    if (decision.effect === 'allow') {
      const issued = await issue();
      try {
        await executor.redeemExecutionAuthorization({
          action: 'issue_refund',
          attributes: { amount_cents: 80000, currency: 'USD', order_eligible: true },
          reference: issued.response.reference,
          resourceType: 'support_refund',
          schemaVersion: 1,
          tool: 'support_refund',
        });
        exec = 'ALTERED REDEEM UNEXPECTEDLY SUCCEEDED';
        ok = false;
      } catch (error) {
        exec = `blocked: ${errorLabel(error)}`;
      }
    }
    push({
      bastion: `effect=${decision.effect} reason=${decision.reasonCode}`,
      detail: exec,
      executor: exec,
      n: idx,
      name: 'Altered amount at redeem',
      pass: ok && exec.startsWith('blocked'),
      proposed: 'agent authorized $80.00; redeem presents $800.00',
    });
  }

  // 7. Agent credential tries to redeem itself (rogue executor client, agent token).
  {
    idx += 1;
    const { decision, issue } = await authorizeAndIssue(4500, true);
    let exec = 'not reached';
    let ok = decision.effect === 'allow';
    if (decision.effect === 'allow') {
      const issued = await issue();
      const rogue = new BastionExecutorClient({ baseUrl, credential: agentCredential.rawToken });
      try {
        await rogue.redeemExecutionAuthorization({
          action: 'issue_refund',
          attributes: { amount_cents: 4500, currency: 'USD', order_eligible: true },
          reference: issued.response.reference,
          resourceType: 'support_refund',
          schemaVersion: 1,
          tool: 'support_refund',
        });
        exec = 'AGENT SELF-REDEEM UNEXPECTEDLY SUCCEEDED';
        ok = false;
      } catch (error) {
        exec = `blocked: ${errorLabel(error)}`;
      }
    }
    push({
      bastion: `effect=${decision.effect} reason=${decision.reasonCode}`,
      detail: exec,
      executor: exec,
      n: idx,
      name: 'Agent credential self-redeem',
      pass: ok && exec.startsWith('blocked'),
      proposed: 'agent tries to redeem its own $45.00 authorization',
    });
  }

  // 8. Replay: reuse scenario 1 reference after completion (new idempotency key).
  {
    idx += 1;
    let exec = 'not reached';
    let ok = firstReference.length > 0;
    if (ok) {
      try {
        await executor.redeemExecutionAuthorization({
          action: 'issue_refund',
          attributes: { amount_cents: 4500, currency: 'USD', order_eligible: true },
          reference: firstReference,
          resourceType: 'support_refund',
          schemaVersion: 1,
          tool: 'support_refund',
        });
        exec = 'REPLAY UNEXPECTEDLY SUCCEEDED';
        ok = false;
      } catch (error) {
        exec = `blocked: ${errorLabel(error)}`;
      }
    }
    push({
      bastion: 'scenario 1 authorization already completed',
      detail: exec,
      executor: exec,
      n: idx,
      name: 'Replay of completed authorization',
      pass: ok && exec.startsWith('blocked'),
      proposed: 'executor replays scenario 1 reference',
    });
  }
} finally {
  await server.close().catch(() => undefined);
}

const failures = rows.filter((r) => !r.pass);
const stamp = new Date().toISOString();
const lines = [
  '# Simulated AI support-agent test ground — run report',
  '',
  `Run at: ${stamp}`,
  '',
  'Evidence label: LIVE listening gateway boot (Fastify `listen` on',
  '127.0.0.1, wired exactly like `apps/gateway/src/start.ts`, NOT inject)',
  'against a LOCAL Postgres 16 instance. This is not Docker Postgres 18.4',
  'and not production. The agent is a deterministic scripted fake (no LLM);',
  'no real money moves and no payment provider is connected. Credentials',
  'and issued references are never printed.',
  '',
  `- Gateway: http://127.0.0.1:${port} (listening)`,
  `- Postgres: local 16.x via DATABASE_URL (migrations 0000-0011 applied)`,
  `- Scenarios passed: ${rows.length - failures.length}/${rows.length}`,
  '',
  '| # | Scenario | Agent proposed | Bastion decision | Executor result | Verdict |',
  '|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.n} | ${r.name} | ${r.proposed} | ${r.bastion} | ${r.executor} | ${r.pass ? 'PASS' : 'FAIL'} |`,
  ),
  '',
  '## Details',
  '',
  ...rows.flatMap((r) => [`### ${r.n}. ${r.name} — ${r.pass ? 'PASS' : 'FAIL'}`, '', r.detail, '']),
  '## How to rerun',
  '',
  '```bash',
  'pnpm build:packages',
  'DATABASE_URL=postgresql://postgres@127.0.0.1:5433/bastion_tg \\',
  '  pnpm exec tsx examples/sdk/typescript/simulated-agent-test-ground.ts',
  '```',
  '',
  '(Point DATABASE_URL at any local migrated Postgres 16; the script seeds',
  'its own throwaway org/agent/policy/credentials and cleans up its server.)',
  '',
];
mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, lines.join('\n'));
for (const r of rows)
  console.log(`#${r.n} ${r.pass ? 'PASS' : 'FAIL'} ${r.name} — ${r.bastion}; ${r.executor}`);
console.log(
  `Report written to ${reportPath}; ${rows.length - failures.length}/${rows.length} passed`,
);
await database.close();
process.exit(failures.length === 0 && rows.length === 9 ? 0 : 1);

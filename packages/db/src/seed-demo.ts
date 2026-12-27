import { createHash, randomBytes } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';

import {
  createAdministrativeAuditMetadata,
  type AdministrativeAuditEventType,
} from '@bastion/audit';
import {
  hashPolicyDocument,
  SUPPORT_REFUND_POLICY,
  POLICY_ENGINE_VERSION,
  type PolicyDocument,
} from '@bastion/policy-engine';
import type {
  ApprovalContext,
  AuthorizationDecisionEffect,
  AuthorizationMatchedRule,
  AuthorizationPolicySnapshotItem,
  AuthorizationRequestInput,
  Role,
} from '@bastion/shared';

import {
  authorizationAttributesHash,
  authorizationPolicySnapshotHash,
  authorizationRequestHash,
} from './authorization.js';
import type { DatabaseRuntime } from './index.js';
import {
  agentCredentials,
  agents,
  approvalRequests,
  approvalResolutions,
  auditEvents,
  authorizationDecisions,
  authorizationRequests,
  environments,
  executionResults,
  executions,
  incidentActionLinks,
  incidentEvents,
  incidents,
  organizationMemberships,
  organizations,
  policies,
  policyVersions,
  telemetryDataControlKeys,
  telemetryDataControls,
  users,
} from './schema.js';
import { DEVELOPMENT_USERS } from './seed-development.js';
import {
  DEVELOPMENT_DEMO_IDENTITY_EMAIL,
  DEVELOPMENT_DEMO_ORGANIZATION_ID,
  DEVELOPMENT_DEMO_ORGANIZATION_SLUG,
} from './development-demo.js';

const OWNER_ID = DEVELOPMENT_USERS[0].id;
const DEMO_ENVIRONMENTS = {
  production: '61000000-0000-4000-8000-000000000001',
  sandbox: '61000000-0000-4000-8000-000000000003',
  staging: '61000000-0000-4000-8000-000000000002',
} as const;
const DEMO_AGENTS = {
  document: '62000000-0000-4000-8000-000000000003',
  invoice: '62000000-0000-4000-8000-000000000001',
  procurement: '62000000-0000-4000-8000-000000000004',
  support: '62000000-0000-4000-8000-000000000002',
} as const;
const DEMO_CREDENTIAL_ID = '63000000-0000-4000-8000-000000000001';
const DEMO_INCIDENT_ID = '6c000000-0000-4000-8000-000000000001';
const DEMO_POLICIES = {
  legacy: {
    id: '64000000-0000-4000-8000-000000000003',
    versionId: '64100000-0000-4000-8000-000000000003',
  },
  payment: {
    id: '64000000-0000-4000-8000-000000000001',
    versionId: '64100000-0000-4000-8000-000000000001',
  },
  refund: {
    id: '64000000-0000-4000-8000-000000000004',
    versionId: '64100000-0000-4000-8000-000000000004',
  },
  support: {
    id: '64000000-0000-4000-8000-000000000002',
    versionId: '64100000-0000-4000-8000-000000000002',
  },
} as const;

const PAYMENT_POLICY: PolicyDocument = {
  rules: [
    {
      conditions: [],
      effect: 'deny',
      key: 'deny-blocked-payment',
      match: { actions: ['deny-payment'], tools: ['invoice_payment'] },
      reasonCode: 'PAYMENT_BLOCKED',
    },
    {
      conditions: [],
      effect: 'approval_required',
      key: 'review-payment',
      match: { actions: ['review-payment'], tools: ['invoice_payment'] },
      reasonCode: 'PAYMENT_REVIEW_REQUIRED',
    },
    {
      conditions: [],
      effect: 'allow',
      key: 'allow-small-payment',
      match: { actions: ['allow-payment'], tools: ['invoice_payment'] },
      reasonCode: 'PAYMENT_ALLOWED',
    },
  ],
  schemaVersion: 1,
};

const SUPPORT_POLICY: PolicyDocument = {
  rules: [
    {
      conditions: [],
      effect: 'approval_required',
      key: 'review-customer-message',
      match: { actions: ['send'], tools: ['customer_message'] },
      reasonCode: 'MESSAGE_REVIEW_REQUIRED',
    },
  ],
  schemaVersion: 1,
};

const LEGACY_POLICY: PolicyDocument = {
  rules: [
    {
      conditions: [],
      effect: 'deny',
      key: 'deny-legacy-action',
      match: { actions: ['execute'], tools: ['legacy_procurement'] },
      reasonCode: 'LEGACY_ACTION_DENIED',
    },
  ],
  schemaVersion: 1,
};

type DemoDecision = Readonly<{
  action: string;
  approvalContext?: ApprovalContext;
  approvalId?: string;
  decisionId: string;
  effect: AuthorizationDecisionEffect;
  minutesAgo: number;
  reasonCode: string;
  requestId: string;
  resolution?: 'approved' | 'rejected';
  resolutionId?: string;
  ruleKey: string;
}>;

const DEMO_DECISIONS: readonly DemoDecision[] = [
  {
    action: 'allow-payment',
    decisionId: '66000000-0000-4000-8000-000000000001',
    effect: 'allow',
    minutesAgo: 8,
    reasonCode: 'PAYMENT_ALLOWED',
    requestId: '65000000-0000-4000-8000-000000000001',
    ruleKey: 'allow-small-payment',
  },
  {
    action: 'deny-payment',
    decisionId: '66000000-0000-4000-8000-000000000002',
    effect: 'deny',
    minutesAgo: 18,
    reasonCode: 'PAYMENT_BLOCKED',
    requestId: '65000000-0000-4000-8000-000000000002',
    ruleKey: 'deny-blocked-payment',
  },
  {
    action: 'review-payment',
    approvalContext: { amount: 4850, currency: 'USD', vendor: 'Atlas Components' },
    approvalId: '67000000-0000-4000-8000-000000000001',
    decisionId: '66000000-0000-4000-8000-000000000003',
    effect: 'approval_required',
    minutesAgo: 12,
    reasonCode: 'PAYMENT_REVIEW_REQUIRED',
    requestId: '65000000-0000-4000-8000-000000000003',
    ruleKey: 'review-payment',
  },
  {
    action: 'review-payment',
    approvalContext: { amount: 7200, currency: 'USD', vendor: 'Northwind Industrial' },
    approvalId: '67000000-0000-4000-8000-000000000002',
    decisionId: '66000000-0000-4000-8000-000000000004',
    effect: 'approval_required',
    minutesAgo: 75,
    reasonCode: 'PAYMENT_REVIEW_REQUIRED',
    requestId: '65000000-0000-4000-8000-000000000004',
    resolution: 'approved',
    resolutionId: '68000000-0000-4000-8000-000000000001',
    ruleKey: 'review-payment',
  },
  {
    action: 'review-payment',
    approvalContext: { amount: 9600, currency: 'USD', vendor: 'Contoso Freight' },
    approvalId: '67000000-0000-4000-8000-000000000003',
    decisionId: '66000000-0000-4000-8000-000000000005',
    effect: 'approval_required',
    minutesAgo: 150,
    reasonCode: 'PAYMENT_REVIEW_REQUIRED',
    requestId: '65000000-0000-4000-8000-000000000005',
    resolution: 'rejected',
    resolutionId: '68000000-0000-4000-8000-000000000002',
    ruleKey: 'review-payment',
  },
  {
    action: 'review-payment',
    approvalContext: { amount: 6300, currency: 'USD', vendor: 'Fabrikam Services' },
    approvalId: '67000000-0000-4000-8000-000000000004',
    decisionId: '66000000-0000-4000-8000-000000000006',
    effect: 'approval_required',
    minutesAgo: 240,
    reasonCode: 'PAYMENT_REVIEW_REQUIRED',
    requestId: '65000000-0000-4000-8000-000000000006',
    ruleKey: 'review-payment',
  },
  {
    action: 'allow-payment',
    decisionId: '66000000-0000-4000-8000-000000000007',
    effect: 'allow',
    minutesAgo: 6,
    reasonCode: 'PAYMENT_ALLOWED',
    requestId: '65000000-0000-4000-8000-000000000007',
    ruleKey: 'allow-small-payment',
  },
  {
    action: 'allow-payment',
    decisionId: '66000000-0000-4000-8000-000000000008',
    effect: 'allow',
    minutesAgo: 5,
    reasonCode: 'PAYMENT_ALLOWED',
    requestId: '65000000-0000-4000-8000-000000000008',
    ruleKey: 'allow-small-payment',
  },
];

function minutesBefore(now: Date, minutes: number): Date {
  return new Date(now.getTime() - minutes * 60_000);
}

function digest(label: string): Buffer {
  return createHash('sha256').update(`bastion-development-demo:${label}`, 'utf8').digest();
}

export type DevelopmentDemoSeedResult = Readonly<{
  agents: number;
  approvals: number;
  decisions: number;
  environments: number;
  executions: number;
  memberships: number;
  organizationId: string;
  policies: number;
}>;

export async function seedDevelopmentDemoWorkspace(
  database: DatabaseRuntime,
  now: Date = new Date(),
): Promise<DevelopmentDemoSeedResult> {
  const [owner] = await database.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.normalizedEmail, DEVELOPMENT_DEMO_IDENTITY_EMAIL))
    .limit(1);
  if (owner?.id !== OWNER_ID) throw new Error('Development demo identity is unavailable');

  await database.db.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('bastion-development-demo-workspace', 0))`,
    );
    await transaction
      .insert(organizations)
      .values({
        createdAt: minutesBefore(now, 10_080),
        createdByUserId: OWNER_ID,
        id: DEVELOPMENT_DEMO_ORGANIZATION_ID,
        name: 'Northstar Labs — Demo',
        slug: DEVELOPMENT_DEMO_ORGANIZATION_SLUG,
        status: 'active',
        updatedAt: now,
      })
      .onConflictDoUpdate({
        set: { name: 'Northstar Labs — Demo', status: 'active', updatedAt: now },
        target: organizations.id,
      });

    const membershipRoles: readonly Role[] = [
      'owner',
      'admin',
      'security_admin',
      'operator',
      'viewer',
    ];
    for (const [index, user] of DEVELOPMENT_USERS.entries()) {
      await transaction
        .insert(organizationMemberships)
        .values({
          createdAt: minutesBefore(now, 10_000 - index),
          createdByUserId: OWNER_ID,
          id: `60100000-0000-4000-8000-00000000000${index + 1}`,
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          role: membershipRoles[index] ?? 'viewer',
          status: 'active',
          updatedAt: now,
          userId: user.id,
        })
        .onConflictDoUpdate({
          set: { role: membershipRoles[index] ?? 'viewer', status: 'active', updatedAt: now },
          target: [organizationMemberships.organizationId, organizationMemberships.userId],
        });
    }

    const environmentRows = [
      {
        id: DEMO_ENVIRONMENTS.production,
        key: 'production',
        name: 'Production',
        type: 'production' as const,
      },
      {
        id: DEMO_ENVIRONMENTS.staging,
        key: 'staging',
        name: 'Staging',
        type: 'staging' as const,
      },
      {
        id: DEMO_ENVIRONMENTS.sandbox,
        key: 'sandbox',
        name: 'Sandbox',
        type: 'sandbox' as const,
      },
    ];
    for (const environment of environmentRows) {
      await transaction
        .insert(environments)
        .values({
          ...environment,
          createdAt: minutesBefore(now, 9_900),
          createdByUserId: OWNER_ID,
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          status: 'active',
          updatedAt: now,
        })
        .onConflictDoUpdate({
          set: { name: environment.name, status: 'active', type: environment.type, updatedAt: now },
          target: environments.id,
        });
    }

    const agentRows = [
      {
        description: 'Reviews proposed invoice payments before external execution.',
        displayName: 'Invoice Payment Agent',
        environmentId: DEMO_ENVIRONMENTS.production,
        id: DEMO_AGENTS.invoice,
        key: 'invoice-payment-agent',
        status: 'active' as const,
      },
      {
        description: 'Drafts bounded customer communications for human-supervised delivery.',
        displayName: 'Customer Support Agent',
        environmentId: DEMO_ENVIRONMENTS.staging,
        id: DEMO_AGENTS.support,
        key: 'customer-support-agent',
        status: 'active' as const,
      },
      {
        description: 'Classifies synthetic documents inside the sandbox environment.',
        displayName: 'Document Classification Agent',
        environmentId: DEMO_ENVIRONMENTS.sandbox,
        id: DEMO_AGENTS.document,
        key: 'document-classifier',
        status: 'active' as const,
      },
      {
        description: 'Disabled demonstration agent retained for lifecycle history.',
        displayName: 'Legacy Procurement Agent',
        environmentId: DEMO_ENVIRONMENTS.production,
        id: DEMO_AGENTS.procurement,
        key: 'legacy-procurement-agent',
        status: 'disabled' as const,
      },
    ];
    for (const agent of agentRows) {
      await transaction
        .insert(agents)
        .values({
          ...agent,
          createdAt: minutesBefore(now, 8_000),
          createdByUserId: OWNER_ID,
          disabledAt: agent.status === 'disabled' ? minutesBefore(now, 180) : null,
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          set: {
            description: agent.description,
            disabledAt: agent.status === 'disabled' ? minutesBefore(now, 180) : null,
            displayName: agent.displayName,
            status: agent.status,
            updatedAt: now,
          },
          target: agents.id,
        });
    }

    await transaction
      .insert(agentCredentials)
      .values({
        agentId: DEMO_AGENTS.invoice,
        createdAt: minutesBefore(now, 7_900),
        credentialScope: 'agent',
        createdByUserId: OWNER_ID,
        expiresAt: null,
        id: DEMO_CREDENTIAL_ID,
        label: 'Non-retrievable demo decision credential',
        lastUsedAt: minutesBefore(now, 8),
        organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
        publicPrefix: 'bst_demo_nonretrievable',
        revokedAt: null,
        revokedByUserId: null,
        verifier: randomBytes(32),
        verifierVersion: 1,
      })
      .onConflictDoUpdate({
        set: {
          credentialScope: 'agent',
          label: 'Non-retrievable demo decision credential',
          lastUsedAt: minutesBefore(now, 8),
        },
        target: agentCredentials.id,
      });

    const policyRows = [
      {
        description: 'Controls invoice payments by bounded action and policy outcome.',
        displayName: 'Invoice payment controls',
        document: PAYMENT_POLICY,
        environmentId: DEMO_ENVIRONMENTS.production,
        id: DEMO_POLICIES.payment.id,
        key: 'invoice-payment-controls',
        status: 'active' as const,
        versionId: DEMO_POLICIES.payment.versionId,
      },
      {
        description: 'Requires review before customer-facing messages leave staging.',
        displayName: 'Customer communication review',
        document: SUPPORT_POLICY,
        environmentId: DEMO_ENVIRONMENTS.staging,
        id: DEMO_POLICIES.support.id,
        key: 'customer-message-review',
        status: 'active' as const,
        versionId: DEMO_POLICIES.support.versionId,
      },
      {
        description: 'Synthetic support refunds by amount threshold; no real money.',
        displayName: 'Support refund controls',
        document: SUPPORT_REFUND_POLICY,
        environmentId: DEMO_ENVIRONMENTS.staging,
        id: DEMO_POLICIES.refund.id,
        key: 'support-refund-controls',
        status: 'active' as const,
        versionId: DEMO_POLICIES.refund.versionId,
      },
      {
        description: 'Archived policy retained to demonstrate policy lifecycle history.',
        displayName: 'Legacy procurement restrictions',
        document: LEGACY_POLICY,
        environmentId: DEMO_ENVIRONMENTS.production,
        id: DEMO_POLICIES.legacy.id,
        key: 'legacy-procurement-controls',
        status: 'archived' as const,
        versionId: DEMO_POLICIES.legacy.versionId,
      },
    ];
    for (const policy of policyRows) {
      await transaction
        .insert(policies)
        .values({
          activeVersionId: null,
          createdAt: minutesBefore(now, 7_500),
          createdByUserId: OWNER_ID,
          description: policy.description,
          displayName: policy.displayName,
          environmentId: policy.environmentId,
          id: policy.id,
          key: policy.key,
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          status: policy.status,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          set: {
            activeVersionId: null,
            description: policy.description,
            displayName: policy.displayName,
            status: policy.status,
            updatedAt: now,
          },
          target: policies.id,
        });
      await transaction
        .insert(policyVersions)
        .values({
          createdAt: minutesBefore(now, 7_400),
          createdByUserId: OWNER_ID,
          document: policy.document,
          documentHash: Buffer.from(hashPolicyDocument(policy.document), 'hex'),
          draftRevision: 1,
          id: policy.versionId,
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          policyId: policy.id,
          publishedAt: minutesBefore(now, 7_300),
          publishedByUserId: OWNER_ID,
          status: 'published',
          updatedAt: now,
          versionNumber: 1,
        })
        .onConflictDoUpdate({
          set: {
            document: policy.document,
            documentHash: Buffer.from(hashPolicyDocument(policy.document), 'hex'),
            updatedAt: now,
          },
          target: policyVersions.id,
        });
      await transaction
        .update(policies)
        .set({ activeVersionId: policy.versionId, updatedAt: now })
        .where(eq(policies.id, policy.id));
    }

    const documentHash = hashPolicyDocument(PAYMENT_POLICY);
    const policySnapshot: readonly AuthorizationPolicySnapshotItem[] = [
      {
        documentHash,
        policyId: DEMO_POLICIES.payment.id,
        policyKey: 'invoice-payment-controls',
        policyVersion: 1,
        policyVersionId: DEMO_POLICIES.payment.versionId,
      },
    ];
    for (const decision of DEMO_DECISIONS) {
      const request: AuthorizationRequestInput = {
        action: decision.action,
        ...(decision.approvalContext === undefined
          ? {}
          : { approvalContext: decision.approvalContext }),
        attributes: {},
        resourceType: 'invoice',
        schemaVersion: 1,
        tool: 'invoice_payment',
      };
      const identity = {
        agentId: DEMO_AGENTS.invoice,
        environmentId: DEMO_ENVIRONMENTS.production,
        organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
      };
      const receivedAt = minutesBefore(now, decision.minutesAgo);
      await transaction
        .insert(authorizationRequests)
        .values({
          action: request.action,
          agentId: identity.agentId,
          attributesHash: authorizationAttributesHash(request.attributes),
          credentialId: DEMO_CREDENTIAL_ID,
          environmentId: identity.environmentId,
          id: decision.requestId,
          idempotencyKeyHash: digest(`idempotency:${decision.requestId}`),
          organizationId: identity.organizationId,
          receivedAt,
          requestHash: authorizationRequestHash(request, identity),
          resourceType: request.resourceType ?? null,
          schemaVersion: 1,
          tool: request.tool,
        })
        .onConflictDoUpdate({
          set: { receivedAt },
          target: authorizationRequests.id,
        });
      const matchedRules: readonly AuthorizationMatchedRule[] = [
        {
          effect: decision.effect,
          policyId: DEMO_POLICIES.payment.id,
          policyKey: 'invoice-payment-controls',
          policyVersion: 1,
          policyVersionId: DEMO_POLICIES.payment.versionId,
          reasonCode: decision.reasonCode,
          ruleKey: decision.ruleKey,
        },
      ];
      const decidedAt = new Date(receivedAt.getTime() + 42);
      await transaction
        .insert(authorizationDecisions)
        .values({
          agentId: identity.agentId,
          allowStartValidUntil:
            decision.effect === 'allow' ? new Date(decidedAt.getTime() + 15 * 60_000) : null,
          decidedAt,
          defaulted: false,
          effect: decision.effect,
          engineVersion: POLICY_ENGINE_VERSION,
          environmentId: identity.environmentId,
          evaluatedPolicyCount: 1,
          evaluationDurationMicroseconds: 4_200,
          id: decision.decisionId,
          matchedRuleCount: matchedRules.length,
          matchedRules,
          organizationId: identity.organizationId,
          policySnapshot,
          policySnapshotHash: authorizationPolicySnapshotHash(policySnapshot),
          reasonCode: decision.reasonCode,
          requestId: decision.requestId,
          systemFailure: false,
        })
        .onConflictDoUpdate({
          set: {
            allowStartValidUntil:
              decision.effect === 'allow' ? new Date(decidedAt.getTime() + 15 * 60_000) : null,
            decidedAt,
          },
          target: authorizationDecisions.id,
        });

      if (decision.approvalId !== undefined) {
        const pendingExpiresAt =
          decision.resolution === undefined && decision.minutesAgo >= 60
            ? minutesBefore(now, 30)
            : new Date(now.getTime() + 45 * 60_000);
        await transaction
          .insert(approvalRequests)
          .values({
            agentId: identity.agentId,
            approvalContext: decision.approvalContext ?? null,
            authorizationDecisionId: decision.decisionId,
            authorizationRequestId: decision.requestId,
            createdAt: receivedAt,
            decisionEffect: 'approval_required',
            environmentId: identity.environmentId,
            id: decision.approvalId,
            organizationId: identity.organizationId,
            pendingExpiresAt,
            schemaVersion: 1,
          })
          .onConflictDoUpdate({
            set: {
              approvalContext: decision.approvalContext ?? null,
              createdAt: receivedAt,
              pendingExpiresAt,
            },
            target: approvalRequests.id,
          });
        if (decision.resolution !== undefined && decision.resolutionId !== undefined) {
          const resolvedAt = new Date(receivedAt.getTime() + 10 * 60_000);
          await transaction
            .insert(approvalResolutions)
            .values({
              approvalRequestId: decision.approvalId,
              approvedValidUntil:
                decision.resolution === 'approved'
                  ? new Date(resolvedAt.getTime() + 15 * 60_000)
                  : null,
              id: decision.resolutionId,
              organizationId: identity.organizationId,
              outcome: decision.resolution,
              resolvedAt,
              resolvedByRole: 'owner',
              resolvedByUserId: OWNER_ID,
              reviewerNote:
                decision.resolution === 'approved'
                  ? 'Verified against the synthetic purchase order.'
                  : 'Synthetic vendor is outside the approved list.',
              schemaVersion: 1,
            })
            .onConflictDoUpdate({
              set: {
                approvedValidUntil:
                  decision.resolution === 'approved'
                    ? new Date(resolvedAt.getTime() + 15 * 60_000)
                    : null,
                resolvedAt,
              },
              target: approvalResolutions.id,
            });
        }
      }
    }

    const executionRows = [
      {
        approvalOutcome: null,
        approvalRequestId: null,
        approvalResolutionId: null,
        authorizationDecisionId: '66000000-0000-4000-8000-000000000001',
        authorizationRequestId: '65000000-0000-4000-8000-000000000001',
        decisionEffect: 'allow' as const,
        externalReference: 'INV-DEMO-1001',
        id: '6a000000-0000-4000-8000-000000000001',
        minutesAgo: 7,
        outcome: 'succeeded' as const,
        resultCode: 'PAYMENT_SIMULATED',
      },
      {
        approvalOutcome: null,
        approvalRequestId: null,
        approvalResolutionId: null,
        authorizationDecisionId: '66000000-0000-4000-8000-000000000007',
        authorizationRequestId: '65000000-0000-4000-8000-000000000007',
        decisionEffect: 'allow' as const,
        externalReference: 'INV-DEMO-1007',
        id: '6a000000-0000-4000-8000-000000000002',
        minutesAgo: 5,
        outcome: null,
        resultCode: null,
      },
      {
        approvalOutcome: null,
        approvalRequestId: null,
        approvalResolutionId: null,
        authorizationDecisionId: '66000000-0000-4000-8000-000000000008',
        authorizationRequestId: '65000000-0000-4000-8000-000000000008',
        decisionEffect: 'allow' as const,
        externalReference: 'INV-DEMO-1008',
        id: '6a000000-0000-4000-8000-000000000003',
        minutesAgo: 4,
        outcome: 'failed' as const,
        resultCode: 'SIMULATED_TOOL_FAILURE',
      },
      {
        approvalOutcome: 'approved' as const,
        approvalRequestId: '67000000-0000-4000-8000-000000000002',
        approvalResolutionId: '68000000-0000-4000-8000-000000000001',
        authorizationDecisionId: '66000000-0000-4000-8000-000000000004',
        authorizationRequestId: '65000000-0000-4000-8000-000000000004',
        decisionEffect: 'approval_required' as const,
        externalReference: 'INV-DEMO-1004',
        id: '6a000000-0000-4000-8000-000000000004',
        minutesAgo: 64,
        outcome: 'succeeded' as const,
        resultCode: 'APPROVED_PAYMENT_SIMULATED',
      },
    ] as const;
    for (const execution of executionRows) {
      const startedAt = minutesBefore(now, execution.minutesAgo);
      await transaction
        .insert(executions)
        .values({
          agentId: DEMO_AGENTS.invoice,
          approvalOutcome: execution.approvalOutcome,
          approvalRequestId: execution.approvalRequestId,
          approvalResolutionId: execution.approvalResolutionId,
          authorizationDecisionId: execution.authorizationDecisionId,
          authorizationRequestId: execution.authorizationRequestId,
          decisionEffect: execution.decisionEffect,
          environmentId: DEMO_ENVIRONMENTS.production,
          externalReference: execution.externalReference,
          id: execution.id,
          idempotencyKeyHash: digest(`execution-idempotency:${execution.id}`),
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          reportingCredentialId: DEMO_CREDENTIAL_ID,
          requestHash: digest(`execution-request:${execution.id}`),
          schemaVersion: 1,
          startedAt,
        })
        .onConflictDoUpdate({
          set: { externalReference: execution.externalReference, startedAt },
          target: executions.id,
        });
      if (execution.outcome !== null) {
        await transaction
          .insert(executionResults)
          .values({
            agentId: DEMO_AGENTS.invoice,
            environmentId: DEMO_ENVIRONMENTS.production,
            executionId: execution.id,
            id: execution.id.replace('6a', '6b'),
            idempotencyKeyHash: digest(`execution-result-idempotency:${execution.id}`),
            organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
            outcome: execution.outcome,
            reportedAt: new Date(startedAt.getTime() + 60_000),
            reportingCredentialId: DEMO_CREDENTIAL_ID,
            requestHash: digest(`execution-result-request:${execution.id}`),
            resultCode: execution.resultCode,
            resultMetadata: { simulated: true },
            schemaVersion: 1,
          })
          .onConflictDoUpdate({
            set: {
              outcome: execution.outcome,
              reportedAt: new Date(startedAt.getTime() + 60_000),
              resultCode: execution.resultCode,
              resultMetadata: { simulated: true },
            },
            target: executionResults.id,
          });
      }
    }

    const dataControlRows = [
      {
        approvalContextMode: 'allowlist' as const,
        environmentId: DEMO_ENVIRONMENTS.production,
        externalReferenceMode: 'allow_safe' as const,
        resultMetadataMode: 'allowlist' as const,
      },
      {
        approvalContextMode: 'reject' as const,
        environmentId: DEMO_ENVIRONMENTS.sandbox,
        externalReferenceMode: 'reject' as const,
        resultMetadataMode: 'reject' as const,
      },
    ];
    for (const control of dataControlRows) {
      await transaction
        .insert(telemetryDataControls)
        .values({
          ...control,
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          updatedAt: now,
          updatedByUserId: OWNER_ID,
          version: 1,
        })
        .onConflictDoUpdate({
          set: {
            approvalContextMode: control.approvalContextMode,
            externalReferenceMode: control.externalReferenceMode,
            resultMetadataMode: control.resultMetadataMode,
            updatedAt: now,
            updatedByUserId: OWNER_ID,
            version: 1,
          },
          target: [telemetryDataControls.organizationId, telemetryDataControls.environmentId],
        });
      await transaction
        .delete(telemetryDataControlKeys)
        .where(
          sql`${telemetryDataControlKeys.organizationId} = ${DEVELOPMENT_DEMO_ORGANIZATION_ID} and ${telemetryDataControlKeys.environmentId} = ${control.environmentId}`,
        );
    }
    await transaction.insert(telemetryDataControlKeys).values([
      ...['amount', 'currency', 'vendor'].map((normalizedKey) => ({
        category: 'approval_context' as const,
        disposition: 'allow' as const,
        environmentId: DEMO_ENVIRONMENTS.production,
        normalizedKey,
        organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
      })),
      {
        category: 'result_metadata' as const,
        disposition: 'allow' as const,
        environmentId: DEMO_ENVIRONMENTS.production,
        normalizedKey: 'simulated',
        organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
      },
    ]);

    await transaction
      .insert(incidents)
      .values({
        createdAt: minutesBefore(now, 16),
        createdByUserId: OWNER_ID,
        environmentId: DEMO_ENVIRONMENTS.production,
        id: DEMO_INCIDENT_ID,
        organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
        resolvedAt: null,
        severity: 'high',
        status: 'investigating',
        summary: 'Synthetic investigation of a blocked invoice-payment proposal.',
        title: 'Repeated blocked payment review',
        updatedAt: minutesBefore(now, 14),
        version: 2,
      })
      .onConflictDoUpdate({
        set: {
          resolvedAt: null,
          severity: 'high',
          status: 'investigating',
          summary: 'Synthetic investigation of a blocked invoice-payment proposal.',
          title: 'Repeated blocked payment review',
          updatedAt: minutesBefore(now, 14),
          version: 2,
        },
        target: incidents.id,
      });
    await transaction
      .insert(incidentActionLinks)
      .values({
        authorizationRequestId: '65000000-0000-4000-8000-000000000002',
        incidentId: DEMO_INCIDENT_ID,
        linkedAt: minutesBefore(now, 14),
        linkedByUserId: OWNER_ID,
        organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
      })
      .onConflictDoUpdate({
        set: { linkedAt: minutesBefore(now, 14), linkedByUserId: OWNER_ID },
        target: [
          incidentActionLinks.organizationId,
          incidentActionLinks.incidentId,
          incidentActionLinks.authorizationRequestId,
        ],
      });
    const incidentEventRows = [
      {
        authorizationRequestId: null,
        eventType: 'created' as const,
        id: '6d000000-0000-4000-8000-000000000001',
        occurredAt: minutesBefore(now, 16),
        previousStatus: null,
        newStatus: null,
      },
      {
        authorizationRequestId: null,
        eventType: 'status_changed' as const,
        id: '6d000000-0000-4000-8000-000000000002',
        occurredAt: minutesBefore(now, 15),
        previousStatus: 'open' as const,
        newStatus: 'investigating' as const,
      },
      {
        authorizationRequestId: '65000000-0000-4000-8000-000000000002',
        eventType: 'action_linked' as const,
        id: '6d000000-0000-4000-8000-000000000003',
        occurredAt: minutesBefore(now, 14),
        previousStatus: null,
        newStatus: null,
      },
    ];
    for (const event of incidentEventRows) {
      await transaction
        .insert(incidentEvents)
        .values({
          actorUserId: OWNER_ID,
          authorizationRequestId: event.authorizationRequestId,
          eventType: event.eventType,
          id: event.id,
          incidentId: DEMO_INCIDENT_ID,
          newSeverity: null,
          newStatus: event.newStatus,
          note: null,
          occurredAt: event.occurredAt,
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          previousSeverity: null,
          previousStatus: event.previousStatus,
        })
        .onConflictDoNothing({ target: incidentEvents.id });
    }

    const eventRows: readonly Readonly<{
      eventType: AdministrativeAuditEventType;
      id: string;
      metadata: Record<string, boolean | number | string | null>;
      minutesAgo: number;
      targetId: string;
      targetType: string;
    }>[] = [
      {
        eventType: 'organization.created',
        id: '69000000-0000-4000-8000-000000000001',
        metadata: {},
        minutesAgo: 10_080,
        targetId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
        targetType: 'organization',
      },
      {
        eventType: 'environment.created',
        id: '69000000-0000-4000-8000-000000000002',
        metadata: { environmentType: 'production' },
        minutesAgo: 9_900,
        targetId: DEMO_ENVIRONMENTS.production,
        targetType: 'environment',
      },
      {
        eventType: 'agent.created',
        id: '69000000-0000-4000-8000-000000000003',
        metadata: { environmentId: DEMO_ENVIRONMENTS.production },
        minutesAgo: 8_000,
        targetId: DEMO_AGENTS.invoice,
        targetType: 'agent',
      },
      {
        eventType: 'agent.disabled',
        id: '69000000-0000-4000-8000-000000000004',
        metadata: { previousStatus: 'active', revokedCount: 0 },
        minutesAgo: 180,
        targetId: DEMO_AGENTS.procurement,
        targetType: 'agent',
      },
      {
        eventType: 'policy.created',
        id: '69000000-0000-4000-8000-000000000005',
        metadata: {
          draftRevision: 1,
          environmentId: DEMO_ENVIRONMENTS.production,
          policyKey: 'invoice-payment-controls',
          versionNumber: 1,
        },
        minutesAgo: 7_500,
        targetId: DEMO_POLICIES.payment.id,
        targetType: 'policy',
      },
      {
        eventType: 'policy.version_published',
        id: '69000000-0000-4000-8000-000000000006',
        metadata: { draftRevision: 1, versionNumber: 1 },
        minutesAgo: 7_300,
        targetId: DEMO_POLICIES.payment.versionId,
        targetType: 'policy_version',
      },
      {
        eventType: 'policy.archived',
        id: '69000000-0000-4000-8000-000000000007',
        metadata: { previousStatus: 'active' },
        minutesAgo: 360,
        targetId: DEMO_POLICIES.legacy.id,
        targetType: 'policy',
      },
      {
        eventType: 'incident.created',
        id: '69000000-0000-4000-8000-000000000008',
        metadata: { environmentScoped: true, severity: 'high' },
        minutesAgo: 16,
        targetId: DEMO_INCIDENT_ID,
        targetType: 'incident',
      },
      {
        eventType: 'incident.action_linked',
        id: '69000000-0000-4000-8000-000000000009',
        metadata: {
          governedActionId: '65000000-0000-4000-8000-000000000002',
          incidentEventId: '6d000000-0000-4000-8000-000000000003',
        },
        minutesAgo: 14,
        targetId: DEMO_INCIDENT_ID,
        targetType: 'incident',
      },
      {
        eventType: 'data_controls.updated',
        id: '69000000-0000-4000-8000-000000000010',
        metadata: {
          approvalAllowedCount: 3,
          approvalBlockedCount: 0,
          approvalContextMode: 'allowlist',
          environmentId: DEMO_ENVIRONMENTS.production,
          externalReferenceMode: 'allow_safe',
          resultAllowedCount: 1,
          resultBlockedCount: 0,
          resultMetadataMode: 'allowlist',
          version: 1,
        },
        minutesAgo: 20,
        targetId: DEMO_ENVIRONMENTS.production,
        targetType: 'environment_data_controls',
      },
    ];
    for (const auditEvent of eventRows) {
      await transaction
        .insert(auditEvents)
        .values({
          actorType: 'user',
          actorUserId: OWNER_ID,
          eventId: auditEvent.id,
          eventType: auditEvent.eventType,
          metadata: createAdministrativeAuditMetadata(auditEvent.eventType, auditEvent.metadata),
          occurredAt: minutesBefore(now, auditEvent.minutesAgo),
          organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
          outcome: 'success',
          reasonCode: null,
          requestId: null,
          schemaVersion: 1,
          targetId: auditEvent.targetId,
          targetType: auditEvent.targetType,
        })
        .onConflictDoUpdate({
          set: { occurredAt: minutesBefore(now, auditEvent.minutesAgo) },
          target: auditEvents.eventId,
        });
    }
  });

  return {
    agents: 4,
    approvals: 4,
    decisions: DEMO_DECISIONS.length,
    environments: 3,
    executions: 4,
    memberships: DEVELOPMENT_USERS.length,
    organizationId: DEVELOPMENT_DEMO_ORGANIZATION_ID,
    policies: 3,
  };
}

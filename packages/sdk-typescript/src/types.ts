export type JsonScalar = string | number | boolean | null;
export type JsonObject = Readonly<Record<string, unknown>>;
export type DecisionEffect = 'allow' | 'approval_required' | 'deny';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type ExecutionStatus = 'started' | 'succeeded' | 'failed';

export type AuthorizationRequest = Readonly<{
  action: string;
  approvalContext?: Readonly<Record<string, JsonScalar>> | undefined;
  attributes?: Readonly<Record<string, unknown>> | undefined;
  resourceType?: string | undefined;
  schemaVersion: 1;
  tool: string;
}>;

export type MatchedRule = Readonly<{
  effect: DecisionEffect;
  policyId: string;
  policyKey: string;
  policyVersion: number;
  policyVersionId: string;
  reasonCode: string;
  ruleKey: string;
}>;

export type AuthorizationResponse = Readonly<{
  approval?:
    | Readonly<{
        approvalRequestId: string;
        expiresAt: string | null;
        status: ApprovalStatus;
        statusPath: string;
      }>
    | undefined;
  decidedAt: string;
  decisionId: string;
  defaulted: boolean;
  effect: DecisionEffect;
  engineVersion: string;
  idempotentReplay: boolean;
  matchedRules: readonly MatchedRule[];
  reasonCode: string;
  requestId: string;
  schemaVersion: 2;
  systemFailure: boolean;
}>;

export type ApprovalStatusResponse = Readonly<{
  approvalRequestId: string;
  authorizationDecisionId: string;
  authorizationRequestId: string;
  createdAt: string;
  pendingExpiresAt: string;
  reasonCode?: 'REJECTED_BY_HUMAN' | undefined;
  resolvedAt: string | null;
  schemaVersion: 1;
  status: ApprovalStatus;
  validUntil: string | null;
}>;

export type ExecutionStartRequest = Readonly<{
  authorizationDecisionId: string;
  externalReference?: string | undefined;
  schemaVersion: 1;
}>;
export type ExecutionStartResponse = Readonly<{
  authorizationDecisionId: string;
  authorizationRequestId: string;
  executionId: string;
  idempotentReplay: boolean;
  schemaVersion: 1;
  startedAt: string;
  status: 'started';
}>;
export type ExecutionResultRequest = Readonly<{
  outcome: 'succeeded' | 'failed';
  resultCode?: string | undefined;
  resultMetadata?: Readonly<Record<string, JsonScalar>> | undefined;
  schemaVersion: 1;
}>;
export type ExecutionResultResponse = Readonly<{
  executionId: string;
  idempotentReplay: boolean;
  reportedAt: string;
  resultCode: string | null;
  schemaVersion: 1;
  startedAt: string;
  status: 'succeeded' | 'failed';
}>;
export type ExecutionStatusResponse = Readonly<{
  authorizationDecisionId: string;
  authorizationRequestId: string;
  executionId: string;
  reportedAt: string | null;
  resultCode: string | null;
  schemaVersion: 1;
  startedAt: string;
  status: ExecutionStatus;
}>;
export type AgentIdentityResponse = Readonly<{
  identity: Readonly<{
    agentDisplayName: string;
    agentId: string;
    agentStatus: 'active';
    credentialPublicPrefix: string;
    environmentId: string;
    organizationId: string;
  }>;
  requestId: string;
  service: 'bastion-gateway';
  status: 'authenticated';
  timestamp: string;
}>;

export type ExecutionAuthorizationIssueRequest = Readonly<{
  authorizationDecisionId: string;
  externalReference?: string | undefined;
  schemaVersion: 1;
}>;

export type ExecutionAuthorizationIssueResponse = Readonly<{
  authorizationDecisionId: string;
  authorizationRequestId: string;
  expiresAt: string;
  executionAuthorizationId: string;
  externalReference: string | null;
  reference: string;
  schemaVersion: 1;
  status: 'issued';
}>;

export type ExecutionAuthorizationRedeemRequest = Readonly<{
  action: string;
  approvalContext?: Readonly<Record<string, JsonScalar>> | undefined;
  attributes: Readonly<Record<string, unknown>>;
  reference: string;
  resourceType?: string | undefined;
  schemaVersion: 1;
  tool: string;
}>;

export type ExecutionAuthorizationRedeemResponse = Readonly<{
  authorizationDecisionId: string;
  authorizationRequestId: string;
  canonicalRequestDigest: string;
  executionAuthorizationId: string;
  externalReference: string | null;
  presentedParams: Readonly<{
    action: string;
    approvalContext: Readonly<Record<string, JsonScalar>> | null;
    attributes: Readonly<Record<string, unknown>>;
    resourceType: string | null;
    tool: string;
  }>;
  schemaVersion: 1;
  status: 'redeemed';
}>;

export type ExecutionAuthorizationCompleteRequest = Readonly<{
  outcome: 'succeeded' | 'failed';
  resultCode?: string | undefined;
  resultMetadata?: Readonly<Record<string, JsonScalar>> | undefined;
  schemaVersion: 1;
}>;

export type ExecutionAuthorizationCompleteResponse = Readonly<{
  completedAt: string;
  executionAuthorizationId: string;
  idempotentReplay: boolean;
  resultCode: string | null;
  schemaVersion: 1;
  status: 'succeeded' | 'failed';
}>;

export type IdempotentResult<T> = Readonly<{
  idempotencyKey: string;
  response: T;
}>;
export type SdkLogEvent = Readonly<{
  attempt: number;
  category: 'request_complete' | 'retry';
  status?: number | undefined;
}>;
export type WaitForApprovalOptions = Readonly<{
  maxPollIntervalMs?: number | undefined;
  maxWaitMs: number;
  pollIntervalMs?: number | undefined;
  signal?: AbortSignal | undefined;
}>;

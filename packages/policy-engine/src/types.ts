export type PolicyEffect = 'allow' | 'approval_required' | 'deny';
export type PolicyScalar = boolean | number | string | null;
export type PolicyOperator =
  | 'eq'
  | 'exists'
  | 'gt'
  | 'gte'
  | 'in'
  | 'integer'
  | 'lt'
  | 'lte'
  | 'neq'
  | 'not_exists'
  | 'not_integer'
  | 'not_in';

export type PolicyCondition = Readonly<{
  operator: PolicyOperator;
  path: string;
  value?: PolicyScalar | readonly PolicyScalar[];
}>;

export type PolicyRule = Readonly<{
  conditions: readonly PolicyCondition[];
  description?: string;
  effect: PolicyEffect;
  key: string;
  match: Readonly<{
    actions: readonly string[];
    agentIds?: readonly string[];
    resourceTypes?: readonly string[];
    tools: readonly string[];
  }>;
  reasonCode: string;
}>;

export type PolicyDocument = Readonly<{
  rules: readonly PolicyRule[];
  schemaVersion: 1;
}>;

export type TrustedPolicyInput = Readonly<{
  action: string;
  agentId: string;
  attributes: Readonly<Record<string, unknown>>;
  environmentId: string;
  organizationId: string;
  resourceType?: string;
  tool: string;
}>;

export type ActivePolicyVersion = Readonly<{
  document: unknown;
  environmentId: string;
  organizationId: string;
  policyId: string;
  policyKey: string;
  versionNumber: number;
}>;

export type MatchedPolicyRule = Readonly<{
  effect: PolicyEffect;
  policyId: string;
  policyKey: string;
  policyVersion: number;
  reasonCode: string;
  ruleKey: string;
}>;

export type PolicyEvaluationResult = Readonly<{
  defaulted: boolean;
  effect: PolicyEffect;
  engineVersion: string;
  matchedRules: readonly MatchedPolicyRule[];
  reasonCode: string;
  schemaVersion: 1;
}>;

export type PolicyValidationIssue = Readonly<{
  code: string;
  path: string;
}>;

export type PolicyValidationResult =
  | Readonly<{ data: PolicyDocument; success: true }>
  | Readonly<{ issues: readonly PolicyValidationIssue[]; success: false }>;

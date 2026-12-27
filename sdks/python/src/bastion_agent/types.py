from __future__ import annotations

from dataclasses import dataclass
from typing import Generic, Literal, NotRequired, TypedDict, TypeVar

JsonScalar = str | int | float | bool | None
JsonObject = dict[str, object]
DecisionEffect = Literal["allow", "approval_required", "deny"]
ApprovalStatus = Literal["pending", "approved", "rejected", "expired"]
ExecutionStatus = Literal["started", "succeeded", "failed"]


class AuthorizationRequest(TypedDict):
    schemaVersion: Literal[1]
    tool: str
    action: str
    resourceType: NotRequired[str]
    attributes: NotRequired[JsonObject]
    approvalContext: NotRequired[dict[str, JsonScalar]]


class MatchedRule(TypedDict):
    effect: DecisionEffect
    policyId: str
    policyKey: str
    policyVersion: int
    policyVersionId: str
    reasonCode: str
    ruleKey: str


class AuthorizationApproval(TypedDict):
    approvalRequestId: str
    expiresAt: str | None
    status: ApprovalStatus
    statusPath: str


class AuthorizationResponse(TypedDict):
    schemaVersion: Literal[2]
    requestId: str
    decisionId: str
    effect: DecisionEffect
    reasonCode: str
    defaulted: bool
    systemFailure: bool
    engineVersion: str
    matchedRules: list[MatchedRule]
    decidedAt: str
    idempotentReplay: bool
    approval: NotRequired[AuthorizationApproval]


class ApprovalStatusResponse(TypedDict):
    schemaVersion: Literal[1]
    approvalRequestId: str
    authorizationDecisionId: str
    authorizationRequestId: str
    status: ApprovalStatus
    createdAt: str
    pendingExpiresAt: str
    resolvedAt: str | None
    validUntil: str | None
    reasonCode: NotRequired[Literal["REJECTED_BY_HUMAN"]]


class ExecutionStartRequest(TypedDict):
    schemaVersion: Literal[1]
    authorizationDecisionId: str
    externalReference: NotRequired[str]


class ExecutionStartResponse(TypedDict):
    schemaVersion: Literal[1]
    executionId: str
    authorizationRequestId: str
    authorizationDecisionId: str
    status: Literal["started"]
    startedAt: str
    idempotentReplay: bool


class ExecutionResultRequest(TypedDict):
    schemaVersion: Literal[1]
    outcome: Literal["succeeded", "failed"]
    resultCode: NotRequired[str]
    resultMetadata: NotRequired[dict[str, JsonScalar]]


class ExecutionResultResponse(TypedDict):
    schemaVersion: Literal[1]
    executionId: str
    status: Literal["succeeded", "failed"]
    resultCode: str | None
    startedAt: str
    reportedAt: str
    idempotentReplay: bool


class ExecutionStatusResponse(TypedDict):
    schemaVersion: Literal[1]
    executionId: str
    authorizationRequestId: str
    authorizationDecisionId: str
    status: ExecutionStatus
    resultCode: str | None
    startedAt: str
    reportedAt: str | None


class ExecutionAuthorizationIssueRequest(TypedDict):
    schemaVersion: Literal[1]
    authorizationDecisionId: str
    externalReference: NotRequired[str]


class ExecutionAuthorizationIssueResponse(TypedDict):
    schemaVersion: Literal[1]
    authorizationDecisionId: str
    authorizationRequestId: str
    expiresAt: str
    executionAuthorizationId: str
    externalReference: str | None
    reference: str
    status: Literal["issued"]


class ExecutionAuthorizationRedeemRequest(TypedDict):
    schemaVersion: Literal[1]
    action: str
    attributes: JsonObject
    reference: str
    tool: str
    approvalContext: NotRequired[dict[str, JsonScalar]]
    resourceType: NotRequired[str]


class PresentedParams(TypedDict):
    action: str
    approvalContext: dict[str, JsonScalar] | None
    attributes: JsonObject
    resourceType: str | None
    tool: str


class ExecutionAuthorizationRedeemResponse(TypedDict):
    schemaVersion: Literal[1]
    authorizationDecisionId: str
    authorizationRequestId: str
    canonicalRequestDigest: str
    executionAuthorizationId: str
    externalReference: str | None
    presentedParams: PresentedParams
    status: Literal["redeemed"]


class ExecutionAuthorizationCompleteRequest(TypedDict):
    schemaVersion: Literal[1]
    outcome: Literal["succeeded", "failed"]
    resultCode: NotRequired[str]
    resultMetadata: NotRequired[dict[str, JsonScalar]]


class ExecutionAuthorizationCompleteResponse(TypedDict):
    schemaVersion: Literal[1]
    completedAt: str
    executionAuthorizationId: str
    idempotentReplay: bool
    resultCode: str | None
    status: Literal["succeeded", "failed"]


class AgentIdentity(TypedDict):
    organizationId: str
    environmentId: str
    agentId: str
    agentDisplayName: str
    agentStatus: Literal["active"]
    credentialPublicPrefix: str


class AgentIdentityResponse(TypedDict):
    status: Literal["authenticated"]
    service: Literal["bastion-gateway"]
    requestId: str
    timestamp: str
    identity: AgentIdentity


T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class IdempotentResult(Generic[T]):
    response: T
    idempotency_key: str

# Product Specification

**Codename:** Bastion  
**Status:** Phase 0 planning; not implemented  
**Scope:** First authorization-and-approval MVP

## Product statement

Bastion is a B2B control point for enterprise AI agents. An agent proposes a sensitive tool action before execution. Bastion authenticates the agent, validates the proposal, evaluates deterministic organization policy, and returns exactly one decision state: `allow`, `deny`, or `approval_required`. Authorized employees resolve pending approvals, agents retrieve the final result, and the platform records a structured audit timeline.

Bastion authorizes actions; it does not execute arbitrary customer tools. The invoice-payment demonstration is always simulated.

## Customers and users

Target customers are organizations deploying internal or customer-facing AI agents that need consistent action authorization, accountable human review, and evidence for operational investigation.

| Persona                         | Goal                                                                            | MVP role examples                  |
| ------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------- |
| Organization owner              | Establish tenant, membership, and ultimate administration                       | `owner`                            |
| Platform/security administrator | Register agents, issue/revoke keys, define/version policies, investigate events | `admin`, `security_admin`          |
| Operations reviewer             | Review exact pending requests and resolve them safely                           | `operator`                         |
| Auditor/read-only stakeholder   | Inspect configurations, decisions, and timelines                                | `viewer`                           |
| AI-agent developer/operator     | Integrate an agent with the runtime API and handle final decisions/idempotency  | agent credential, not a human role |

Permissions will be centralized. Role labels are not compared ad hoc in handlers. The exact permission matrix is a Milestone 3 deliverable.

## Main use cases

1. Create an organization and manage scoped memberships.
2. Create environments such as `sandbox` and register an agent in an environment.
3. Issue, rotate, revoke, and inspect metadata for agent API keys; raw key material is visible once.
4. Create and activate immutable policy versions for an agent/tool/action scope.
5. Submit a proposed action with an idempotency key and receive an initial decision.
6. Review and approve/reject the exact immutable request when human review is required.
7. Poll the decision request until a terminal final decision is available.
8. Investigate the sequence through an organization-scoped audit timeline.

## User stories

- As a security administrator, I can register an agent and copy its new API key once so that the agent can authenticate without Bastion retaining recoverable plaintext.
- As a security administrator, I can define limited declarative policies and preview their scope so that customer code never runs in the evaluator.
- As an agent developer, I can submit the same request safely after a timeout and receive the same decision rather than duplicate decision/approval records.
- As an operator, I can see all material fields and the request digest, then approve or reject only that still-pending exact request.
- As a viewer, I can follow a correlated timeline without seeing secrets or unneeded sensitive payloads.
- As an owner, I can revoke a key and know subsequent authentication attempts fail closed.
- As an investigator, I can identify which immutable policy versions and engine version produced a decision.

## Functional requirements

### Organization and human access

- FR-1: An authenticated user can create an organization subject to a server-side permission/workflow.
- FR-2: Memberships are unique per user and organization and carry one of the five initial roles.
- FR-3: Every human operation is authorized through centralized, server-side permissions and an organization context derived from trusted membership.
- FR-4: Security-relevant administrative changes produce audit events in the same transaction as the changed state.

### Environments, agents, and keys

- FR-5: An authorized administrator can create organization-scoped environments and agents.
- FR-6: Key issuance returns the raw key exactly once and stores only versioned verifier material and non-secret metadata.
- FR-7: Authentication checks organization/agent/environment/key status, expiry, and revocation; any uncertainty fails closed.
- FR-8: Key creation, use outcome, rotation, and revocation produce safely redacted audit events.

### Policies and decisions

- FR-9: Policies use only the effects/operators in `POLICY_LANGUAGE.md`; published versions are immutable.
- FR-10: A proposed action is schema-validated, size/depth bounded, canonically represented, and assigned a digest before evaluation.
- FR-11: Applicable policy selection is scoped by organization, environment, agent, tool, and action.
- FR-12: Precedence is `deny` > `require_approval` > `allow` > default `deny`.
- FR-13: The response is exactly one of `allow`, `deny`, or `approval_required`, with a stable request/decision identifier and safe reason metadata.
- FR-14: A decision records the request digest, matched policy versions, engine version, and evaluation facts needed for reproducibility without logging secrets.
- FR-15: Requests use an idempotency key scoped to organization + agent + operation. Reuse with the same canonical payload returns the original outcome; reuse with a different payload returns a conflict.

### Approvals

- FR-16: `approval_required` creates no more than one pending approval for the decision request.
- FR-17: The dashboard presents the immutable action fields, relevant labels, policy rationale, timestamps, and expiry to an authorized reviewer.
- FR-18: Approve/reject is an atomic conditional transition. Only a pending, unexpired request can transition once.
- FR-19: The final approved outcome is cryptographically/content-digest bound to the exact request reviewed; altered arguments require a new authorization.
- FR-20: Agents can retrieve current/final status using their own scoped credential and request identifier; cross-tenant identifiers reveal nothing.

### Audit

- FR-21: Every authorization attempt (including authentication or validation failure), policy evaluation, decision, approval lifecycle event, and administrative mutation emits a schema-versioned structured event. Pre-authentication events may have no tenant attribution and must not trust a caller-supplied organization ID.
- FR-22: Audit views are organization-scoped and permission-checked; metadata is allowlisted/redacted.
- FR-23: Audit events have stable event IDs, actor/subject context, correlation IDs, timestamps, event type/version, and safe outcome metadata.

## Non-functional requirements

- **Security:** deny by default; fail closed; tenant isolation; least privilege; centralized RBAC; key redaction; request limits; no customer executable code.
- **Correctness:** deterministic policy results for identical normalized input and policy set; transactional state transitions; explicit money/currency semantics.
- **Availability:** stateless gateway instances, bounded dependencies/timeouts, health signals, and graceful overload behavior. Availability must never turn failures into allows.
- **Performance target (to validate):** runtime authorization p95 under 250 ms inside the deployment region when PostgreSQL is healthy and no human approval is involved. This is a target, not a measured result.
- **Auditability:** complete correlated events for defined security operations, with documented retention and integrity controls before pilot.
- **Privacy:** collect/minimize only required fields; configurable retention and regional requirements are unresolved.
- **Accessibility:** control-plane critical paths should target WCAG 2.2 AA; validation is deferred to implementation.
- **Operability:** structured logs, OpenTelemetry-compatible traces, metrics, runbooks, backups, recovery exercises, and safe configuration validation before staging/pilot.

## MVP boundaries

Included: one control plane, one runtime gateway, PostgreSQL-backed state, agent API-key auth, human session/identity integration chosen later, five roles, limited deterministic policies, polling for final status, human approval/rejection, governed lifecycle history, bounded observability, manual incidents, environment telemetry controls, and synthetic invoice scenarios exercised through the direct runtime HTTP contract.

Excluded: arbitrary tool execution; real money movement; generalized workflow orchestration; arbitrary customer code/regex/SQL; policy ML; billing; Kubernetes; Kafka; multi-region active-active; public policy marketplace; SCIM/SAML unless required for a pilot; customer-managed keys; formal compliance/certification; and guarantees of exactly-once external execution.

## Simulated invoice-payment demo

### Proposal schema

The demo proposes: `invoice_id`, `vendor_id`, `vendor_name`, `amount` (decimal string or integer minor units—final API choice required before implementation), `currency`, `destination_country`, `description`, `requested_payment_date`, and `data_classification_labels`, plus envelope fields `environment`, `tool`, and `action`.

The authorized demo tool/action is `invoice_payment.simulate` / `create`. The environment is `sandbox`. Approved/blocked vendors and permitted/prohibited countries are synthetic fixture data. No processor integration exists.

### Expected cases

| Case            | Conditions                                                                                            | Expected initial result |
| --------------- | ----------------------------------------------------------------------------------------------------- | ----------------------- |
| Automatic allow | USD amount < 1,000; approved vendor; permitted country; sandbox; authorized tool/action               | `allow`                 |
| Human review    | USD amount >= 1,000 and < 10,000; approved vendor; permitted country; sandbox; authorized tool/action | `approval_required`     |
| Automatic deny  | USD amount >= 10,000 **or** blocked vendor **or** prohibited country **or** unauthorized tool/action  | `deny`                  |

Any missing/invalid field, unsupported currency semantics, unmatched policy, evaluator/dependency error, or conflicting unsafe condition results in `deny` or a closed error that cannot be interpreted as permission. Deny precedence covers overlapping rules.

Demo sequence: configure synthetic tenant/agent/policies; submit the three cases; review one pending request; approve or reject it; retrieve final state; display correlated audit timelines; simulate locally that only final `allow` would advance. No external payment is attempted.

## MVP acceptance criteria

- A two-tenant test proves tenant A cannot read or mutate tenant B resources even with known identifiers.
- An administrator can create a tenant, environment, agent, and one-time-visible key; revoked keys fail all subsequent authentication.
- Published policies evaluate deterministically with documented type and missing-field behavior.
- The demo cases produce the specified precedence-based results; no real tool or payment endpoint is present.
- A mid-tier request creates one pending approval; an authorized reviewer can resolve it once; concurrent/stale/replayed resolutions fail safely.
- Changing any reviewed action field changes the canonical digest and invalidates reuse of the prior approval.
- Same idempotency key + same payload returns the original result; same key + different payload conflicts; no duplicate approval is created.
- Every defined security operation and authorization attempt has a structured event, correlated wherever a trusted context exists, and automated tests detect credential/header/sensitive-field leakage.
- Runtime failures, invalid input, and no-match policy cases never yield `allow`.
- Critical API, integration, security-negative, and browser flows pass in CI against reproducible local infrastructure.

## Future capabilities (not MVP commitments)

Potential later work includes enterprise SSO/SCIM, separation-of-duties approval rules, multi-person approvals, webhooks with signed delivery, native integrations, browser SDKs, automated incident detection/alerts, advanced analytics, retention/legal hold, export to customer SIEM, customer-managed encryption keys, additional credential methods (mTLS/workload identity), regional deployments, and carefully justified asynchronous delivery. Private pre-release TypeScript and Python server SDKs are implemented in Phase 9.3 but are not published. Each later capability requires explicit product validation and threat-model/ADR updates.

## Open product questions

- Which identity provider and enterprise federation features are required for the first pilot?
- What are the precise permission matrix and separation-of-duties rules (for example, can requestors approve their own requests)?
- What approval TTL, decision retention, audit retention, and deletion requirements apply?
- Should a policy change supersede already-pending approvals, or do pending approvals remain bound to the captured policy result until expiry?
- What money representation and non-USD behavior should the public API adopt?
- What latency, availability, regional residency, and recovery objectives will pilot customers require?

# Architecture

**Status:** Evolving pre-pilot architecture; implementation complete through merged Phase 9.2, with Phase 9.3 private server SDKs implemented locally

## Guiding decisions

Bastion is a small TypeScript monorepo with three deployables: a private Next.js control plane, a public static-content-only Next.js marketing application, and a Fastify runtime gateway. Only the first two are websites. PostgreSQL is the initial system of record. Shared workspace packages define database access, authentication/authorization, policy evaluation, audit emission, types, configuration, visual UI, and observability. The public marketing application may share visual UI only and cannot import private services. The runtime is kept stateless where possible; Redis/BullMQ is not part of the initial design.

This separation isolates human administrative traffic from latency-sensitive agent authorization without introducing unnecessary microservices. It is a security aid, not a complete security boundary: both planes must independently authenticate, authorize, scope, validate, and audit operations.

## System context

- **Enterprise employees** use the control plane to administer organizations, agents, credentials, policies, approvals, governed history, manual incidents, telemetry controls, and audit views.
- **External AI agents** authenticate to the runtime gateway, submit proposed actions, poll decision status, and may report an external execution lifecycle. Agents execute any allowed action outside Bastion.
- **Server SDKs** wrap the existing agent HTTP contract for TypeScript/Node.js and Python. They preserve exact mutation bytes and idempotency keys across safe retries but never execute or retry customer-owned tool effects.
- **Bastion control plane** owns human-facing administrative and review workflows.
- **Bastion runtime plane** owns agent authentication, input validation, idempotency, policy evaluation orchestration, and decision/status APIs.
- **PostgreSQL** stores tenant/configuration state, immutable policy versions, authorization/approval state, agent-reported execution state, manual incidents, telemetry-control settings, idempotency records, and audit events.
- **Human identity** uses invitation-only local passwords and MFA in Phase 9.2. The Checkpoint 2A adapter remains explicitly development-only; OIDC/SAML/SCIM are future enterprise integrations.
- **Operational telemetry backend (TBD)** receives redacted logs, metrics, and traces; it is not an authorization source.

```mermaid
flowchart LR
  Employee[Enterprise employee] -->|TLS + human session| Web[Next.js control plane]
  Agent[External AI agent] -->|TLS + agent key + idempotency key| Gateway[Fastify runtime gateway]

  subgraph Bastion["Bastion deployment"]
    Web --> Auth[Central auth and RBAC]
    Gateway --> AgentAuth[Agent authentication]
    Gateway --> PE[Pure policy engine]
    Web --> Approval[Approval service]
    Web --> Admin[Administration services]
    Auth --> DB[(PostgreSQL)]
    AgentAuth --> DB
    Gateway --> DB
    Approval --> DB
    Admin --> DB
    PE -. validated policy and request values .-> Gateway
    Web --> Audit[Audit package / transactional event writer]
    Gateway --> Audit
    Audit --> DB
    Web -. redacted telemetry .-> Obs[Telemetry backend]
    Gateway -. redacted telemetry .-> Obs
  end

  Identity[Invitation-only password and MFA; future enterprise IdP] -->|verified identity| Web
  Gateway -->|allow / deny / approval_required| Agent
  Agent -. "executes simulated/customer tool externally only after allow" .-> Tool[External tool]
```

The dotted agent-to-tool path is outside Bastion's trust and execution scope. For the demo, `Tool` is a local simulator with no payment integration.

## Major trust boundaries

| Boundary                               | Untrusted side / risk                                                    | Required controls                                                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Internet agent → gateway               | Forged/stolen keys, replay, malformed/oversized input, denial of service | TLS, key verification/revocation, request/idempotency binding, strict schemas, body/depth limits, timeouts, rate/concurrency limits, fail closed |
| Browser → control plane                | Tampered UI calls, session theft, CSRF, privilege escalation             | IdP/session validation, CSRF/origin defenses as applicable, centralized server RBAC, tenant scope, reauthentication for sensitive actions, audit |
| Human IdP → application identity       | Forged/stale assertions or account compromise                            | Standards-based validated tokens, issuer/audience/time checks, secure sessions, membership lookup, incident/revocation path                      |
| Service → PostgreSQL                   | Injection, overbroad queries, cross-tenant joins, compromised service    | Parameterization, scoped data APIs, tenant-qualified constraints, transactions, least-privilege DB roles, encryption, backups, audit             |
| Gateway orchestration → pure evaluator | Type confusion, policy bypass, nondeterministic context                  | Validated normalized input, immutable policy versions, explicit context, engine versioning, pure/no-I/O evaluator                                |
| Decision → human approval              | Request substitution, forged/raced/stale approvals                       | Canonical request digest, exact display, server permissions, transactional conditional transitions, TTL, actor/time capture                      |
| Bastion → telemetry                    | Secret/action leakage or tampering                                       | Allowlisted structured fields, recursive redaction, access/retention controls; telemetry never authorizes decisions                              |
| Bastion → external agent/tool          | Agent may ignore deny, modify/duplicate action, or misread timeouts      | Signed/strongly bound response considered later; request digest and stable IDs now; SDK safe defaults; customer executor remains responsible     |
| Tenant A → tenant B                    | Known identifiers or application defects crossing isolation              | Trusted org context on every operation, tenant-qualified relationships, negative two-tenant tests, non-enumerating errors                        |

## Control plane and runtime plane

### Control plane (`apps/web`)

Responsible for invitation-only password/MFA authentication and future enterprise identity integration; organization/membership/environment/agent administration; key issuance/revocation UI; policy authoring/version activation; approval queues and atomic resolution; governed history and observability; manual incidents; environment telemetry controls; audit exploration; and server-side permissions. It never trusts hidden/disabled UI controls as authorization and never exposes stored raw key material.

### Runtime plane (`apps/gateway`)

Responsible for agent-key authentication, request validation/limits, canonicalization/digest, idempotency, loading applicable policy versions through scoped data access, calling the pure engine, transactionally persisting decision/approval/audit rows, returning the three-state initial result, and scoped status retrieval. It does not execute customer tools and does not turn dependency errors into `allow`.

The planes share packages but not HTTP handlers or authorization assumptions. A later deployment may use different database roles and network policies to limit each plane's reachable tables/operations.

## Component responsibilities

| Component                 | Responsibility                                                             | Must not do                                                       |
| ------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `apps/web`                | Human control-plane routes and UI                                          | Trust client role claims; evaluate security only in browser       |
| `apps/gateway`            | Agent-facing runtime API and orchestration                                 | Execute tools; contain policy semantics in handlers               |
| `apps/demo-agent`         | Synthetic invoice proposals and external execution simulation              | Contact banks/processors or use real credentials/data             |
| `packages/db`             | Drizzle schema, migrations later, transactions, tenant-scoped repositories | Hide organization scope; expose raw unrestricted helpers casually |
| `packages/policy-engine`  | Pure validation-ready condition matching and precedence                    | Perform I/O, read clock, execute code/regex/SQL, silently coerce  |
| `packages/sdk-typescript` | Safe typed submission/polling client with timeout/idempotency guidance     | Execute customer tools or treat errors as allow                   |
| `packages/shared`         | Wire/domain schemas, canonical types, constants                            | Accumulate service business logic indiscriminately                |
| `packages/auth`           | Human auth integration, agent verifier, centralized RBAC/permissions       | Log credentials or accept client-supplied tenant authority        |
| `packages/audit`          | Event contracts, redaction, transactional event creation                   | Accept arbitrary sensitive metadata; claim absolute immutability  |
| `packages/observability`  | Pino config, redaction, metrics/tracing conventions                        | Record auth headers, secrets, or full action payloads             |
| `packages/config`         | Typed startup configuration and secret references                          | Commit defaults that weaken production security                   |
| `packages/ui`             | Shared accessible visual components                                        | Implement authorization decisions                                 |

Phase 8 read services derive governed history and observability from existing lifecycle tables in
repeatable-read transactions. They do not write a parallel history projection. Optional telemetry
controls are enforced in runtime transactions for new records, while committed idempotent replays
retain their original meaning.

## Authorization request lifecycle

1. Gateway enforces transport, content type, request size/depth, timeouts, and rate/concurrency controls.
2. It parses a non-secret key identifier, retrieves the candidate key in a tenant/agent-safe way, verifies secret material in constant-time-compatible logic, and checks status/expiry/revocation. Failures are generic and audited without credentials.
3. It validates the envelope and action schema, canonicalizes permitted fields, and computes a versioned request digest. Invalid requests cannot authorize execution.
4. Within the authenticated organization/agent scope, it claims an authorization-request row keyed
   by the organization, agent, and idempotency-key digest. Existing same-key/same-digest requests
   return the stored response; digest mismatch is a conflict. Concurrent claims serialize through a
   unique constraint/transaction.
5. It loads enabled applicable immutable policy versions by organization, environment, agent, tool, and action.
6. The pure engine evaluates validated conditions and returns matched policy IDs/versions and effect. Precedence is deny, approval, allow, then default deny.
7. One database transaction writes the authorization request and initial decision with bounded
   matched-rule/snapshot evidence. For a new `approval_required` decision, Phase 6 inserts exactly
   one approval request in that same transaction. It stores no raw attributes and creates no runtime
   audit event. Any error rolls the transaction back.
8. The gateway returns response schema version 2 with `allow`, `deny`, or `approval_required`, stable
   identifiers, safe evidence, and bounded approval metadata where applicable. An HTTP/network error
   is not permission.
9. For approval, the control plane loads the exact tenant-qualified request and safe optional context,
   reloads current session/RBAC state, and presents bounded evidence.
10. Approval/rejection locks organization, operational resources, request, and existing resolution;
    obtains fresh PostgreSQL time; and inserts the first immutable resolution only while pending and
    unexpired. Approvals additionally require an active agent/environment. Race losers receive a
    safe conflict.
11. The authenticated agent polls only its own request. Credential verification and current-state
    locking precede fresh database time and a separate durable poll bucket. The response contains
    lifecycle state only.
12. An eligible agent may report one execution start and one terminal result through separately
    authenticated Phase 7 endpoints. The report is an agent assertion: Bastion does not execute or
    independently verify the external action and issues no execution token or permit.
13. Authorized humans may inspect a derived governed lifecycle, bounded observability, and manual
    incidents. These reads use one PostgreSQL timestamp per response and remain scoped to the
    session's current organization.

## Expected data flows

### Administrative flow

Verified human identity → session → organization membership → centralized permission → validated command → organization-scoped transaction → state + audit event → redacted response/telemetry.

Phase 2 implements the human tenant-control prefix. The opaque session token
contains a bounded UUID lookup ID and random secret. Verification loads that exact row by ID, hashes
the supplied token, compares it to the stored verifier with `timingSafeEqual`, then checks expiry,
revocation, user status, organization status, and active membership. State-changing browser requests
require an exact configured origin. Checkpoint 2B adds centralized permissions, active-organization
switching, tenant-qualified repositories, organization-row locking for mutations, and transactional
administrative audit events. It does not add any runtime-plane agent capability.

Phase 3 adds the next bounded identity layer. An agent is permanently assigned to one organization
and environment. A versioned bearer credential contains a non-secret UUID lookup ID and 256-bit
secret; PostgreSQL stores only a fixed 32-byte SHA-256 verifier and safe metadata. Runtime
authentication derives organization, environment, agent, and credential IDs exclusively from the
verified row and live relationships. `GET /v1/agent/whoami` proves that trusted context without
implementing policy or decision behavior.

### Runtime flow

Agent key → verifier/status checks → validated and bounded proposal → canonical digest/idempotency → scoped policy versions → pure evaluation → transactional request/initial-decision/conditional-approval persistence → three-state response → scoped approval polling → eligible execution start/result report.

Phase 5 implements the durable initial decision. Phase 6 adds atomic approval creation and
agent-qualified lifecycle polling. Phase 7 records the external agent's bounded start/result
assertions while leaving execution outside Bastion. Phase 8 derives governed history and bounded
analysis from those committed records, adds manual incident records, and applies prospective
environment controls to new optional telemetry.

### Execution-reporting flow

Agent credential → current locked identity revalidation → durable write/status rate bucket → exact
tenant/agent decision or execution lookup → eligibility/idempotency check → one execution start →
optional one terminal result. Approval validity gates start, not a terminal result after a start has
committed. All correctness timestamps come from PostgreSQL after identity locks.

### Approval flow

Authorized reviewer → scoped pending request → immutable safe evidence/context display → insert-only human resolution → derived lifecycle state → agent status poll.

No raw credential or authorization header enters action data, audit metadata, logs, or traces. Sensitive invoice descriptions/classification data require explicit field minimization and display/access policy during implementation.

## Database planning

No migrations are created in Phase 0. All tenant-owned tables include `organization_id`; IDs use non-sequential opaque values, but opacity is not authorization. Timestamps are server-generated UTC. Security state changes use transactions and tenant-qualified uniqueness/foreign keys where practical.

| Entity                               | Purpose and important fields                                                                                                                  | Relationships / constraints                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `users`                              | Human identity (`id`, IdP subject/provider, display metadata, status, timestamps)                                                             | Identity unique by issuer + subject; no global role                                                                                  |
| `user_sessions`                      | Opaque human-session lookup ID, token verifier/version, user, active organization, expiry/revocation/last-use timestamps                      | Raw token absent; active organization must correspond to the same user's membership; user status is rechecked on every request       |
| `organizations`                      | Tenant root (`id`, name/slug, status, timestamps)                                                                                             | Owns all tenant resources                                                                                                            |
| `organization_memberships`           | Human membership and role (`organization_id`, `user_id`, role, status)                                                                        | Unique org + user; references both; changes audited                                                                                  |
| `environments`                       | Isolation/scope such as sandbox (`id`, `organization_id`, name, kind, status)                                                                 | Unique org + name; agents/policies/requests reference tenant-consistent environment                                                  |
| `agents`                             | Registered workload (`id`, `organization_id`, `environment_id`, name, status)                                                                 | Unique within tenant/environment; owns keys and requests                                                                             |
| `agent_credentials`                  | Non-secret credential ID, fixed verifier version/digest, agent/org IDs, expiry, last-used and revocation metadata                             | Raw secret absent; multiple credentials support rotation; lookup ID never bypasses org/agent/environment validation                  |
| `policies`                           | Stable policy identity, organization scope, name/status/target metadata                                                                       | Has many immutable versions; active version pointer/change audited                                                                   |
| `policy_versions`                    | Immutable language version, normalized definition, content digest, author/time/version number                                                 | Unique policy + version; no in-place edits; referenced by evaluation evidence/join table if needed                                   |
| `authorization_requests`             | Immutable digest/schema version, organization/environment/agent/credential, normalized tool/action/resource, received time, attributes digest | One logical request per organization + agent + idempotency digest; raw attributes and raw key absent                                 |
| `authorization_decisions`            | Initial effect, safe reason code, engine version, decided time, exact allow-start deadline, bounded matched rules and policy snapshot         | Exactly one immutable initial decision per request; new allow decisions persist their deadline; legacy missing deadlines fail closed |
| `approval_requests`                  | Decision/request binding, tenant/environment/agent scope, optional bounded context, creation and pending expiry                               | Exactly one per Phase 6 approval-required decision; legacy Phase 5 rows are not backfilled                                           |
| `approval_resolutions`               | One outcome, resolver user/role snapshot, resolution time, approved-valid-until, optional note                                                | At most one per approval request; inserted only while unresolved and unexpired; never updated                                        |
| `executions`                         | Agent-reported start bound to tenant, agent, decision, reporting credential, optional external reference, and approval provenance             | One per authorization decision; eligible allow or currently approved decision; no execution authority                                |
| `execution_results`                  | One terminal agent assertion with outcome, optional canonical result code, bounded flat metadata, and reporting credential                    | At most one per execution; insert-only application path                                                                              |
| `incidents`                          | Manual tenant investigation with bounded text, severity/status, optional environment, and optimistic version                                  | Current state only; organization/environment qualified; no automatic detection                                                       |
| `incident_events`                    | Typed append-only-oriented creation, note, status, severity, and action-link events                                                           | No arbitrary event JSON; bounded note text; tenant-qualified incident/action references                                              |
| `incident_action_links`              | Relationship between a manual incident and an existing governed authorization request                                                         | Maximum 100 per incident in the service; environment scope checked transactionally                                                   |
| `telemetry_data_controls`            | Prospective environment modes for optional approval context, execution references, and result metadata                                        | One versioned settings row per organization/environment; missing row means `allow_safe`                                              |
| `telemetry_data_control_keys`        | Canonical allow/block keys for optional object metadata                                                                                       | Tenant/environment qualified; strict ASCII identifier; maximum counts enforced by validation                                         |
| `audit_events`                       | Append-only-oriented schema-versioned event with org, event ID/type/time, actor/subject, correlation, safe metadata/digests                   | No update/delete application path; inserted transactionally with business state; integrity/archival hardening later                  |
| `agent_authorization_rate_limits`    | Credential-scoped fixed-window count and timestamps                                                                                           | Unique organization + credential; database-serialized initial abuse limit                                                            |
| `agent_approval_status_rate_limits`  | Dedicated credential-scoped approval-poll count and timestamps                                                                                | Separate from authorization capacity; consumed only after successful current authentication                                          |
| `agent_execution_write_rate_limits`  | Shared start/result credential fixed window                                                                                                   | Serialized after successful authentication                                                                                           |
| `agent_execution_status_rate_limits` | Dedicated execution-status credential fixed window                                                                                            | Separate from lifecycle-write capacity                                                                                               |

Likely supporting entities include `decision_policy_matches` for exact evaluated/matched version evidence and possibly `outbox_deliveries` only when external asynchronous export is introduced. These are not required to be implemented in the first schema cut.

Key relationship sketch:

```text
users --< organization_memberships >-- organizations
organizations --< environments --< agents --< agent_credentials
organizations --< policies --< policy_versions
agents --< authorization_requests --1 authorization_decisions --0..1 approval_requests --0..1 approval_resolutions
authorization_decisions --0..1 executions --0..1 execution_results
organizations --< audit_events
agent_credentials --1 agent_authorization_rate_limits
agent_credentials --1 agent_approval_status_rate_limits
agent_credentials --1 agent_execution_write_rate_limits
agent_credentials --1 agent_execution_status_rate_limits
```

Row-level security may provide defense in depth later, but application-enforced trusted organization scope and database constraints are mandatory regardless. The trade-offs of RLS, partitioning, audit hashing, and retention require separate ADRs before adoption.

## Audit event strategy

Every meaningful event has `event_id`, `schema_version`, `event_type`, `occurred_at`, actor type/id, subject type/id, correlation/trace/request IDs, outcome/reason code, and an allowlisted metadata object. `organization_id` is mandatory once derived from authenticated context; a pre-authentication failure may omit it and must never copy an untrusted tenant claim into that field. Action payload digests and policy version IDs establish linkage without copying secrets into metadata.

Business writes and administrative audit rows share a transaction. Phase 5/6 do not create a
per-request runtime audit event; the authorization request and decision rows are its durable runtime
record, while approval request/resolution rows are the dedicated operational workflow history and
rejected pre-authentication attempts use redacted operational logs. Phase 7 execution and result
rows are likewise operational lifecycle data and do not create Administrative Activity events. A
correlated runtime event catalog and external export remain Milestone 8 work. Future external export uses an
outbox/at-least-once delivery model with consumer deduplication. Database permissions should deny
application updates/deletes to audit rows where feasible; archival, integrity chaining/signatures,
WORM storage, and customer export remain future hardening. We therefore describe audit as
structured and append-only-oriented, not immutable.

## Deployment foundation

- Three stateless service images are externally routed independently: marketing at `bastion.ai`,
  private web at `app.bastion.ai`, and the gateway API at `api.bastion.ai`. A reviewed edge
  terminates TLS, preserves the public Host header, and forwards only to the relevant service.
- PostgreSQL remains private. Web and gateway use a runtime DML identity; a distinct one-off job uses
  migration credentials. Ordinary service startup never applies migrations.
- Production images are pinned, multi-stage, standalone/production-only, and run as a numeric
  non-root user. Compose is an isolated local validation harness, not a production orchestrator.
- Secrets live in a deployment secret manager, never repository files or image layers. Phase 3
  bearer verifiers have no pepper under ADR 0011; future verifier changes require versioning and migration.
- Egress from the gateway is restricted; it has no need to reach customer tools. The demo has no real payment network access.
- Observability receives redacted structured data. Access, retention, alerting, backups, restore testing, RPO/RTO, and incident response must be defined before staging/pilot.
- GitHub Actions lint, type-check, test, scan repository boundaries, verify migration drift, build all
  application workspaces, and inspect production container targets. External deployment,
  production identity, backup evidence, monitoring, capacity validation, and pilot readiness remain
  later Phase 9 work.

## Explicit MVP non-goals

No arbitrary tool execution or independent execution verification, real payment processing, arbitrary customer code, regex/SQL policies, generalized workflow engine, multi-person approvals, billing, Kafka, Kubernetes, custom ML, Redis/BullMQ without proven need, multi-region active-active, formal certification/compliance claim, perfect tamper-proof audit, or exactly-once guarantee for external side effects.

## Architecture uncertainties

- Production human IdP and enterprise federation requirements; the development adapter is not a production choice.
- Hosting cloud/region, data residency, retention, recovery, and service-level objectives.
- Approval self-review and policy-change invalidation rules.
- Public API money and canonical JSON format; response authenticity requirements.
- Whether PostgreSQL RLS is worthwhile as defense in depth for the first pilot.
- Audit integrity/export design and which sensitive proposal fields may be retained or displayed.

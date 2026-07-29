# Threat Model

**Status:** Initial design-time STRIDE assessment; revisit at every security-sensitive milestone  
**Scope:** MVP control plane, runtime gateway, shared packages, PostgreSQL, human identity boundary, telemetry, SDK/demo boundary

This document records planned and incrementally implemented mitigations, not proof that the system
is secure. Phase 5 implements strict runtime parsing, durable idempotency, initial decisions,
bounded evidence, and a database-backed credential rate limit. Phase 6 adds atomic approval
creation, immutable resolution, expiry, tenant/agent-scoped reads, and a separate polling rate limit;
Phase 7 adds credential-authenticated, tenant-scoped agent execution assertions with one start and
one terminal result, separate rate limits, and no execution authority;
operational controls and independent review remain incomplete.

## Security objectives and assets

Primary objectives are correct deny-by-default decisions; tenant isolation; authentic agent and human identities; integrity and single-use semantics of approvals and execution reports; confidentiality of API keys and sensitive proposals; availability that fails closed; and complete, attributable, tamper-evident-oriented audit evidence.

Assets include agent API-key material/verifiers; human sessions and membership/permission state; organization, agent, environment, vendor, and policy configuration; immutable policy versions; action proposals and canonical digests; decisions, approvals, and agent-reported execution state; idempotency state; audit events; encryption/pepper/signing secrets; logs/traces; and service/database availability.

## Assumptions and trust model

- TLS terminates at a trusted managed edge or service endpoint with authenticated internal hops.
- Production human identity will come from a selected standards-based provider. Checkpoint 2A's synthetic identity adapter is local-only, must be explicitly enabled, and is rejected by production configuration; membership and authorization remain Bastion responsibilities.
- PostgreSQL and the secret manager are trusted infrastructure with least-privilege access; compromise of either remains a major residual risk.
- External agents and tools may be buggy or malicious. Bastion cannot force them to honor a deny or prevent a modified/duplicate external side effect.
- The browser, client-provided IDs/roles, action payload, headers, and telemetry consumers are untrusted for authorization.
- Customer executable code never runs in Bastion. The demo is synthetic and has no payment connectivity.

## STRIDE summary

- **Spoofing:** stolen keys, forged human sessions/approvals, cross-tenant identifier confusion.
- **Tampering:** altered action arguments, policies, decisions, approval transitions, idempotency records, or audit evidence.
- **Repudiation:** incomplete or ambiguous events, shared accounts/keys, unbound approvals.
- **Information disclosure:** tenant crossover, verbose errors, credentials or action data in telemetry/audit.
- **Denial of service:** request floods, expensive authentication/evaluation, database saturation, oversized/deep payloads.
- **Elevation of privilege:** broken server RBAC, role/membership manipulation, policy applicability bypass, confused deputy.

## Threat register

Each entry states the planned MVP control. “Deferred” items are not silently required for initial functionality but must be reconsidered before the relevant deployment risk.

### T1 — Cross-tenant data access (S/I/E)

- **Threat:** An authenticated actor supplies or discovers another tenant's resource ID, or a join/query omits organization scope, exposing or mutating data.
- **Affected assets:** All tenant configuration, proposals, decisions, approvals, keys, memberships, and audit events.
- **Planned mitigation:** Derive organization from authenticated context; require `organization_id` in tenant repository APIs and every predicate/join; use tenant-qualified uniqueness/foreign keys where practical; non-enumerating errors; centralized RBAC; two-tenant negative integration tests and raw-query review.
- **Residual risk:** Application bugs, unsafe administrative SQL, caches/jobs losing context, and schema relationships that cannot enforce composite scope.
- **Deferred work:** Evaluate PostgreSQL RLS and separate per-plane DB roles; automated query linting/security review; tenant-specific encryption/partitioning if justified.

### T2 — Stolen or leaked agent API keys (S/I)

- **Threat:** An attacker impersonates an agent after reading plaintext from storage, logs, CI, UI, developer systems, or transit.
- **Affected assets:** Agent identity, decisions, rate limits, audit attribution, proposal confidentiality.
- **Planned mitigation:** High-entropy split keys; one-time display; store only the versioned 32-byte
  SHA-256 verifier defined by ADR 0011; TLS; centralized redaction; generic errors; scoped,
  expiring/revocable credentials; rotation; and throttled last-use timestamps.
- **Residual risk:** Theft from the agent runtime or one-time display, malicious tenant administrators, and undetected use before revocation.
- **Deferred work:** Workload identity/mTLS, keyed verifier/pepper migration if later justified,
  customer IP/network restrictions, automated anomaly response, HSM-backed material, and secret
  scanning integrations.

### T3 — Replayed authorization/status requests (S/T/D)

- **Threat:** A captured or timed-out request is replayed to create repeated decisions/approvals or confuse the agent.
- **Affected assets:** Decision correctness, approval queue, capacity, audit clarity.
- **Planned mitigation:** TLS; required idempotency key scoped by organization + agent + operation; bind it to canonical request digest; unique constraint and transactional claim; same payload returns prior result and different payload conflicts; status access scoped to the originating agent.
- **Residual risk:** A key thief can submit new idempotency keys; replay protection does not stop the external agent from repeating a tool action.
- **Deferred work:** Optional signed request timestamp/nonce window, mTLS, abuse analytics; validate compatibility with offline/retry requirements first.

### T4 — Duplicate external execution (T/R)

- **Threat:** The agent receives/retries an allow and invokes a customer tool more than once despite a single Bastion decision.
- **Affected assets:** Customer business systems and, in future use cases, financial/irreversible effects.
- **Planned mitigation:** Stable decision/request IDs and request digest; exactly one Bastion execution record per decision; independent start/result idempotency; one terminal result; Phase 9.3 SDKs preserve exact Bastion mutation bytes/keys and never retry customer-owned callbacks; customer-tool idempotency remains mandatory; demo reports remain synthetic.
- **Residual risk:** Bastion is not on the execution path and cannot guarantee executor behavior or exactly-once effects.
- **Deferred work:** Tool-side receipt protocol, signed authorization grants with audience/expiry, execution acknowledgements, connectors—only with a separately threat-modeled product expansion.

### T5 — Forged approval (S/T/R/E)

- **Threat:** A caller fabricates an approval API call, resolver identity, or final state without an authorized reviewer.
- **Affected assets:** Approval integrity, final decisions, audit attribution.
- **Planned mitigation:** Verified secure human session; exact-origin and streamed form defenses;
  centralized `approvals:decide`; current tenant/session/user/membership revalidation; stable lock
  order; post-lock PostgreSQL time; one insert-only resolution; enum-bounded role snapshot; generic
  responses. Approval workflow rows are dedicated operational evidence rather than administrative
  activity events.
- **Residual risk:** Compromised reviewer/session, server/auth package flaws, or privileged database modification.
- **Deferred work:** Step-up authentication, separation of duties, cryptographic approval receipts, multi-person approval, independent integrity monitoring.

### T6 — Approval race (T/R)

- **Threat:** Two reviewers, expiry processing, or retries resolve the same pending request with inconsistent outcomes.
- **Affected assets:** Approval and final-decision consistency; audit sequence.
- **Planned mitigation:** Lock organization, operational resources, request, and existing resolution
  before fresh PostgreSQL time; check pending expiry before inserting; unique one-resolution
  constraint; deterministic conflict response; no success claim before commit; real lock-barrier
  concurrency tests.
- **Residual risk:** Incorrect isolation/transaction boundaries or delayed clients displaying stale state.
- **Deferred work:** Formal state-machine/property testing and distributed concurrency/load testing; queue-based expiry only if needed.

### T7 — Privilege escalation and membership abuse (S/T/E)

- **Threat:** A viewer/operator calls privileged endpoints, changes a role, targets a different organization, or abuses owner lifecycle gaps.
- **Affected assets:** All administrative configuration, credentials, policies, approvals, and evidence.
- **Planned mitigation:** Central permission map and server authorization on every command/read; no client role trust; organization derived from verified membership; sensitive role transitions constrained and audited; last-owner invariants; permission matrix tests.
- **Residual risk:** Misdesigned permissions, compromised owner, stale sessions after role change, hidden endpoints.
- **Deferred work:** Enterprise IdP group sync/SCIM, step-up auth, just-in-time privilege, approval for high-risk admin changes, regular access review.

### T8 — Policy bypass or applicability manipulation (T/E)

- **Threat:** A caller uses a different environment/agent/tool/action, malformed path, type confusion, missing field, or disabled policy to evade restrictions.
- **Affected assets:** Authorization correctness and customer tools.
- **Planned mitigation:** Bind environment/agent to authenticated credential rather than trusting claims; strict envelope/action schemas and normalization; exact target matching; immutable enabled versions; pure engine; explicit type/missing semantics; no match/error defaults deny; record evaluated versions.
- **Residual risk:** Schema gaps, administrative misconfiguration, canonicalization differences, and application/evaluator version skew.
- **Deferred work:** Policy simulation/linting, signed version bundles, differential/fuzz testing, change approval, staged rollout.

### T9 — Conflicting policies (T/R)

- **Threat:** Multiple applicable rules produce contradictory effects, surprising an administrator or creating nondeterministic results.
- **Affected assets:** Decision correctness, explainability, approval workload.
- **Planned mitigation:** Fixed precedence `deny` > `require_approval` > `allow` > default deny; deterministic ordering solely for evidence; immutable versions; show all matched rules; truth-table tests independent of storage order.
- **Residual risk:** Administrators may misunderstand broad overlapping targets, causing excess denials/approvals.
- **Deferred work:** Conflict analysis, policy preview/simulation against synthetic/history data, change review workflow.

### T10 — Secret or sensitive data leakage in logs/audit/traces (I)

- **Threat:** Authorization headers, raw keys, cookies, invoice descriptions, labels, or full request bodies enter operational or audit systems.
- **Affected assets:** Credentials, customer confidential data, privacy obligations.
- **Planned mitigation:** Never log bodies/headers by default; allowlisted structured fields; recursive centralized redaction before serialization; safe reason codes/digests; execution references/result metadata excluded from logs; separate audit contract; public error minimization; tests with sentinel secrets; restricted telemetry access/retention.
- **Residual risk:** New fields, third-party middleware, stack traces, database logs, support tooling, and pre-redaction instrumentation.
- **Deferred work:** Data loss prevention scanning, field-level retention controls/tokenization, customer-managed export, formal data inventory/privacy review.

### T11 — Audit tampering, omission, or repudiation (T/R)

- **Threat:** An actor changes/deletes events, performs a state change without an event, or exploits ambiguous identity/time/correlation.
- **Affected assets:** Investigation evidence, accountability, policy/approval history.
- **Planned mitigation:** Schema-versioned IDs/timestamps/actors/subjects/correlation; business state + audit row in one transaction; restricted append-only application permissions; no update/delete code path; event completeness tests and backups.
- **Residual risk:** Privileged DB/cloud operator or total database compromise can modify rows/backups; clock/source identity issues; transactionally rolled-back attempts need separate operational telemetry.
- **Deferred work:** Hash chaining/signatures, external/WORM archive, trusted timestamping, customer SIEM export, continuous reconciliation. Do not call current storage immutable.

### T12 — Compromised administrator account (S/T/I/E)

- **Threat:** An attacker with an admin/owner session creates keys, weakens policies, approves actions, or exports sensitive data.
- **Affected assets:** Tenant configuration, credentials, decisions, approvals, data, audit.
- **Implemented mitigation:** Invitation-only Argon2id passwords, TOTP MFA, one-use recovery codes, verifier-only opaque sessions/tokens, idle and absolute expiry, session rotation/revocation for security changes, PostgreSQL-backed HMAC-keyed rate limits, generic authentication errors, least-privilege roles, server checks, and safe audit/notification boundaries.
- **Residual risk:** Authorized-looking malicious actions may succeed before detection; an owner has broad legitimate authority.
- **Deferred work:** Enterprise IdP/SSO, enforced organization-wide MFA policy, separation of duties, dual control, anomaly detection, access reviews, tenant alerts, and break-glass governance.

### T13 — Gateway denial of service or dependency exhaustion (D)

- **Threat:** High request volume, expensive verifier calls, connection exhaustion, or database/IdP/telemetry failure makes authorization unavailable.
- **Affected assets:** Gateway/control-plane availability; agent business continuity.
- **Planned mitigation:** Edge and per-key/IP rate/concurrency limits; bounded timeouts/body/connection pools; stateless horizontal scaling; cheap rejection before expensive work where safe; health/overload signals; telemetry backpressure; PostgreSQL tuning; fail closed.
- **Residual risk:** Fail-closed outages block legitimate actions; distributed attacks and database bottlenecks may overwhelm limits.
- **Deferred work:** Capacity tests/SLOs, autoscaling, managed DDoS controls, circuit breakers, isolated tenant quotas, carefully threat-modeled cached policy bundles.

### T14 — Oversized or deeply nested JSON (D/T)

- **Threat:** Huge bodies, excessive nesting/arrays/strings, duplicate keys, or pathological values exhaust parser/evaluator resources or create interpretation differences.
- **Affected assets:** Availability, canonical digest correctness, policy decisions.
- **Planned mitigation:** Edge/server byte limits; content-type enforcement; parser depth/property/array/string limits; reject duplicate/ambiguous encodings if parser permits; finite numeric/money checks; schema caps; bounded condition count; canonicalization tests; reject before persistence/evaluation.
- **Residual risk:** Parser/library vulnerabilities and payloads within limits that remain computationally costly.
- **Deferred work:** Fuzzing, parser differential tests, adaptive abuse protection, streaming validation only if necessary.

### T15 — Confused-deputy behavior (S/E)

- **Threat:** An agent credential for one environment/tool/action gets Bastion to authorize another, or a caller treats an approval/decision intended for one executor/audience as authority elsewhere.
- **Affected assets:** Authorization scope and external customer tools.
- **Planned mitigation:** Bind credential → organization/agent/environment; exact tool/action targets; include audience/context and canonical digest in decision; scoped status retrieval; deny unknown tools/actions; SDK requires matching IDs/digest; no execution authority in Bastion. Phase 7 reports are accepted only from the same agent scope and are not permits.
- **Residual risk:** External tools cannot currently cryptographically verify a Bastion result and may trust caller-provided claims.
- **Deferred work:** Audience-bound signed grants/receipts, workload identity, tool adapter protocol, executor acknowledgement.

### T16 — Stale/reused approvals (T/E)

- **Threat:** A completed, rejected, expired, superseded, or old-policy approval is reused to obtain or imply permission.
- **Affected assets:** Final decisions, approval integrity, customer tools.
- **Planned mitigation:** Immutable request plus one insert-only resolution; pending and approved TTLs
  derived from trusted database time; status endpoint derives current state; approval remains bound to
  its exact decision/evidence; no bearer approval token or execution grant; resolved/expired rows
  cannot transition. Legacy Phase 5 replays fail safely rather than receiving manufactured approval
  rows.
- **Residual risk:** Policy/config changes while a request is pending need a defined invalidation rule; external agents may cache old allows.
- **Deferred work:** Decide policy-change supersession; short-lived signed grants if added; revocation distribution and maximum execution window.

### T17 — Action arguments modified after approval (T/E)

- **Threat:** An agent obtains approval for benign arguments, then changes amount, vendor, country, tool/action, or labels before execution.
- **Affected assets:** Approval meaning, decision correctness, external business systems.
- **Planned mitigation:** Validate/canonicalize the immutable proposal; the versioned request digest
  covers material envelope fields and optional bounded approval context; reviewer sees typed safe
  context and exact stored policy evidence; changed content conflicts under the same idempotency key
  and requires a new request. Phase 7 binds a report to that exact decision but still issues no execution authority.
- **Residual risk:** Bastion cannot observe the actual external invocation; canonicalization bugs or an untrusted executor can ignore the binding.
- **Deferred work:** Tool-side verification of audience-bound signed authorization grant and execution receipt; independent connector only if product scope changes.

### T18 — Policy or administrative supply-chain/configuration tampering (T/E)

- **Threat:** Vulnerable dependencies, CI artifacts, environment configuration, or privileged deployment changes alter authorization behavior.
- **Affected assets:** All service code, policy evaluation, secrets, decisions, audit.
- **Planned mitigation:** Pinned lockfile and package manager; exact container base digest; full-SHA
  GitHub Actions; minimal reviewed dependencies; strict production configuration; separate
  migration/runtime identities; repository secret/artifact checks; build, test, migration-drift, and
  container-boundary validation.
- **Residual risk:** Maintainer/CI compromise, malicious upstream, misconfigured deployment, and zero-days.
- **Deferred work:** Provenance/SBOM/signing, hermetic builds, dependency policy, runtime integrity controls, external assessment.

### T19 — Forged or misleading execution report (S/T/R)

- **Threat:** A compromised or buggy agent reports an execution that never happened, reports the
  wrong outcome, or attaches misleading external references/result metadata.
- **Affected assets:** Operational lifecycle history, investigations, customer trust, and downstream
  automation that might incorrectly treat a report as proof.
- **Planned mitigation:** Current locked credential/tenant/agent revalidation; one execution per
  exact eligible decision; one insert-only terminal result; bounded typed metadata; reporting
  credential provenance; tenant-scoped views; explicit UI and documentation that reports are agent
  assertions and Bastion did not execute or independently verify them.
- **Residual risk:** The authenticated agent is the source of the assertion and can lie or be wrong;
  database records prove receipt by Bastion, not the external side effect.
- **Deferred work:** Independently verifiable tool receipts, signed executor attestations, native
  connectors, anomaly detection, retention/export policy, and investigation tooling.

### T20 — Governed-history inconsistency or tenant leakage (I/T)

- **Threat:** A join, filter, cursor, or stale clock produces a mixed lifecycle, exposes another
  tenant, or misstates expiry.
- **Affected assets:** Tenant confidentiality, investigations, and operator decisions.
- **Planned mitigation:** Every relationship and predicate is organization-qualified; filters run
  in PostgreSQL before a bounded limit; stable time/ID cursors; one fresh PostgreSQL timestamp and a
  repeatable-read transaction per response; corrupted relationships fail to `unavailable` or safe
  not-found; two-tenant and boundary tests.
- **Residual risk:** Complex joins can contain implementation defects; legacy pre-migration allow
  decisions lack a provable deadline and therefore render as unavailable rather than inferred.
- **Deferred work:** Pilot-scale query review, broader configuration provenance, PostgreSQL RLS
  evaluation, and independent tenant-isolation testing.

### T21 — Incident text or optional telemetry disclosure (I/E)

- **Threat:** Customer-controlled notes, approval context, references, or result metadata contain
  secrets/XSS payloads or are exposed to lower-privileged users and logs.
- **Affected assets:** Customer confidential data, credentials, browser sessions, and investigation
  integrity.
- **Planned mitigation:** Strict bounded scalar schemas, React text escaping, no arbitrary JSON
  rendering, audit/log metadata allowlists, built-in protected-key rejection, environment capture
  modes, and `sensitive_telemetry:view`. Operator/viewer queries do not select sensitive columns.
- **Residual risk:** Allowed values remain untrusted customer data and privileged viewers may see
  sensitive content supplied under permissive settings.
- **Deferred work:** Field classification, encryption/tokenization, retention/deletion, access
  reviews, DLP, and customer-managed exports.

### T22 — Telemetry-control race or idempotency reinterpretation (T/R)

- **Threat:** A settings change races a new lifecycle write, silently strips fields, or changes the
  meaning of an already committed idempotent request.
- **Affected assets:** Request integrity, durable evidence, and configuration accountability.
- **Planned mitigation:** Common organization-first lock order; current settings loaded inside the
  lifecycle transaction; disallowed fields reject rather than strip; committed same-key replay is
  returned before current-setting enforcement; new keys use current committed settings; safe audit
  events contain modes/counts but no configured keys or values.
- **Residual risk:** Organization and credential serialization favors correctness over throughput;
  old records remain visible under the permissions in effect at read time.
- **Deferred work:** Benchmarks, finer-grained locking if justified, retroactive data lifecycle
  tools, and database-role separation.

## Abuse and failure cases to test

Before MVP acceptance, automated testing must cover two-tenant known-ID access; revoked/expired/wrong-agent keys; same/different-payload idempotency retries; policy input type/missing/boundary cases; evaluator error/default deny; overlapping effects; oversized/deep payload rejection; cross-agent status reads; approval authorization, expiry, reuse and concurrency; execution eligibility, one-start/one-result uniqueness, rotated credentials, lock races and result privacy; governed-history filters/cursors/time boundaries; incident version/link races; telemetry-control normalization, replay, and settings races; sensitive-column omission; changed request digest; redaction sentinel leakage; audit/state atomicity; and database/telemetry failure behavior.

## Review triggers

Update this model when selecting human identity, public API/canonicalization, database schema, approval semantics, deployment topology, telemetry vendor, external exports/webhooks, tool execution/connectors, signed decisions, new policy operators, multi-region operation, or a pilot's compliance/data-residency requirements. Security testing and independent review are required before representing the system as suitable for production use.

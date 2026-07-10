# ADR 0007: Transactional Structured Audit Events

- **Status:** Accepted for planning
- **Date:** 2026-07-10

## Context

Every authentication-relevant outcome, authorization request/evaluation/decision, approval, and administrative change needs attributable investigation evidence. Logging alone is lossy, sensitive, operationally mutable, and not coupled to business transactions.

## Decision

Define schema-versioned structured audit contracts in `packages/audit`. Insert an allowlisted audit event in the same PostgreSQL transaction as each business state change. Events carry stable ID/type/time, trusted organization, actor and subject, correlation IDs, safe outcome/reason, relevant version/digest references, and minimal redacted metadata.

Application identities receive insert/read-as-authorized capability but no normal update/delete path for audit rows. Every authentication failure or rejected pre-transaction authorization attempt that cannot share a business transaction still emits a structured redacted security event using a bounded path with explicit delivery/failure monitoring to be designed before the gateway milestone. Such a pre-auth event may omit tenant identity and must never trust a caller's tenant claim. External export, when required, uses an outbox with at-least-once delivery and consumer deduplication.

Do not include raw keys, auth headers, sessions, secrets, or unreviewed action bodies. Do not describe the initial database audit table as immutable; it is append-only-oriented and vulnerable to privileged database/infrastructure compromise.

## Consequences

Transactional insertion prevents successful business changes without their required event and makes correlated timelines practical. It adds write/storage/query cost, schema governance, retention/privacy needs, and potential transaction failure if event construction fails. A privileged database operator can still tamper; failed attempts and external export need careful reliability semantics.

## Alternatives considered

- **Application logs only:** rejected; insufficient schema, access, transactional completeness, and lifecycle separation.
- **Synchronous external event bus:** couples authorization availability to more infrastructure and still needs transactional outbox semantics.
- **Kafka/event sourcing:** unnecessary for MVP and explicitly out of scope.
- **Cryptographic/WORM audit from day one:** valuable later but operationally premature without retention/export requirements.

## Follow-up

Create an event catalog, sensitivity rules, retention/access controls, reconciliation, DB privileges, failed-attempt path, backup/restore plan, and threat-model update before audit dashboard/pilot. Consider hash chaining/signing/external archive only through a later ADR.

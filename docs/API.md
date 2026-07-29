# Runtime API

The checked-in OpenAPI 3.1 representation of the agent-facing subset is
[`contracts/agent-api/openapi.json`](../contracts/agent-api/openapi.json). The contract covers only
the existing whoami, authorize, approval-status, execution-start, execution-result, and
execution-status routes; it does not introduce a second API.

This document describes the implemented pre-pilot runtime contracts. It is not a production
stability or availability commitment. Every endpoint is served by the gateway and returns
`Cache-Control: no-store`.

## Authentication

Runtime endpoints accept exactly one `Authorization: Bearer <agent-credential>` header. Duplicate,
comma-joined, oversized, malformed, non-Bearer, revoked, expired, or otherwise invalid credentials
receive the same generic `401`. Credentials are never accepted from query strings, cookies, paths,
or custom identity headers.

Mutation endpoints require exactly one `Idempotency-Key` header containing 16–128 allowed
characters. The raw value is neither stored nor logged.

## Authorization

`POST /v1/authorize` accepts request schema version 1 and returns response schema version 2. It
creates an immutable authorization request and decision and, for new approval-required decisions,
one approval request in the same transaction. See [Phase 5](PHASE_5_AUTHORIZATION_GATEWAY.md) and
[Phase 6](PHASE_6_HUMAN_APPROVALS.md).

`GET /v1/approval-requests/:approvalRequestId` returns the authenticated agent's bounded approval
lifecycle state. It returns no approval context, reviewer data, or execution authority.

## Start execution report

`POST /v1/executions` requires `application/json` and a body of at most 4 KiB:

```json
{
  "schemaVersion": 1,
  "authorizationDecisionId": "00000000-0000-4000-8000-000000000000",
  "externalReference": "customer-job-123"
}
```

`externalReference` is optional, normalized, and limited to 1–128 non-control characters. Success
returns schema version 1, execution/decision IDs, `status: "started"`, `startedAt`, and
`idempotentReplay`.

An allow decision is eligible only before the exact start deadline stored with that decision.
Configuration changes do not reinterpret committed deadlines, and legacy allow decisions without
a stored deadline fail closed. Approval-required decisions still require the exact currently valid
approved resolution.

## Report terminal result

`POST /v1/executions/:executionId/result` requires `application/json` and a body of at most 8 KiB:

```json
{
  "schemaVersion": 1,
  "outcome": "succeeded",
  "resultCode": "PAYMENT_SIMULATED",
  "resultMetadata": {
    "attempt": 1,
    "sandbox": true
  }
}
```

`outcome` is `succeeded` or `failed`. The optional result code is a 3–64 character uppercase
identifier. Optional `resultMetadata` is a flat object with at most 16 bounded scalar fields and a maximum
4 KiB canonical encoding. Empty metadata normalizes to absent. Success returns safe IDs, status,
result code, timestamps, and replay state; it does not echo metadata.

## Retrieve execution status

`GET /v1/executions/:executionId` returns schema version 1, safe execution/decision IDs,
`started`, `succeeded`, or `failed`, optional result code, and lifecycle timestamps. It intentionally
omits external references and result metadata.

## Environment telemetry controls

Phase 8 does not add a runtime endpoint, but it applies the active environment's prospective
capture rules to new optional `approvalContext`, `externalReference`, and `resultMetadata` values.
The service either accepts the complete optional object or returns a generic `400`; it never
silently removes fields. Built-in secret-related keys are rejected in every mode.

A committed same-key replay returns its original response after current authentication and rate
checks without reinterpreting the payload under newer settings. A new idempotency key must satisfy
the current committed settings. Settings never rewrite or delete older records.

## Errors

- `400`: malformed headers, encoding, content type, body, or payload
- `401`: generic credential failure
- `404`: nonexistent or inaccessible tenant/agent resource
- `409`: ineligible decision, duplicate lifecycle transition, or conflicting replay
- `429`: durable credential rate limit, with bounded `Retry-After`
- `503`: sanitized persistence or infrastructure failure

Unsupported methods return `405` and an accurate `Allow` header. Public errors contain no raw
credentials, keys, references, metadata, request bodies, hashes, SQL details, or stack traces.

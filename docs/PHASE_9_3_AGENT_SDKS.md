# Phase 9.3: Agent SDKs and developer tooling

**Status:** Implemented locally on `phase-9-3-agent-sdks-developer-tooling`; not committed or published

Phase 9.3 adds private pre-release server SDKs for TypeScript/Node.js and Python, a minimal agent CLI, a checked-in OpenAPI 3.1 contract, shared compatibility fixtures, and an authenticated private developer page. It does not change gateway or database behavior.

## Compatibility

| Surface                          | Supported runtime                  | Request contract                        | Response contract                       |
| -------------------------------- | ---------------------------------- | --------------------------------------- | --------------------------------------- |
| TypeScript `@bastion/sdk` 0.1.0  | Node.js 24.17+ on the Node 24 line | authorization v1; approval/execution v1 | authorization v2; approval/execution v1 |
| Python `bastion-agent-sdk` 0.1.0 | CPython 3.11–3.14                  | authorization v1; approval/execution v1 | authorization v2; approval/execution v1 |

Whoami retains its existing strict unversioned response. Unsupported versioned responses fail closed.

## Safety contract

- Credentials are constructor/environment/stdin configuration only. They are never accepted as CLI arguments.
- Mutation retries reuse the exact request bytes and idempotency key.
- Generated idempotency keys are returned only after a successful response. Durable callers must save a key before their first call.
- Retries cover idempotent transport/timeouts, `429`, and `502`/`503`/`504`; validation, authentication, not-found, conflict, and schema errors are not retried.
- Redirects are rejected. Responses have bounded post-decompression size, fatal UTF-8 decoding, duplicate-key rejection, and strict schemas.
- SDKs never execute customer tools and never automatically retry customer-owned callbacks. Bastion cannot guarantee exactly-once external execution.

## Distribution boundary

Both packages are versioned but private and unlicensed for external publication. CI builds, packs, inspects, and installs disposable artifacts. Publication to npm or PyPI requires an explicit later legal, security, provenance, signing, support, and release decision.

No migration, native integration, proxy, webhook, sidecar, browser SDK, deployment, or Phase 9.4 behavior is part of this checkpoint.

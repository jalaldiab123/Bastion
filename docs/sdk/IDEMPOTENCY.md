# SDK idempotency

Valid keys contain 16–128 ASCII letters, digits, `.`, `_`, `:`, or `-`.

An SDK retry of a Bastion mutation always reuses the exact serialized bytes and key. A conflicting payload under the same key fails with `ConflictError`. Authenticated replays remain subject to current identity and rate-limit state.

If a workflow must recover after process loss, generate and durably store the key before calling Bastion. A key generated internally by an SDK is returned only after success and therefore is not a substitute for caller-owned durable workflow state.

Customer-owned tool calls are outside this mechanism and are never automatically retried by either SDK.

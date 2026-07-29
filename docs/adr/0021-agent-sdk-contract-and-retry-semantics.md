# ADR 0021: Agent SDK contract and retry semantics

**Status:** Accepted

## Context

Agent developers need safe wrappers around Bastion's existing HTTP API. A wrapper can create serious external duplication risk if it silently retries tool execution or mutates request bytes between Bastion retries.

## Decision

Maintain one checked-in OpenAPI 3.1 agent contract plus shared language-neutral fixtures. Ship private pre-release TypeScript and Python server SDKs with the same operations and error taxonomy.

For every Bastion mutation retry, an SDK reuses the exact serialized bytes and idempotency key. SDKs do not execute customer tools, invoke callbacks, or retry customer-owned external effects. Redirects and unsupported response schema versions fail closed. Credentials are supplied only through server-side configuration or protected standard input.

Generated idempotency keys are returned with successful SDK results; workflows that must survive process failure generate and durably store their own key before the first call.

## Consequences

The SDKs improve consistency without expanding Bastion's authority. Callers still own external execution, their tool-level idempotency, durable workflow state, and interpretation of transport uncertainty. Exactly-once external execution is not promised. Package publication remains a separate approval and supply-chain decision.

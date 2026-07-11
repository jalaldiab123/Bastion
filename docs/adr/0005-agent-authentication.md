# ADR 0005: Split Agent API Keys with One-Time Secret Display

- **Status:** Accepted for planning; verifier detail superseded by ADR 0011
- **Date:** 2026-07-10

## Context

Non-human agents need a simple MVP credential that can be issued, rotated, scoped, audited, and revoked. Database compromise must not reveal directly usable plaintext keys, and authentication must resist enumeration and operational denial of service.

## Decision

Use versioned split credentials conceptually shaped as `bastion_<version>_<public-key-id>.<random-secret>`. Generate the secret with a cryptographically secure RNG at sufficient entropy (target at least 256 bits), return it only at issuance, and never recover it.

Store the non-secret identifier, organization/agent/environment binding, status/expiry/revocation metadata, verifier algorithm/pepper version, and an HMAC-SHA-256 (or equivalently reviewed keyed digest) of the complete secret using a secret-manager pepper. Compare verifier output with constant-time-compatible primitives. Because secrets are high entropy, a keyed fast digest avoids password-hasher CPU-amplification risk; API keys must never be human-selected. Pepper rotation is versioned and supports overlapping keys.

Authentication parses bounded input, finds by unguessable key identifier, verifies the secret, then checks active organization/environment/agent/key, expiry, and revocation on every request. Failures use one generic response and fail closed. Raw credentials and authorization headers are redacted before logs/traces/audit/errors.

## Consequences

This is easy for early SDKs and allows immediate database-driven revocation. The raw key can still be stolen from the agent runtime or one-time display, and a database plus pepper compromise enables credential derivation/checking. Lookup traffic and HMAC verification must be rate-limited, and revocation availability depends on the database path.

## Alternatives considered

- **Store plaintext/encrypted recoverable keys:** rejected; recovery is unnecessary and increases compromise value.
- **Password hashing (Argon2/bcrypt):** appropriate for low-entropy passwords, but costly verification can amplify DoS and is unnecessary for 256-bit generated secrets; revisit with security review if assumptions change.
- **JWT self-contained keys:** complicate immediate revocation and long-lived secret management.
- **mTLS/workload identity/OAuth client assertions:** stronger options for mature enterprise deployments, deferred due integration/PKI complexity.

## Follow-up

Before Milestone 4, specify exact format/entropy, pepper custody/rotation, rate limits, expiry defaults, key count, rotation overlap, revocation cache semantics (if any), and operational recovery. Never use real customer credentials in tests.

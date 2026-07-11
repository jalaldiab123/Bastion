# ADR 0009: Development human identity and server sessions

- **Status:** Accepted for Phase 2 Checkpoint 2A
- **Date:** 2026-07-10

## Context

Bastion needs a testable human identity and organization-bootstrap foundation before an enterprise
identity provider has been selected. A local adapter must not be mistaken for production
authentication. Browser state changes also need a server-verifiable session boundary that does not
store raw bearer tokens.

## Decision

Checkpoint 2A introduces a `HumanIdentityAdapter` boundary and one synthetic development adapter.
The adapter is enabled only by explicit configuration, reads seeded `@bastion.local` users, has no
password or remote provider, and is rejected when `NODE_ENV=production`. Production identity and
federation remain undecided.

Human sessions use an opaque versioned token containing a bounded UUID session ID and 256-bit random
secret. The raw token exists only in the HTTP-only, `SameSite=Lax` cookie returned to the browser; it
is never stored or used as a database lookup value. The database stores a versioned SHA-256 verifier.
Request verification parses the bounded ID, retrieves that exact row, hashes the supplied token,
uses `timingSafeEqual`, and only then checks expiry, revocation, user status, organization status,
and active membership. Production cookies are `Secure`; sessions expire after eight hours and
last-use writes are throttled.

Mutation requests require an exact configured `Origin`, bounded URL-encoded form bodies, and
server-side validation. Login failures and state changes use stable safe audit contracts. Disabling
a user transactionally marks the user disabled, revokes all active sessions, and writes the audit
event; request-time user status remains a defense-in-depth check.

Organization bootstrap is one transaction creating the organization, active owner membership,
default sandbox environment, active session scope, and four administrative audit rows. This narrow
bootstrap is not a substitute for centralized RBAC.

## Consequences

- Local development can exercise identity and domain persistence without external credentials.
- A leaked session database does not directly reveal usable raw cookies, though an online or host
  compromise remains serious.
- The development adapter must never be enabled in production or presented as enterprise login.
- Checkpoint 2B must add centralized permissions, active-organization switching, tenant
  administration, and owner-mutation serialization before general administration exists.
- The audit table is an append-only-oriented foundation, not immutable or a full activity product.

## Alternatives considered

- Integrating an enterprise IdP now was rejected because provider, federation, and deployment
  requirements remain unresolved.
- Stateless signed browser sessions were rejected because immediate server-side revocation and user
  disable semantics are required.
- Storing a raw random session token was rejected because database disclosure would expose directly
  usable bearer credentials.

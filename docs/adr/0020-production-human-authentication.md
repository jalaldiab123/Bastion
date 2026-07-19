# ADR 0020: Invitation-only production human authentication

**Status:** Accepted

## Context

The Phase 9.1 deployment foundation deliberately rejected development authentication in
production but did not provide a production human identity. Bastion needs a pre-pilot account
establishment and recovery path that preserves verifier-only tokens, tenant invariants, auditable
security mutations, and explicit future enterprise-identity boundaries.

## Decision

Use invitation-only local email/password authentication for Phase 9.2. Passwords use Argon2id;
tokens and sessions contain high-entropy opaque secrets while PostgreSQL stores only fixed-length
verifiers. Use PostgreSQL-backed HMAC-keyed rate limits and generic public authentication errors.

Bootstrap the first owner through a migration-credential command that creates a pending user,
pending organization, and emailed invitation. Invitation acceptance atomically establishes the
verified identity, owner membership, sandbox, active organization, password credential, and
session. Normal member invitations remain tenant-scoped and RBAC-controlled.

Support RFC 6238 TOTP, AES-256-GCM encrypted TOTP secrets, one-use digest-only recovery codes, and
verifier-only pre-authentication challenges. Rotate/revoke sessions on password and MFA security
changes. Keep production cookies host-only and fixed to the ADR 0009 contract.

Use URL fragments only for link delivery, immediately exchange them for scoped HttpOnly cookies,
and enforce `no-store` plus `no-referrer`. Send mail through the narrow `@bastion/mail` boundary
using authenticated TLS in production.

## Consequences

- Bastion has a production-compatible human authentication path without enabling public signup.
- Database compromise does not directly reveal passwords, tokens, sessions, TOTP secrets, or
  recovery codes, though online verification and key compromise remain relevant threats.
- SMTP, an MFA encryption keyring, a rate-limit HMAC secret, and owner bootstrap become operational
  prerequisites.
- Local-password authentication is not the final enterprise identity architecture.

## Rejected alternatives

- Public registration: conflicts with the controlled pre-pilot onboarding model.
- Reusing development identities: fails the production trust boundary.
- Storing raw tokens or recovery codes: turns database read access into account takeover.
- JWT browser sessions: complicate immediate revocation and do not improve the approved server-side
  session model.
- Building OIDC, SAML, SCIM, passkeys, or social login now: broadens Phase 9.2 and requires external
  provider decisions.

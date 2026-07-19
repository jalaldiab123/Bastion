# Phase 9.2: Production human authentication

**Status:** Implemented locally on `phase-9-2-production-human-auth`; not committed, deployed, or pilot-ready

Phase 9.2 adds invitation-only email/password authentication for the private Bastion control
plane. The development identity adapter remains available only when explicitly selected outside
production. Public registration, external identity providers, deployment, and Phase 9.3 SDK work
are not part of this checkpoint.

## Identity and account establishment

Production identities use the `local_password` provider. A migration-credential bootstrap command
creates a pending owner, pending organization, and verifier-only invitation. Accepting that exact
emailed invitation atomically verifies the address, installs an Argon2id password credential,
activates the organization, creates the owner membership and sandbox environment, consumes the
invitation, and creates the first session.

Member invitations are tenant-scoped. Owners and administrators may manage invitations; only an
owner may grant the owner role. Existing users must authenticate first and match the invitation's
normalized verified email. Bastion never permanently deletes a user or membership in this flow.

Run owner bootstrap with:

```bash
pnpm auth:bootstrap-owner --email owner@example.com --organization "Example Firm"
```

The command sends mail and prints no token or credential. See
[OWNER_BOOTSTRAP.md](operations/OWNER_BOOTSTRAP.md).

## Passwords and enumeration resistance

Passwords are 12–256 characters and are neither normalized nor truncated. Bastion hashes them
with Argon2id using a 16-byte random salt, 32-byte output, 64 MiB memory, three iterations, and four
lanes. Successful authentication upgrades an obsolete envelope. Unknown or ineligible accounts
perform a cached dummy Argon2 verification, and public failures remain generic.

Password reset uses a verifier-only, short-lived token exchanged from a URL fragment into a
scoped HttpOnly challenge cookie. Reset consumes the token and challenge and revokes every active
session in one transaction. Password changes rotate the current session and revoke the others.
When MFA is enabled, changing the password also requires a fresh TOTP or recovery code.

## MFA and recovery

TOTP follows RFC 6238 with SHA-1, six digits, 30-second steps, and a one-step tolerance on either
side. The last accepted step is stored transactionally to prevent replay. TOTP secrets are
encrypted with AES-256-GCM using a versioned key, random 12-byte nonce, 16-byte authentication tag,
and user-bound associated data.

Enrollment requires recent password authentication and is completed only after a valid TOTP.
Enabling, disabling, or regenerating MFA recovery material rotates the current session and revokes
all other sessions. Disabling MFA and regenerating recovery material require the current password
plus a fresh TOTP or recovery code. Recovery codes contain 128 random bits, are shown once, stored
only as digests, and consumed once. Regeneration revokes the prior generation.

## Tokens, sessions, and rate limits

Invitation, verification, reset, MFA challenge, and session tokens contain a bounded UUID lookup
identifier plus at least 256 random bits. PostgreSQL stores only fixed 32-byte verifiers. Missing
records use a dummy verifier comparison; accepted records are checked with equal-length
constant-time comparison after row locking and fresh PostgreSQL time.

Human sessions remain opaque and verifier-only. Production cookies are host-only, `Secure`,
`HttpOnly`, `SameSite=Lax`, and `Path=/`. The defaults are an eight-hour absolute lifetime and a
30-minute idle lifetime. `/account/sessions` exposes only bounded client labels and timestamps,
never raw network addresses, user agents, cookies, or digests.

Fixed-window authentication limits are stored in PostgreSQL under HMAC-SHA-256 digests. Request
and window limits are bounded production configuration. Raw email and client-network values are
not stored for limiting. Untrusted forwarded headers are ignored unless the Phase 9.1
trusted-proxy contract is configured.

## Link and mail privacy

Invitation, verification, and reset links place the token in the URL fragment. A same-origin,
third-party-free client clears the fragment before exchanging it for a path-scoped HttpOnly
challenge cookie. Token and account pages are `no-store` and use `Referrer-Policy: no-referrer`.

`@bastion/mail` owns typed templates and SMTP delivery. Production requires authenticated TLS and
bounded connection/send timeouts. Security mutations commit before notifications; notification
failure never rolls back a completed password, MFA, or session change. Logs contain neither mail
bodies nor token links.

## Trust boundary and deferrals

Bastion is still pre-pilot and is not publicly deployed. OIDC, SAML, SCIM, social login, passkeys,
SMS/push MFA, email changes, administrator impersonation, account merging, billing, Phase 9.3 SDKs,
Phase 9.4 operational controls, and Phase 9.5 pilot operations remain deferred.

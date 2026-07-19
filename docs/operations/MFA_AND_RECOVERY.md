# MFA and recovery operations

The active MFA encryption key ID and every key ID referenced by stored MFA rows must be configured
before web startup. Add a new key before making it active; retain old keys until all envelopes are
rotated. Removing a referenced key makes startup fail closed.

TOTP enrollment requires recent password authentication and confirmation of a valid code. The
setup URI and newly generated recovery codes are one-time browser-memory values. They must never be
copied into support systems, tickets, logs, URLs, storage, or audit metadata.

Recovery codes are one-use and regeneration revokes the previous generation. MFA removal and
recovery regeneration require the current password plus a fresh TOTP or recovery code, rotate the
current session, and revoke all others. Password changes also require a fresh second factor when
MFA is enabled. There is no administrator bypass. If a user loses both TOTP and recovery codes,
use the documented account-recovery and identity-verification process before any future
break-glass feature is considered.

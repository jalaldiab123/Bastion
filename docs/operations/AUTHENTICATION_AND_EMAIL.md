# Authentication and email operations

Production password mode requires authenticated TLS SMTP, a verified sender, bounded timeouts, an
MFA encryption keyring, and a dedicated authentication-rate HMAC key. These values must be supplied
by the approved secret manager and must not be shared across purposes.

Invitation, verification, and reset links carry secrets only in URL fragments. Customer-facing
proxies and analytics must not rewrite or capture fragments. Authentication pages must remain
third-party-free, `Cache-Control: no-store`, and `Referrer-Policy: no-referrer`.

If delivery fails before disclosure, revoke the stored verifier and resend to rotate the token. If
a notification fails after a committed password, MFA, or session change, keep the security change
and retry only the notification. Never log mail bodies, links, SMTP credentials, submitted email,
or rejection details.

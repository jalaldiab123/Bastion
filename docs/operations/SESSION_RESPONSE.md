# Human session response

For suspected session compromise:

1. Revoke the affected session from `/account/sessions`, or revoke all other sessions.
2. If account credentials may be exposed, reset the password; this revokes every active session.
3. If MFA material may be exposed, regenerate recovery codes or remove and reenroll MFA; these
   operations rotate the current session and revoke the others.
4. If account ownership is uncertain, disable the user transactionally so active sessions are
   revoked and request-time user checks fail closed.
5. Review bounded administrative activity without copying cookies, IP addresses, user agents,
   tokens, or mail content.

Session listings expose only safe derived client labels and timestamps. Revocation is server-side
and immediate after transaction commit.

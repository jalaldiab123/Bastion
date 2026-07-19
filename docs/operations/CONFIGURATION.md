# Production configuration runbook

Secrets belong in an approved secret manager, never Git, image layers, Compose files, command-line
arguments, or logs. Error messages identify variable names but not values.

## Shared private-service requirements

- `NODE_ENV=production`
- `BASTION_DEPLOYMENT_ENVIRONMENT`: bounded non-default deployment name
- `MARKETING_ORIGIN`, `WEB_ORIGIN`, `GATEWAY_ORIGIN`: distinct HTTPS DNS origins
- `DATABASE_URL`: authenticated runtime-role URL only
- `DATABASE_TLS_MODE=verify-full` and `DATABASE_TLS_CA_FILE`
- `DATABASE_POOL_MAX`, `DATABASE_CONNECTION_TIMEOUT_MS`, `DATABASE_IDLE_TIMEOUT_MS`
- `SHUTDOWN_GRACE_PERIOD_MS`; gateway also requires `REQUEST_TIMEOUT_MS`
- `LOG_LEVEL=info|warn|error|fatal|silent`

Gateway production configuration additionally requires explicit `TRUSTED_PROXY_CIDRS` (`none` is
valid when no application-layer proxy is trusted) and `GATEWAY_CORS_ORIGINS=none`.

The migration job receives `MIGRATION_DATABASE_URL` and verified database TLS configuration. It
must not receive or reuse the runtime URL. Runtime services must not receive migration credentials.

Marketing receives only `MARKETING_ORIGIN`, `NEXT_PUBLIC_BASTION_APP_URL`, `NODE_ENV`, and its port.
It may not import private configuration/services.

Production rejects local/IP/plain-HTTP origins, development authentication, demo mode, missing
database credentials, non-verifying database TLS, ambiguous proxy/CORS settings, and debug/trace
logging. Password mode additionally requires `HUMAN_AUTH_MODE=password`, a dedicated
`AUTH_RATE_LIMIT_SECRET`, bounded `AUTH_RATE_LIMIT_REQUESTS` and
`AUTH_RATE_LIMIT_WINDOW_SECONDS`, bounded session/token TTLs, `MFA_ENCRYPTION_ACTIVE_KEY_ID`, the complete
`MFA_ENCRYPTION_KEYS` keyring, and authenticated TLS SMTP configuration (`SMTP_HOST`, `SMTP_PORT`,
`SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_TLS_MODE`, `MAIL_FROM`, and the reviewed CA file where
needed). ADR 0009 sessions have no configurable signing secret; the opaque 256-bit token verifier
and fixed secure cookie attributes remain the security boundary.

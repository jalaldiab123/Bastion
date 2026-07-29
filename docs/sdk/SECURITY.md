# SDK security boundary

- Use server-side runtimes only.
- Store credentials in a secret manager and rotate/revoke them deliberately.
- Do not enable verbose HTTP body/header logging around an SDK.
- Treat IDs and status responses as scoped metadata, not authorization for another agent.
- Preserve idempotency keys and request bytes across recovery.
- Validate the authorization effect and, where applicable, final approval before customer execution.
- Never claim the SDK provides exactly-once external execution.

The packages import no database, human-authentication, Next.js, React, Fastify, or private tenant services.

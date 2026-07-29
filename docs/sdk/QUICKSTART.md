# SDK quickstart

The Phase 9.3 SDKs are private pre-release artifacts and are not published to npm or PyPI.

1. Create an agent in the correct organization and environment.
2. Issue a credential and move the one-time value directly into a server-side secret manager.
3. Install a reviewed local SDK archive.
4. Create a durable idempotency key before each mutation workflow.
5. Request authorization. Stop on deny, wait on approval-required, and run an allowed action only in customer-owned code.
6. Report execution start and one terminal result.

Never put credentials in browser code, source control, command arguments, URLs, logs, or exception messages.

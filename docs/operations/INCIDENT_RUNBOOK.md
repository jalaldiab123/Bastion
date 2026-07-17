# Operational incident runbook

Preserve evidence, restrict access, communicate through approved channels, and never paste secrets
or customer telemetry into tickets or public chat.

## Database outage

Confirm private-service readiness is 503 while liveness remains 200. Stop rollout, check managed
database/TLS/private-network health, and avoid bypassing TLS or switching to migration credentials.
Restore dependency service, verify readiness, then inspect bounded error rates. Phase 9.4 will define
formal alerts and recovery objectives.

## Demo or development authentication detected

Remove traffic and terminate the affected deployment. Production startup should reject both flags;
treat any running instance as a configuration/control failure. Preserve configuration provenance,
rotate potentially exposed sessions, and require reviewed redeployment.

## Suspected credential exposure

Do not log or reproduce the token. Revoke affected agent credentials or sessions, rotate database
or deployment credentials through their owner systems, inspect redacted operational evidence, and
assume copied bearer material is compromised.

## Suspected tenant-isolation issue

Stop affected routes or deployment, preserve database and application evidence with restricted
access, identify tenant/resource scope without exporting raw telemetry, and obtain independent
security review before restoration. Do not attempt broad data correction during triage.

## Logging/privacy issue

Restrict log access and retention immediately, stop the leaking code path, rotate any credentials,
and document affected fields/tenants. Never copy protected logs into the repository. Bastion's
manual product incidents are not a replacement for the operator's security-incident process.

# Database roles runbook

`infra/postgres/roles.sql` defines idempotent NOLOGIN privilege groups for migration, runtime DML,
and optional read-only diagnostics. It contains no passwords. A database administrator must review
it and create environment-specific LOGIN roles whose credentials are injected by a secret manager.

The runtime group receives schema usage, sequence usage, and DML privileges but not ownership or
schema creation. The migration group owns/applies reviewed schema changes. Default privileges cover
future objects created by the migrator. The diagnostics group is read-only and is not used by an
application service.

Local reviewed invocation:

```bash
DATABASE_ADMIN_URL='postgresql://...' pnpm db:roles:provision
```

The wrapper refuses non-loopback administration unless the operator also supplies the exact
documented remote-review acknowledgement. That acknowledgement is a guard, not an approval or a
substitute for change management. URLs are passed through process environment rather than printed
or placed in process arguments.

Apply roles before the migration job, test runtime access without DDL, rotate generated LOGIN-role
passwords through the secret manager, and revoke compromised credentials immediately.

The Phase 9.2 owner-bootstrap command intentionally requires `MIGRATION_DATABASE_URL` because it
creates the first pending organization before any tenant administrator exists. Run it as a reviewed
one-off task, never from a runtime service. Ordinary login, invitation acceptance, MFA, recovery,
and session operations use only the runtime role and cannot apply schema changes.

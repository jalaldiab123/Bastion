# Rollback runbook

Application rollback means redeploying the last reviewed compatible image set. Never edit or remove
an applied migration and never run destructive SQL as an automatic rollback step.

1. Stop traffic promotion and preserve incident evidence.
2. If migration failed before commit, keep old application images active and inspect the migration
   job's protected logs. Correct with a new reviewed change.
3. If the migration succeeded, confirm the earlier application version is forward-compatible with
   the additive schema before restoring it. Otherwise issue a new reviewed migration or keep the
   current version isolated while repairing.
4. Redeploy the previous immutable web/gateway/marketing image references.
5. Confirm readiness, protected/private boundaries, gateway authentication, and redacted logs.
6. Record the incident, affected commit/images, database state, and owner decision.

Database restore is not an application rollback mechanism. RPO/RTO and backup/restore procedures
must be defined and rehearsed in Phase 9.4 before a pilot.

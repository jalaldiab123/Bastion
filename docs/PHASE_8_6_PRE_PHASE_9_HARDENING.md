# Phase 8.6: Pre-Phase 9 hardening

**Status:** Committed and merged through PR #12; post-merge CI passing

This checkpoint corrects cross-phase security and historical-consistency findings without adding a
new product capability or beginning Phase 9.

## Runtime credential timing

Agent identity, authorization, and approval-status transactions locate the tenant from a candidate
credential, then lock and reload the organization, environment, agent, and exact credential. After
all later operation-specific locks, they read a final fresh PostgreSQL timestamp and revalidate
ownership, active state, revocation, and expiry. A credential that expires while blocked causes a
private rollback and the same generic authentication failure as any invalid credential. Provisional
usage, rate, idempotency, authorization, and decision state rolls back with the transaction.

Controlled PostgreSQL tests inspect `pg_stat_activity` to prove the requests wait at real database
locks before crossing credential expiry.

## Historical allow windows

Migration 0009 and ADR 0018 persist the exact start deadline on new allow decisions. History,
observability, and execution eligibility use the recorded value. Legacy null deadlines remain
explicitly unavailable and are never inferred from current configuration.

## Assurance and consistency

The checkpoint adds the missing incident aggregate and adversarial Phase 8 coverage for telemetry
settings races, idempotent replay, concurrent incident links, coherent history reads, exact time
boundaries, medians, filters, and stable pagination. It also corrects stale Phase 6.5–8.5 status,
roadmap, CI-label, SDK-scope, and public trust-boundary wording.

Production identity, SSO, SDKs, deployment, backups, exports, retention jobs, alerts, anomaly
detection, automatic incidents, integrations, and database-role separation remain explicit Phase 9
or pre-pilot work.

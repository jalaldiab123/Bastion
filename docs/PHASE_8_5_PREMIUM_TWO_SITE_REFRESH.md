# Phase 8.5: Premium two-site product refresh

**Status:** Committed and merged through PR #11; post-merge CI passing

Phase 8.5 refreshes the presentation of Bastion's two existing websites without changing database
schema, runtime contracts, authentication, tenant isolation, RBAC, policy semantics, approvals,
execution reporting, history derivation, incidents, or telemetry-control enforcement.

## Public site

`apps/marketing` retains the static public-content-only boundary and its six routes. The homepage
uses an original editorial product composition to explain machine identity, deterministic policy,
human approval, agent-reported execution outcomes, governed history, bounded observability, manual
incidents, and environment telemetry controls. It does not import private services or claim that
Bastion executes or independently verifies actions.

## Private application

`apps/web` retains server-side sessions, tenant-qualified reads, centralized RBAC, CSRF controls,
request bounds, and safe errors. The visual refresh reorganizes navigation and adds a tenant-scoped
overview using existing PostgreSQL services for seven-day outcomes, execution success, manual
incidents, and recent governed actions. No metric is hard-coded as customer data.

## Visual system

`packages/ui` remains visual-only. The refreshed system uses near-black and midnight surfaces,
restrained blue/cyan/violet light, editorial typography, accessible status colors, visible focus,
responsive navigation, bounded table overflow, and reduced-motion behavior. Product illustrations
are semantic HTML, CSS, and SVG compositions rather than copied screenshots or unrelated stock
imagery.

## Boundaries

- Exactly two websites remain: private `apps/web` and public `apps/marketing`.
- `apps/gateway` remains an API service.
- No migration or dependency is added.
- No Phase 9 product behavior is introduced.
- The development demo remains explicit, synthetic, disabled in production, and backed by the
  existing secure server-session flow.

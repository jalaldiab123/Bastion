# Phase 8: Governed history, observability, incidents, and data controls

**Status:** Committed and merged through PR #10; post-merge CI passing

Phase 8 adds tenant-scoped investigation and analysis surfaces derived from Bastion's existing
authorization, approval, execution, policy, and administrative records. It does not create a
second lifecycle projection, execute an action, verify an execution independently, or begin
production hardening.

## Governed history

`/app/history` and `/app/history/[authorizationRequestId]` join one immutable authorization request
to its decision, approval, execution, terminal result, matched policy evidence, linked incidents,
and directly related agent administrative events. `/app/agents/[agentId]/history` applies the same
query contract to one tenant-qualified agent.

Each response runs in a repeatable-read PostgreSQL transaction and reads one database timestamp.
Lifecycle state is derived as one of:

- `denied`
- `allowed_not_started`
- `allow_start_window_expired`
- `awaiting_approval`
- `approval_rejected`
- `approval_expired`
- `approved_not_started`
- `approval_start_window_expired`
- `started`
- `succeeded`
- `failed`
- `unavailable` for missing or invalid legacy relationships

List queries apply tenant, time, agent, environment, tool, action, decision, approval, execution,
policy, lifecycle, and incident filters in PostgreSQL before a 25-row limit. Pagination uses the
stable `(received_at, id)` cursor. The default range is seven days and the maximum is 90 days.

Migration `0009` adds an exact allow-start deadline for each new allow decision. History and
observability use that persisted deadline, so later configuration changes cannot reinterpret the
decision. Pre-migration allow decisions remain null and are reported as `unavailable`; Bastion does
not invent a historical deadline for them.

## Observability

`/app/observability` derives bounded SQL aggregates from authorization requests received in the
selected range. It includes effect counts/rates, approval states and median wait, execution counts
and median durations, daily volume, top agents/actions, repeated denials, and recent reported
failures. Zero-denominator rates return zero. The UI uses accessible tables and text rather than a
charting dependency.

These metrics cover only activity routed through Bastion and outcomes reported to Bastion. They are
not independent network, tool, or endpoint telemetry and are not live monitoring.

## Manual incidents

Manual incidents have bounded title/summary text, severity (`low`, `medium`, `high`, `critical`),
status (`open`, `investigating`, `resolved`), optional environment scope, and optimistic version.
State changes append typed incident events for creation, notes, status, severity, and action links.
There is no arbitrary event JSON.

Owner, admin, security-admin, and operator roles may manage incidents. Viewer may read them. Each
mutation reauthorizes the current session and membership, locks the organization and incident,
validates the expected version, updates state, appends the incident event, and writes a safe
Administrative Activity event in one transaction. Incident text is excluded from audit metadata.

An incident may link at most 100 governed actions. Environment-scoped incidents accept only actions
from the same tenant and environment; organization-wide incidents may link any action in that
organization. Incident lists paginate at 25 and event timelines at 50.

## Optional telemetry data controls

`/app/data-controls` configures new optional telemetry by environment:

- execution external references: `reject` or `allow_safe`;
- execution result metadata: `reject`, `allow_safe`, or `allowlist`;
- approval context: `reject`, `allow_safe`, or `allowlist`.

No settings row means the backward-compatible `allow_safe` mode. New object keys are NFKC
normalized, trimmed, lowercased, separator-folded, and required to be ASCII identifiers. Dangerous,
confusable, duplicate-canonical, explicitly blocked, and built-in secret-related keys are rejected.
Each object category supports at most 32 custom allow and 32 custom block keys. Disallowed optional
metadata rejects the request; it is never silently removed.

Settings affect new records only. Existing lifecycle rows are not rewritten, deleted, or
retroactively redacted. A same-key replay of an already committed authorization/execution response
returns the original response after current authentication and rate checks without applying newer
capture settings. A new idempotency key must satisfy current committed settings. Rejected new
metadata creates no lifecycle or idempotency row.

## Sensitive visibility

| Permission                 | Owner | Admin | Security admin | Operator | Viewer |
| -------------------------- | ----: | ----: | -------------: | -------: | -----: |
| `history:view`             |   Yes |   Yes |            Yes |      Yes |    Yes |
| `observability:view`       |   Yes |   Yes |            Yes |      Yes |    Yes |
| `incidents:view`           |   Yes |   Yes |            Yes |      Yes |    Yes |
| `incidents:manage`         |   Yes |   Yes |            Yes |      Yes |     No |
| `data_controls:view`       |   Yes |   Yes |            Yes |       No |     No |
| `data_controls:manage`     |   Yes |   Yes |            Yes |       No |     No |
| `sensitive_telemetry:view` |   Yes |   Yes |            Yes |       No |     No |

All active roles may view history, observability, and incidents. Owner, admin, and security admin
may view optional approval context, external references, and result metadata. Operator and viewer
queries do not select these values and return only an explicit redaction marker. The same rule is
applied to history, approval, execution, and agent history views. Server-side RBAC remains the
boundary; hidden navigation is usability only.

## Storage and migration

Migration `0008_lively_amazoness.sql` adds only:

- `incidents`;
- `incident_events`;
- `incident_action_links`;
- `telemetry_data_controls`;
- `telemetry_data_control_keys`;
- strict enums, checks, tenant-qualified indexes, and restrictive foreign keys;
- the tenant-qualified authorization-request uniqueness needed by incident links.

No cascade, lifecycle projection, alert, webhook, export/retention job, SDK, proxy, or Phase 9 table
is added. Incident event rows are append-only by service design; current database roles do not yet
constitute tamper-proof or immutable storage.

## Honest boundaries and deferred work

- Execution reports remain authenticated agent assertions, not independently verified proof.
- Optional telemetry is customer-controlled untrusted display data even when allowed.
- Manual incidents are not automatic detection, alerting, remediation, or case-management tooling.
- Observability is bounded historical analysis, not a production monitoring/SLO system.
- Retention, deletion, exports, alerts, anomaly detection, database-role separation, enterprise IdP,
  and production capacity remain pre-pilot decisions.

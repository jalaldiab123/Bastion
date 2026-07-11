# Phase 3: Agent identity and credential lifecycle

Phase 3 establishes organization/environment-bound machine identity. It does not implement
policies, authorization requests or decisions, approvals, tool execution, telemetry, SDK behavior,
or agent action history.

## Implemented boundary

- Tenant-scoped agent registration with immutable organization, environment, and stable key.
- Mutable bounded display name/description and active/disabled lifecycle.
- Versioned 256-bit bearer credentials with one-time plaintext reveal and stored SHA-256 verifier.
- Credential metadata listing, expiration, five-minute last-use throttling, and revocation.
- Runtime `GET /v1/agent/whoami` proof endpoint returning only trusted safe identity metadata.
- Centralized Phase 3 RBAC capabilities extending the Phase 2 matrix.
- Transactional administrative audit events for agent and credential management.
- Minimal `/app/agents` and `/app/agents/[agentId]` administration pages.

## Credential and authentication invariants

- Only `Authorization: Bearer bst_agent_v1.<uuid>.<secret>` is accepted.
- The token is ASCII-only, exactly bounded, canonical, and rejected before PostgreSQL when malformed.
- Only the credential UUID is used for lookup; organization and agent headers are never authority.
- Verification compares fixed 32-byte hashes with `timingSafeEqual`, including a dummy missing-row
  comparison.
- Organization, environment, agent, and credential state are checked on every authentication.
- Successful use updates `last_used_at` at most once per five minutes.
- Disabling an agent revokes all its non-revoked credentials in the same transaction.
- Reactivating an agent never reactivates a credential.
- The raw credential is absent from PostgreSQL, logs, audit metadata, URLs, cookies, and later pages.

## Permission matrix

| Capability               | Owner | Admin | Security admin | Operator | Viewer |
| ------------------------ | :---: | :---: | :------------: | :------: | :----: |
| View agents              |  yes  |  yes  |      yes       |   yes    |  yes   |
| Create agents            |  yes  |  yes  |       no       |    no    |   no   |
| Update agent metadata    |  yes  |  yes  |       no       |    no    |   no   |
| Disable agents           |  yes  |  yes  |      yes       |    no    |   no   |
| Reactivate agents        |  yes  |  yes  |       no       |    no    |   no   |
| View credential metadata |  yes  |  yes  |      yes       |    no    |   no   |
| Issue credentials        |  yes  |  yes  |       no       |    no    |   no   |
| Revoke credentials       |  yes  |  yes  |      yes       |    no    |   no   |

Security administrators have emergency disable/revoke authority but cannot create agents, edit
metadata, issue credentials, or reactivate agents.

## Transaction ordering

Human mutations use the common organization-row lock established in Phase 2, then current actor
membership, environment where relevant, agent, and credential. Runtime authentication holds a
shared organization lock and checks environment, agent, and credential in that order. This prevents
credential issuance from committing for an agent concurrently committed as disabled and ensures
agent disable revokes any credential whose issuance won the serialization race.

## Accepted limitations

- Bearer credentials can be stolen from the agent runtime or one-time display.
- No rate-limit product, anomaly detection, workload identity, mTLS, or credential quotas exist.
- PostgreSQL is required for authentication and revocation; dependency failure fails closed.
- The `whoami` endpoint proves identity only and grants no tool authorization.
- Administrative Activity remains configuration history, not agent request or execution history.

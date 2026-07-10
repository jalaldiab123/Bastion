# Bastion

Bastion is the internal codename for a planned B2B authorization, human-approval, monitoring, and
audit platform for enterprise AI agents. This repository currently contains the **Phase 1 development
foundation**, not a working authorization product.

The implemented scope is deliberately small: a pnpm/Turborepo workspace, strict TypeScript, minimal
Next.js and Fastify application shells, validated server configuration, redacted Pino logging,
PostgreSQL/Drizzle connectivity, a technical migration probe, Vitest, Docker Compose, and GitHub
Actions. Bastion does not yet authenticate users or agents, evaluate policies, make authorization
decisions, manage approvals, emit audit events, provide an SDK, or run the invoice demo.

Nothing in this repository should be represented as secure, compliant, certified, immutable, or
production-ready. Bastion does not execute customer tools or connect to banks/payment processors.

## Prerequisites

- Node.js `24.17.0` (see `.nvmrc`)
- Corepack with the pinned pnpm `11.11.0` release from `package.json`
- Docker Desktop or another Docker Engine with Compose v2

The supported development runtime is Node `>=24.17.0 <25`. Do not use npm or Yarn to install project
dependencies.

## Initial setup

```bash
corepack enable pnpm
pnpm install
cp .env.example .env
pnpm infra:up
pnpm db:migrate
pnpm db:check
```

`.env.example` contains synthetic local-only credentials. `.env` is ignored. Never reuse the example
password or commit a real credential.

## Development

```bash
pnpm dev
```

The root command builds shared packages, then starts their TypeScript watchers alongside:

- Web control-plane shell: <http://127.0.0.1:3000>
- Runtime gateway shell: <http://127.0.0.1:3001>

The web port uses Next.js's native `PORT` variable. The gateway uses `GATEWAY_HOST` and
`GATEWAY_PORT`. Both applications validate their required server environment at startup; missing or
invalid values stop startup without printing values.

## Health endpoints

| Service | Liveness               | Readiness               |
| ------- | ---------------------- | ----------------------- |
| Web     | `GET /api/health/live` | `GET /api/health/ready` |
| Gateway | `GET /health/live`     | `GET /health/ready`     |

Liveness confirms only that the process is running. Readiness runs a bounded PostgreSQL `SELECT 1`
check and returns HTTP `200` with `postgres: "up"` or HTTP `503` with `postgres: "down"`. Responses
contain only service name, status, UTC timestamp, and dependency status—never connection details or
database errors.

The gateway accepts or generates `x-request-id`, limits request bodies to 1 MiB and URLs to 2,048
characters, and uses 10-second request/connection timeouts. These are initial development limits, not
measured production settings.

## Commands

| Command                 | Purpose                                                            |
| ----------------------- | ------------------------------------------------------------------ |
| `pnpm dev`              | Start package watchers, web, and gateway                           |
| `pnpm build`            | Build every meaningful workspace for production                    |
| `pnpm lint`             | Run shared ESLint checks                                           |
| `pnpm format`           | Format repository files with Prettier                              |
| `pnpm format:check`     | Verify formatting without changes                                  |
| `pnpm typecheck`        | Run strict TypeScript in every meaningful workspace                |
| `pnpm test`             | Build shared packages and run database-free unit tests             |
| `pnpm test:integration` | Run explicitly local/CI PostgreSQL integration tests               |
| `pnpm run ci`           | Run formatting, linting, types, unit/integration tests, and builds |
| `pnpm infra:up`         | Start and wait for local PostgreSQL                                |
| `pnpm infra:down`       | Remove the local container/network but preserve its named volume   |
| `pnpm infra:logs`       | Follow PostgreSQL logs                                             |
| `pnpm db:generate`      | Generate reviewed Drizzle SQL from the technical schema            |
| `pnpm db:migrate`       | Apply committed Drizzle migrations                                 |
| `pnpm db:check`         | Run a sanitized database connectivity probe                        |

In pnpm 11, bare `pnpm ci` is a package-manager alias for frozen dependency installation. Use
`pnpm run ci` for Bastion's verification suite. GitHub Actions explicitly uses
`pnpm install --frozen-lockfile` before individual checks.

## Database and migration workflow

Local infrastructure runs PostgreSQL `18.4-alpine` only, bound to loopback with a named volume.
Ordinary `infra:down` does not delete data. Redis, BullMQ, Kafka, pgAdmin, and real payment services
are absent.

`packages/db` contains one generated `system_migration_probe` table solely to prove Drizzle migration
generation/application. It is not a Bastion domain entity. Inspect generated SQL before applying it;
never edit an applied migration. The initial migration is additive and requires no backfill. If it
must be removed, create a new reviewed migration rather than rewriting history.

PostgreSQL integration tests reject non-loopback URLs locally. CI must explicitly set `BASTION_CI=true`
and uses synthetic workflow credentials.

## Validation

For database-free checks:

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

For the complete local suite:

```bash
pnpm infra:up
pnpm db:migrate
pnpm db:check
pnpm test:integration
pnpm run ci
```

## Troubleshooting

- **Node/pnpm mismatch:** activate Node from `.nvmrc`, then run `corepack enable pnpm` and
  `pnpm --version`.
- **Missing `.env`:** copy `.env.example`; application startup fails closed without required values.
- **Port already used:** change `PORT`, `GATEWAY_PORT`, or `POSTGRES_PORT` in `.env`. Keep database
  URLs consistent with the PostgreSQL port.
- **PostgreSQL not ready:** run `pnpm infra:logs`, wait for a healthy container, then retry
  `pnpm db:check`.
- **Stale generated output:** generated `dist`, `.next`, `.turbo`, coverage, and TypeScript build-info
  files are ignored and may be regenerated. Do not delete or reset user-owned source changes.

## Documentation

- [Product specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Threat model](docs/THREAT_MODEL.md)
- [Policy language](docs/POLICY_LANGUAGE.md)
- [Milestones](docs/MILESTONES.md)
- [Architecture decisions](docs/adr/)
- [Instructions for coding agents](AGENTS.md)

Phase 2 requires a separate explicit task. Do not implement users, organizations, authentication,
RBAC, agents, keys, policies, authorization decisions, approvals, auditing, SDK behavior, or the demo
agent as incidental follow-up work.

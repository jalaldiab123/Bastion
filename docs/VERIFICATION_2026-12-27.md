# Bastion verification record (2026-12-27)

Source: clean unzip of Bastion-main.zip (commit 871e9b4e1f1864b6640cf36d188ef8ec2072e6a5 in zip listing), verified in dev mode. Full report retained by Jalal / Hikma session; this is the repo record summary. Proven and not proven are kept separate.

## Proven in dev

- Install: `pnpm install --frozen-lockfile` exit 0, 460 packages (Node v24.17.0, pnpm 11.11.0)
- Build packages: 10/10 turbo tasks
- Full build: 13/13 tasks (incl. web + marketing) + Python sdist/wheel built and smoke-installed
- Unit tests: 296 Vitest (39 files) + 17 Python SDK pytest passed (micromamba Python workaround for missing ensurepip/pip in sandbox; env only, no source change)
- Typecheck: TS 13/13 + mypy clean (10 source files)
- Lint/format: TS 13/13 + ruff clean; Prettier check passed
- DB on local Postgres 16.16: migrate passed (34 tables), seed passed, integration 140/140 (20 files)
- Health in dev: gateway `/health/live` + `/health/ready` 200; web and marketing `/api/health/live` + `/ready` 200

Generic flow proven by tests: POST /v1/authorize -> approval_required -> human approve/reject -> POST /v1/executions -> agent self-reports result.

## NOT proven / absent

- Docker compose (`infra/compose.yaml`, postgres:18.4-alpine): NOT run - no Docker in verification sandbox. Local PG16 does not prove the PG18.4 compose path.
- Production boot: NOT proven. `next build` passes in production mode, but production `next start` with `.env.example` dev values fails by design config validation (BASTION_DEPLOYMENT_ENVIRONMENT, https origins, DEMO off). Needs a real production env + standalone/Docker artifact.
- Refund flow: ABSENT in this zip. No refund tool, policy thresholds ($100/$500), payment provider, money movement, or executor. `grep refund` hits only marketing copy (apps/marketing/src/app/use-cases/page.tsx). Seed PAYMENT_POLICY (packages/db/src/seed-demo.ts) governs generic `invoice_payment` actions (deny-payment / review-payment / allow-payment) with `conditions: []`. apps/demo-agent is an empty `.gitkeep`. Executions are agent-self-reported; Bastion does not execute the payment.
- Live manual authorize call: NOT attempted (seed credentials are non-retrievable demo credentials). Flow evidence is integration tests against real gateway sockets + PG.

## Fixes needed (from verification)

None to source for dev/install/build/test/boot. User-side: Node 24.17.0 + pnpm 11.11.0; Python with venv/pip for the Python SDK step; run `pnpm infra:up` on a Docker machine to close the PG18.4 gap; production boot needs real prod env.

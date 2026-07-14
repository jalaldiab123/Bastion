# ADR 0015: Separate Public Marketing Application

**Status:** Accepted

## Context

Bastion needs a public product website while the existing Next.js application remains a private,
database-connected customer control plane. Combining public content and private server dependencies
in one deployable would widen the accidental import and configuration-exposure surface.

## Decision

Create `apps/marketing` as a separate Next.js application on local port 3002 and keep `apps/web` as
the private application on port 3000. Keep `apps/gateway` on port 3001 as an API service, not a
website. Share visual primitives only through `packages/ui`.

The marketing application is static/public-content-only and may not import database, authentication,
authorization, tenant, policy, approval, audit, observability, or private application modules. Enforce
this boundary in both ESLint and tests. The only configurable cross-site value is an allowlisted
public customer-login URL.

During local development only, marketing may also derive an **Open demo workspace** link from that
same allowlisted private-app origin. The link contains no tenant or identity selector. Demo entry is
implemented entirely by the private application behind explicit development-only configuration,
exact-origin form validation, fixed server-side seed identifiers, and the existing secure-session
boundary. Production configuration rejects demo mode.

## Consequences

- Public content cannot accidentally execute private data access through an imported service.
- Private and public sites can be deployed under `app.bastion.ai` and `bastion.ai` independently.
- The repository has a second Next.js build and generated-type directory to manage.
- The premium public and private compositions share tokens but deliberately use different visual
  density: dramatic product storytelling publicly and dense operational clarity privately.
- Shared visual components must remain domain-free; duplicated product-specific composition is
  preferable to moving private logic into the UI package.

No additional website, backend contract, migration, or Phase 7 functionality is introduced.

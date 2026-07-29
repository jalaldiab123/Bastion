# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:24.17.0-bookworm-slim@sha256:862263c612aa437e3037674b85419622a9d93bff80aa1eee5398dfe686375532

FROM ${NODE_IMAGE} AS workspace
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@11.11.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/gateway/package.json ./apps/gateway/package.json
COPY apps/marketing/package.json ./apps/marketing/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/audit/package.json ./packages/audit/package.json
COPY packages/auth/package.json ./packages/auth/package.json
COPY packages/config/package.json ./packages/config/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/mail/package.json ./packages/mail/package.json
COPY packages/observability/package.json ./packages/observability/package.json
COPY packages/policy-engine/package.json ./packages/policy-engine/package.json
COPY packages/sdk-typescript/package.json ./packages/sdk-typescript/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/ui/package.json ./packages/ui/package.json
RUN pnpm install --frozen-lockfile
COPY . .

FROM workspace AS packages
RUN pnpm build:packages

FROM packages AS web-build
ARG BASTION_BUILD_ID=bastion-local-build
ENV NODE_ENV=production
ENV BASTION_BUILD_ID=${BASTION_BUILD_ID}
ENV BASTION_DEPLOYMENT_ENVIRONMENT=container-build
ENV DEV_AUTH_ENABLED=false
ENV BASTION_DEMO_MODE=false
ENV HUMAN_AUTH_MODE=password
ENV AUTH_RATE_LIMIT_SECRET=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
ENV MFA_ENCRYPTION_ACTIVE_KEY_ID=build
ENV MFA_ENCRYPTION_KEYS=build:AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE
ENV MAIL_FROM=security@bastion.invalid
ENV SMTP_HOST=smtp.bastion.invalid
ENV SMTP_PORT=587
ENV SMTP_TLS_MODE=starttls
ENV SMTP_USERNAME=build
ENV SMTP_PASSWORD=synthetic-build-mail-password
ENV LOG_LEVEL=info
ENV PORT=3000
ENV WEB_ORIGIN=https://app.bastion.invalid
ENV MARKETING_ORIGIN=https://bastion.invalid
ENV DATABASE_URL=postgresql://build:synthetic-build-only@database.invalid/bastion
ENV DATABASE_TLS_MODE=verify-full
RUN pnpm --filter @bastion/web build

FROM packages AS marketing-build
ARG BASTION_BUILD_ID=bastion-local-build
ARG NEXT_PUBLIC_BASTION_APP_URL=https://app.bastion.invalid
ENV NODE_ENV=production
ENV BASTION_BUILD_ID=${BASTION_BUILD_ID}
ENV MARKETING_ORIGIN=https://bastion.invalid
ENV NEXT_PUBLIC_BASTION_APP_URL=${NEXT_PUBLIC_BASTION_APP_URL}
RUN pnpm --filter @bastion/marketing build

FROM packages AS gateway-build
RUN pnpm --filter @bastion/gateway build \
  && pnpm --filter @bastion/gateway deploy --prod --legacy /output/gateway \
  && find /output/gateway -type d \
    \( -name test -o -name tests -o -name __tests__ -o -name '@types' \) \
    -prune -exec rm -rf '{}' + \
  && find /output/gateway -type f \
    \( -name '*.map' -o -name '*.d.ts' -o -name '*.ts' -o -name '*.tsx' -o -name '*.cts' -o -name '*.mts' \) -delete \
  && find /output/gateway/node_modules/@bastion/db/dist -type f \
    \( -name '*-cli.js' -o -name 'production-smoke-cli.js' -o -name 'seed-*.js' -o -name 'development-seed.js' \) -delete

FROM packages AS migration-build
RUN pnpm --filter @bastion/db deploy --prod --legacy /output/migration \
  && find /output/migration -type d \
    \( -name test -o -name tests -o -name __tests__ -o -name '@types' \) \
    -prune -exec rm -rf '{}' + \
  && find /output/migration -type f \
    \( -name '*.map' -o -name '*.d.ts' -o -name '*.ts' -o -name '*.tsx' -o -name '*.cts' -o -name '*.mts' \) -delete

FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
WORKDIR /app
COPY --from=web-build --chown=1000:1000 /workspace/apps/web/.next/standalone/ ./
COPY --from=web-build --chown=1000:1000 /workspace/apps/web/.next/static ./apps/web/.next/static
RUN find /app -type d \
    \( -name test -o -name tests -o -name __tests__ -o -name '@types' \) \
    -prune -exec rm -rf '{}' + \
  && find /app -type f \
    \( -name '*.map' -o -name '*.d.ts' -o -name '*.ts' -o -name '*.tsx' -o -name '*.cts' -o -name '*.mts' \) -delete
USER 1000:1000
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "require('node:http').get({host:'127.0.0.1',port:3000,path:'/api/health/live',headers:{host:new URL(process.env.WEB_ORIGIN).host}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]

FROM ${NODE_IMAGE} AS marketing
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3002
WORKDIR /app
COPY --from=marketing-build --chown=1000:1000 /workspace/apps/marketing/.next/standalone/ ./
COPY --from=marketing-build --chown=1000:1000 /workspace/apps/marketing/.next/static ./apps/marketing/.next/static
RUN find /app -type d \
    \( -name test -o -name tests -o -name __tests__ -o -name '@types' \) \
    -prune -exec rm -rf '{}' + \
  && find /app -type f \
    \( -name '*.map' -o -name '*.d.ts' -o -name '*.ts' -o -name '*.tsx' -o -name '*.cts' -o -name '*.mts' \) -delete
USER 1000:1000
EXPOSE 3002
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "require('node:http').get({host:'127.0.0.1',port:3002,path:'/api/health/live',headers:{host:new URL(process.env.MARKETING_ORIGIN).host}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]
CMD ["node", "apps/marketing/server.js"]

FROM ${NODE_IMAGE} AS gateway
ENV NODE_ENV=production
WORKDIR /app
COPY --from=gateway-build --chown=1000:1000 /output/gateway/package.json ./package.json
COPY --from=gateway-build --chown=1000:1000 /output/gateway/node_modules ./node_modules
COPY --from=gateway-build --chown=1000:1000 /output/gateway/dist ./dist
USER 1000:1000
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "require('node:http').get({host:'127.0.0.1',port:3001,path:'/health/live',headers:{host:new URL(process.env.GATEWAY_ORIGIN).host}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]
CMD ["node", "dist/start.js"]

FROM ${NODE_IMAGE} AS migration
ENV NODE_ENV=production
WORKDIR /app
COPY --from=migration-build --chown=1000:1000 /output/migration/package.json ./package.json
COPY --from=migration-build --chown=1000:1000 /output/migration/node_modules ./node_modules
COPY --from=migration-build --chown=1000:1000 /output/migration/dist ./dist
COPY --from=migration-build --chown=1000:1000 /workspace/packages/db/drizzle ./drizzle
USER 1000:1000
CMD ["node", "dist/migrate-cli.js"]

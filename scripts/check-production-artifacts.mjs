import { readFileSync } from 'node:fs';
import process from 'node:process';

function requireText(path, fragments) {
  const value = readFileSync(path, 'utf8');
  for (const fragment of fragments) {
    if (!value.includes(fragment)) {
      process.stderr.write(`${path} is missing required production boundary: ${fragment}\n`);
      process.exit(1);
    }
  }
}

function forbidText(path, fragments) {
  const value = readFileSync(path, 'utf8');
  for (const fragment of fragments) {
    if (value.includes(fragment)) {
      process.stderr.write(`${path} contains forbidden production boundary: ${fragment}\n`);
      process.exit(1);
    }
  }
}

requireText('Dockerfile', [
  'AS web',
  'AS gateway',
  'AS marketing',
  'AS migration',
  'USER 1000:1000',
  'pnpm install --frozen-lockfile',
  "-name test -o -name tests -o -name __tests__ -o -name '@types'",
  "-name '*.map' -o -name '*.d.ts' -o -name '*.ts'",
]);
requireText('.dockerignore', ['.git', '.env', '**/node_modules', '*.key', '*.pem']);
requireText('apps/web/next.config.ts', ["output: 'standalone'", 'generateBuildId']);
requireText('apps/marketing/next.config.ts', ["output: 'standalone'", 'generateBuildId']);
requireText('infra/postgres/roles.sql', [
  'GRANT CREATE ON DATABASE :"database_name" TO bastion_migrator;',
  'GRANT USAGE ON SCHEMA public TO bastion_runtime, bastion_readonly;',
  'GRANT USAGE, CREATE ON SCHEMA public TO bastion_migrator;',
]);
forbidText('packages/db/src/index.ts', ['./seed-development.js', './seed-demo.js']);

for (const application of ['web', 'gateway', 'marketing']) {
  const marker = `FROM \${NODE_IMAGE} AS ${application}`;
  const start = readFileSync('Dockerfile', 'utf8').indexOf(marker);
  if (start < 0) process.exit(1);
  const remainder = readFileSync('Dockerfile', 'utf8').slice(start);
  const nextTarget = remainder.slice(marker.length).search(/\nFROM /u);
  const target = nextTarget === -1 ? remainder : remainder.slice(0, nextTarget + marker.length);
  if (/migrate-cli|drizzle-kit/u.test(target)) {
    process.stderr.write(`${application} runtime image contains migration startup behavior.\n`);
    process.exit(1);
  }
}

process.stdout.write('Production artifact static checks passed.\n');

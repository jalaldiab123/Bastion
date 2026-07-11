import { spawnSync } from 'node:child_process';
import process, { loadEnvFile } from 'node:process';

const allowedScripts = new Set([
  'build:workspace',
  'db:check:workspace',
  'db:generate:workspace',
  'db:migrate:workspace',
  'db:seed:development:workspace',
  'dev:workspace',
  'test:integration:workspace',
]);

const script = process.argv[2];
if (script === undefined || !allowedScripts.has(script)) {
  process.stderr.write('Refusing to run an unknown workspace script.\n');
  process.exit(1);
}

try {
  loadEnvFile('.env');
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
    process.stderr.write('Unable to load the local environment file.\n');
    process.exit(1);
  }
}

if (script === 'build:workspace') {
  process.env.NODE_ENV = 'production';
} else if (script === 'test:integration:workspace') {
  process.env.NODE_ENV = 'test';
}

const packageManagerEntry = process.env.npm_execpath;
if (packageManagerEntry === undefined) {
  process.stderr.write('Unable to locate the pnpm entry point.\n');
  process.exit(1);
}

const result = spawnSync(process.execPath, [packageManagerEntry, 'run', script], {
  env: process.env,
  stdio: 'inherit',
});

if (result.error !== undefined) {
  process.stderr.write('Unable to start the workspace script.\n');
  process.exit(1);
}

process.exit(result.status ?? 1);

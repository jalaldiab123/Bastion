import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { URL } from 'node:url';
import { fileURLToPath } from 'node:url';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const REMOTE_ACKNOWLEDGEMENT = 'I_HAVE_REVIEWED_THE_REMOTE_DATABASE_ROLE_CHANGES';

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

let url;
try {
  url = new URL(process.env.DATABASE_ADMIN_URL ?? '');
} catch {
  fail('DATABASE_ADMIN_URL is required and must be a valid PostgreSQL URL.');
}
if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
  fail('DATABASE_ADMIN_URL must use PostgreSQL.');
}
if (
  !LOOPBACK_HOSTS.has(url.hostname) &&
  process.env.BASTION_REMOTE_DATABASE_ADMIN_ACK !== REMOTE_ACKNOWLEDGEMENT
) {
  fail('Remote database role provisioning requires the documented explicit acknowledgement.');
}
if (!/^[A-Za-z0-9_-]{1,63}$/u.test(url.pathname.slice(1))) {
  fail('DATABASE_ADMIN_URL must contain a safe database name.');
}

const sqlFile = fileURLToPath(new URL('../infra/postgres/roles.sql', import.meta.url));
const result = spawnSync(
  'psql',
  [
    '--no-psqlrc',
    '--set',
    'ON_ERROR_STOP=1',
    '--set',
    `database_name=${url.pathname.slice(1)}`,
    '--file',
    sqlFile,
  ],
  {
    env: {
      ...process.env,
      PGDATABASE: url.pathname.slice(1),
      PGHOST: url.hostname,
      PGPASSWORD: decodeURIComponent(url.password),
      PGPORT: url.port || '5432',
      PGUSER: decodeURIComponent(url.username),
    },
    stdio: 'inherit',
  },
);
if (result.error !== undefined) fail('Unable to run the reviewed database role template.');
process.exit(result.status ?? 1);

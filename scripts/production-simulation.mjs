import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { setTimeout } from 'node:timers/promises';

const compose = ['compose', '--env-file'];
const composeFile = 'infra/production/compose.yaml';

function run(command, arguments_, options = {}) {
  const result = spawnSync(command, arguments_, {
    env: { ...process.env, ...options.env },
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
  });
  if (result.status !== 0) throw new Error(`${command} operation failed`);
  return result.stdout ?? '';
}

function dockerCompose(environmentFile, arguments_, options = {}) {
  return run(
    'docker',
    [...compose, environmentFile, '--file', composeFile, ...arguments_],
    options,
  );
}

async function httpStatus(url, host) {
  return new Promise((resolve, reject) => {
    const operation = request(url, { headers: { host }, method: 'GET' }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
    operation.on('error', reject);
    operation.end();
  });
}

async function waitForStatus(url, host, expected, attempts = 30) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      if ((await httpStatus(url, host)) === expected) return;
    } catch {
      // A stopped dependency or restarting service is expected while polling.
    }
    await setTimeout(1_000);
  }
  throw new Error(`service did not reach expected HTTP status ${expected}`);
}

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'bastion-production-simulation-'));
const environmentFile = join(temporaryDirectory, 'simulation.env');
const certificates = join(temporaryDirectory, 'certificates');
let composeStarted = false;

try {
  await mkdir(certificates, { recursive: true });
  run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    join(certificates, 'ca.key'),
    '-out',
    join(certificates, 'ca.crt'),
    '-days',
    '2',
    '-subj',
    '/CN=Bastion Production Simulation CA',
  ]);
  run('openssl', [
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    join(certificates, 'server.key'),
    '-out',
    join(certificates, 'server.csr'),
    '-subj',
    '/CN=postgres',
  ]);
  const extensionFile = join(certificates, 'server.ext');
  await writeFile(extensionFile, 'subjectAltName=DNS:postgres\nextendedKeyUsage=serverAuth\n', {
    mode: 0o600,
  });
  run('openssl', [
    'x509',
    '-req',
    '-in',
    join(certificates, 'server.csr'),
    '-CA',
    join(certificates, 'ca.crt'),
    '-CAkey',
    join(certificates, 'ca.key'),
    '-CAcreateserial',
    '-out',
    join(certificates, 'server.crt'),
    '-days',
    '2',
    '-extfile',
    extensionFile,
  ]);

  const adminPassword = randomBytes(24).toString('base64url');
  const migrationPassword = randomBytes(24).toString('base64url');
  const runtimePassword = randomBytes(24).toString('base64url');
  await writeFile(
    environmentFile,
    [
      `BASTION_PRODUCTION_SIMULATION_CERT_DIR=${certificates}`,
      `DATABASE_ADMIN_PASSWORD=${adminPassword}`,
      `MIGRATION_DATABASE_PASSWORD=${migrationPassword}`,
      `RUNTIME_DATABASE_PASSWORD=${runtimePassword}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );

  if (dockerCompose(environmentFile, ['ps', '--all', '--quiet'], { capture: true }).trim() !== '') {
    throw new Error('production simulation project already exists; refusing destructive cleanup');
  }

  composeStarted = true;
  dockerCompose(environmentFile, ['up', '--build', '--detach', '--wait']);

  run('pnpm', ['build:packages']);
  const hostDatabaseUrl = `postgresql://bastion_admin:${adminPassword}@127.0.0.1:55432/bastion_production_simulation`;
  run('pnpm', ['--filter', '@bastion/db', 'db:seed:development'], {
    env: {
      BASTION_DEMO_MODE: 'true',
      DATABASE_TLS_MODE: 'disable',
      DATABASE_URL: hostDatabaseUrl,
      DEV_AUTH_ENABLED: 'true',
      LOG_LEVEL: 'info',
      NODE_ENV: 'development',
      PORT: '3000',
      WEB_ORIGIN: 'http://localhost:3000',
    },
  });

  await waitForStatus('http://127.0.0.1:3100/api/health/live', 'app.bastion.test', 200);
  await waitForStatus('http://127.0.0.1:3100/api/health/ready', 'app.bastion.test', 200);
  await waitForStatus('http://127.0.0.1:3101/health/ready', 'api.bastion.test', 200);
  await waitForStatus('http://127.0.0.1:3102/api/health/ready', 'bastion.test', 200);
  const privateStatus = await httpStatus('http://127.0.0.1:3100/app', 'app.bastion.test');
  if (![303, 307, 308].includes(privateStatus))
    throw new Error('private application was not protected');

  run('pnpm', ['--filter', '@bastion/db', 'production:smoke'], {
    env: {
      DATABASE_TLS_MODE: 'disable',
      DATABASE_URL: hostDatabaseUrl,
      NODE_ENV: 'development',
      PRODUCTION_SMOKE_GATEWAY_HOST: 'api.bastion.test',
      PRODUCTION_SMOKE_GATEWAY_URL: 'http://127.0.0.1:3101/v1/agent/whoami',
    },
  });

  dockerCompose(environmentFile, ['stop', 'postgres']);
  await waitForStatus('http://127.0.0.1:3100/api/health/ready', 'app.bastion.test', 503);
  await waitForStatus('http://127.0.0.1:3101/health/ready', 'api.bastion.test', 503);
  await waitForStatus('http://127.0.0.1:3100/api/health/live', 'app.bastion.test', 200);
  await waitForStatus('http://127.0.0.1:3101/health/live', 'api.bastion.test', 200);
  dockerCompose(environmentFile, ['start', 'postgres']);
  await waitForStatus('http://127.0.0.1:3100/api/health/ready', 'app.bastion.test', 200);
  await waitForStatus('http://127.0.0.1:3101/health/ready', 'api.bastion.test', 200);

  dockerCompose(environmentFile, ['restart', 'gateway']);
  await waitForStatus('http://127.0.0.1:3101/health/ready', 'api.bastion.test', 200);
  process.stdout.write('Isolated production simulation passed.\n');
} catch {
  process.stderr.write('Production simulation failed safely.\n');
  if (composeStarted) {
    try {
      dockerCompose(environmentFile, [
        'logs',
        '--no-color',
        'postgres',
        'migration',
        'web',
        'gateway',
        'marketing',
      ]);
    } catch {
      process.stderr.write('Production simulation logs were unavailable.\n');
    }
  }
  process.exitCode = 1;
} finally {
  if (composeStarted) {
    try {
      dockerCompose(environmentFile, ['down', '--volumes', '--remove-orphans']);
    } catch {
      process.stderr.write('Production simulation cleanup requires manual inspection.\n');
      process.exitCode = 1;
    }
  }
  await rm(temporaryDirectory, { force: true, recursive: true });
}

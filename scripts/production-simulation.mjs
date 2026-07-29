import { createHmac, randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { setTimeout } from 'node:timers/promises';
import { URL, URLSearchParams } from 'node:url';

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

async function httpRequest(url, host, options = {}) {
  return new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : Buffer.from(options.body);
    const operation = request(
      url,
      {
        headers: {
          host,
          ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
          ...(options.contentType === undefined ? {} : { 'content-type': options.contentType }),
          ...(options.origin === undefined ? {} : { origin: options.origin }),
          ...(body === undefined ? {} : { 'content-length': String(body.length) }),
        },
        method: options.method ?? 'GET',
      },
      (response) => {
        const chunks = [];
        let bytes = 0;
        response.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > 64 * 1_024) {
            response.destroy(new Error('simulation response exceeded its safe bound'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () =>
          resolve({
            body: Buffer.concat(chunks).toString('utf8'),
            headers: response.headers,
            status: response.statusCode ?? 0,
          }),
        );
      },
    );
    operation.on('error', reject);
    if (body !== undefined) operation.write(body);
    operation.end();
  });
}

function requireStatus(response, expected, label) {
  if (response.status !== expected) throw new Error(`${label} returned an unexpected status`);
  if (response.headers['cache-control'] !== 'no-store') {
    throw new Error(`${label} omitted Cache-Control: no-store`);
  }
}

function responseCookie(response, name) {
  const values = response.headers['set-cookie'];
  const cookies = Array.isArray(values) ? values : values === undefined ? [] : [values];
  const value = cookies.find((candidate) => candidate.startsWith(`${name}=`))?.split(';')[0];
  if (value === undefined) throw new Error(`simulation response omitted ${name}`);
  return value;
}

function messageIds(value, ids = new Set()) {
  if (Array.isArray(value)) {
    value.forEach((item) => messageIds(item, ids));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (/^id$/iu.test(key) && typeof child === 'string' && child.length <= 128) ids.add(child);
      else messageIds(child, ids);
    }
  }
  return ids;
}

async function waitForMailToken(prefix) {
  const pattern = new RegExp(`${prefix}\\.[0-9a-f-]{36}\\.[A-Za-z0-9_-]{43}`, 'u');
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const list = await httpRequest('http://127.0.0.1:38025/api/v1/messages', '127.0.0.1');
    if (list.status === 200) {
      const parsed = JSON.parse(list.body);
      for (const id of [...messageIds(parsed)].reverse()) {
        const detail = await httpRequest(
          `http://127.0.0.1:38025/api/v1/message/${encodeURIComponent(id)}`,
          '127.0.0.1',
        );
        if (detail.status !== 200) continue;
        const token = pattern.exec(detail.body)?.[0];
        if (token !== undefined) return token;
      }
    }
    await setTimeout(250);
  }
  throw new Error('simulation mail did not arrive');
}

function decodeBase32(value) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let accumulator = 0;
  let bits = 0;
  const bytes = [];
  for (const character of value.toUpperCase()) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error('invalid simulation TOTP secret');
    accumulator = (accumulator << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function currentTotpCode(encodedSecret) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac('sha1', decodeBase32(encodedSecret)).update(counter).digest();
  const offset = (digest[19] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    ((digest[offset + 1] ?? 0) << 16) |
    ((digest[offset + 2] ?? 0) << 8) |
    (digest[offset + 3] ?? 0);
  return String(binary % 1_000_000).padStart(6, '0');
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
    join(certificates, 'mailpit.key'),
    '-out',
    join(certificates, 'mailpit.csr'),
    '-subj',
    '/CN=mailpit',
  ]);
  const mailpitExtensionFile = join(certificates, 'mailpit.ext');
  await writeFile(
    mailpitExtensionFile,
    'subjectAltName=DNS:mailpit,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n',
    { mode: 0o600 },
  );
  run('openssl', [
    'x509',
    '-req',
    '-in',
    join(certificates, 'mailpit.csr'),
    '-CA',
    join(certificates, 'ca.crt'),
    '-CAkey',
    join(certificates, 'ca.key'),
    '-CAcreateserial',
    '-out',
    join(certificates, 'mailpit.crt'),
    '-days',
    '2',
    '-extfile',
    mailpitExtensionFile,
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
  const mailPassword = randomBytes(24).toString('base64url');
  const authenticationRateSecret = randomBytes(32).toString('base64url');
  const mfaEncryptionKey = randomBytes(32).toString('base64url');
  await writeFile(
    environmentFile,
    [
      `BASTION_PRODUCTION_SIMULATION_CERT_DIR=${certificates}`,
      `DATABASE_ADMIN_PASSWORD=${adminPassword}`,
      `MIGRATION_DATABASE_PASSWORD=${migrationPassword}`,
      `RUNTIME_DATABASE_PASSWORD=${runtimePassword}`,
      `MAIL_PASSWORD=${mailPassword}`,
      `AUTH_RATE_LIMIT_SECRET=${authenticationRateSecret}`,
      `MFA_ENCRYPTION_KEY=${mfaEncryptionKey}`,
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
  run('node', ['scripts/python-sdk.mjs', 'test']);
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

  const ownerEmail = 'production-simulation-owner@example.test';
  const ownerPassword = 'simulation owner password 1';
  const replacementPassword = 'simulation owner password 2';
  const hostAuthenticationEnvironment = {
    AUTH_RATE_LIMIT_SECRET: authenticationRateSecret,
    DATABASE_TLS_MODE: 'disable',
    HUMAN_AUTH_MODE: 'password',
    MAIL_FROM: 'security@bastion.test',
    MFA_ENCRYPTION_ACTIVE_KEY_ID: 'simulation',
    MFA_ENCRYPTION_KEYS: `simulation:${mfaEncryptionKey}`,
    MIGRATION_DATABASE_URL: hostDatabaseUrl,
    NODE_ENV: 'development',
    SMTP_HOST: '127.0.0.1',
    SMTP_PASSWORD: mailPassword,
    SMTP_PORT: '31025',
    SMTP_TLS_CA_FILE: join(certificates, 'ca.crt'),
    SMTP_TLS_MODE: 'starttls',
    SMTP_USERNAME: 'bastion',
    WEB_ORIGIN: 'https://app.bastion.test',
  };
  run(
    'pnpm',
    ['auth:bootstrap-owner', '--email', ownerEmail, '--organization', 'Production Simulation Firm'],
    { env: hostAuthenticationEnvironment },
  );
  const invitationToken = await waitForMailToken('bst_i1');
  const invitationExchange = await httpRequest(
    'http://127.0.0.1:3100/api/auth/token-exchange',
    'app.bastion.test',
    {
      body: JSON.stringify({ kind: 'invitation', token: invitationToken }),
      contentType: 'application/json',
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(invitationExchange, 200, 'invitation exchange');
  const invitationCookie = responseCookie(invitationExchange, 'bastion_invitation_challenge');
  const invitationAcceptance = await httpRequest(
    'http://127.0.0.1:3100/api/auth/invitations/accept',
    'app.bastion.test',
    {
      body: new URLSearchParams({
        displayName: 'Production Simulation Owner',
        password: ownerPassword,
      }).toString(),
      contentType: 'application/x-www-form-urlencoded',
      cookie: invitationCookie,
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(invitationAcceptance, 303, 'invitation acceptance');
  let sessionCookie = responseCookie(invitationAcceptance, 'bastion_session');
  const protectedApplication = await httpRequest('http://127.0.0.1:3100/app', 'app.bastion.test', {
    cookie: sessionCookie,
  });
  if (protectedApplication.status !== 200) throw new Error('owner session was not established');

  const mfaEnrollment = await httpRequest(
    'http://127.0.0.1:3100/api/account/mfa/enroll',
    'app.bastion.test',
    {
      body: '',
      contentType: 'application/x-www-form-urlencoded',
      cookie: sessionCookie,
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(mfaEnrollment, 200, 'MFA enrollment');
  const setupUri = JSON.parse(mfaEnrollment.body).setupUri;
  if (typeof setupUri !== 'string') throw new Error('MFA setup value was unavailable');
  const encodedSecret = new URL(setupUri).searchParams.get('secret');
  if (encodedSecret === null) throw new Error('MFA setup value was malformed');
  const mfaConfirmation = await httpRequest(
    'http://127.0.0.1:3100/api/account/mfa/confirm',
    'app.bastion.test',
    {
      body: new URLSearchParams({ code: currentTotpCode(encodedSecret) }).toString(),
      contentType: 'application/x-www-form-urlencoded',
      cookie: sessionCookie,
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(mfaConfirmation, 200, 'MFA confirmation');
  const recoveryCodes = JSON.parse(mfaConfirmation.body).recoveryCodes;
  if (!Array.isArray(recoveryCodes) || typeof recoveryCodes[0] !== 'string') {
    throw new Error('one-time recovery codes were unavailable');
  }
  sessionCookie = responseCookie(mfaConfirmation, 'bastion_session');

  const forgotPassword = await httpRequest(
    'http://127.0.0.1:3100/api/auth/password/forgot',
    'app.bastion.test',
    {
      body: new URLSearchParams({ email: ownerEmail }).toString(),
      contentType: 'application/x-www-form-urlencoded',
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(forgotPassword, 303, 'password reset request');
  const resetToken = await waitForMailToken('bst_r1');
  const resetExchange = await httpRequest(
    'http://127.0.0.1:3100/api/auth/token-exchange',
    'app.bastion.test',
    {
      body: JSON.stringify({ kind: 'password_reset', token: resetToken }),
      contentType: 'application/json',
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(resetExchange, 200, 'password reset exchange');
  const resetCookie = responseCookie(resetExchange, 'bastion_reset_challenge');
  const resetCompletion = await httpRequest(
    'http://127.0.0.1:3100/api/auth/password/reset',
    'app.bastion.test',
    {
      body: new URLSearchParams({ password: replacementPassword }).toString(),
      contentType: 'application/x-www-form-urlencoded',
      cookie: resetCookie,
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(resetCompletion, 303, 'password reset completion');
  const revokedSession = await httpRequest('http://127.0.0.1:3100/app', 'app.bastion.test', {
    cookie: sessionCookie,
  });
  if (![303, 307, 308].includes(revokedSession.status)) {
    throw new Error('password reset did not revoke the previous session');
  }
  const passwordLogin = await httpRequest(
    'http://127.0.0.1:3100/api/auth/password/login',
    'app.bastion.test',
    {
      body: new URLSearchParams({ email: ownerEmail, password: replacementPassword }).toString(),
      contentType: 'application/x-www-form-urlencoded',
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(passwordLogin, 303, 'MFA-gated password login');
  const mfaCookie = responseCookie(passwordLogin, 'bastion_mfa_challenge');
  const recoveryLogin = await httpRequest(
    'http://127.0.0.1:3100/api/auth/mfa/complete',
    'app.bastion.test',
    {
      body: new URLSearchParams({ code: recoveryCodes[0] }).toString(),
      contentType: 'application/x-www-form-urlencoded',
      cookie: mfaCookie,
      method: 'POST',
      origin: 'https://app.bastion.test',
    },
  );
  requireStatus(recoveryLogin, 303, 'recovery-code login');
  sessionCookie = responseCookie(recoveryLogin, 'bastion_session');
  const sessionsPage = await httpRequest(
    'http://127.0.0.1:3100/account/sessions',
    'app.bastion.test',
    { cookie: sessionCookie },
  );
  if (sessionsPage.status !== 200) throw new Error('session management was unavailable');

  run('pnpm', ['--filter', '@bastion/db', 'production:smoke'], {
    env: {
      DATABASE_TLS_MODE: 'disable',
      DATABASE_URL: hostDatabaseUrl,
      NODE_ENV: 'development',
      PRODUCTION_SMOKE_GATEWAY_HOST: 'api.bastion.test',
      PRODUCTION_SMOKE_GATEWAY_URL: 'http://127.0.0.1:3101/v1/agent/whoami',
      PRODUCTION_SMOKE_PYTHON: join(process.cwd(), '.python-sdk-venv/bin/python'),
      PRODUCTION_SMOKE_TYPESCRIPT_CLI: join(process.cwd(), 'packages/sdk-typescript/dist/cli.js'),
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
        'mailpit',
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

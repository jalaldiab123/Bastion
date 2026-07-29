import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { URL } from 'node:url';

const root = new URL('..', import.meta.url).pathname;
const sdk = join(root, 'packages/sdk-typescript');
const output = await mkdtemp(join(tmpdir(), 'bastion-typescript-sdk-'));
const install = await mkdtemp(join(tmpdir(), 'bastion-typescript-install-'));

function run(command, arguments_, options = {}) {
  const result = spawnSync(command, arguments_, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
  });
  if (result.status !== 0) throw new Error(`TypeScript SDK ${options.label ?? 'operation'} failed`);
  return result.stdout ?? '';
}

try {
  run('pnpm', ['pack', '--pack-destination', output], { cwd: sdk, label: 'packing' });
  const archives = (await readdir(output)).filter((item) => item.endsWith('.tgz'));
  if (archives.length !== 1) {
    throw new Error('TypeScript SDK archive was not produced deterministically');
  }
  const archiveName = archives[0];
  if (archiveName === undefined) throw new Error('TypeScript SDK archive was not produced');
  const archive = join(output, archiveName);
  const listing = run('tar', ['-tzf', archive], { capture: true, label: 'archive inspection' });
  if (/(?:^|\/)(?:src|test|node_modules|\.env|\.git)(?:\/|$)|\.map$/u.test(listing)) {
    throw new Error('TypeScript SDK archive contains forbidden content');
  }
  await writeFile(join(install, 'package.json'), '{"type":"module","private":true}\n');
  run('pnpm', ['add', '--ignore-workspace', archive], {
    cwd: install,
    label: 'disposable installation',
  });
  run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { BastionClient } from '@bastion/sdk';
const response = {
  identity: {
    agentDisplayName: 'Package smoke agent',
    agentId: '33333333-3333-4333-8333-333333333333',
    agentStatus: 'active',
    credentialPublicPrefix: 'bst_agent_v1.safe',
    environmentId: '22222222-2222-4222-8222-222222222222',
    organizationId: '11111111-1111-4111-8111-111111111111'
  },
  requestId: '44444444-4444-4444-8444-444444444444',
  service: 'bastion-gateway',
  status: 'authenticated',
  timestamp: '2026-07-20T12:00:00.000Z'
};
const client = new BastionClient({
  baseUrl: 'http://localhost:3001',
  credential: 'synthetic-package-credential',
  fetch: async () => new Response(JSON.stringify(response), { status: 200 })
});
if ((await client.whoami()).identity.agentDisplayName !== 'Package smoke agent') process.exit(1);`,
    ],
    { cwd: install, capture: true, label: 'installed package smoke test' },
  );
} finally {
  await rm(output, { force: true, recursive: true });
  await rm(install, { force: true, recursive: true });
}

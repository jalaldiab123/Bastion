import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { URL } from 'node:url';

const root = resolve(new URL('..', import.meta.url).pathname);
const sdk = join(root, 'sdks/python');
const environment = join(root, '.python-sdk-venv');
const python = join(environment, 'bin/python');
const mode = process.argv[2] ?? 'all';

function run(command, arguments_, options = {}) {
  const result = spawnSync(command, arguments_, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
  });
  if (result.status !== 0) throw new Error(`Python SDK ${options.label ?? 'validation'} failed`);
  return result.stdout ?? '';
}

if (!existsSync(python)) {
  run('python3', ['-m', 'venv', environment], { label: 'environment creation' });
}
if (!existsSync(join(environment, 'bin/ruff')) || !existsSync(join(environment, 'bin/hatchling'))) {
  run(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-e', `${sdk}[dev]`], {
    label: 'dependency installation',
  });
}

function lint() {
  run(python, ['-m', 'ruff', 'check', 'src', 'tests', '../../examples/sdk/python'], {
    cwd: sdk,
    label: 'lint',
  });
}

function typecheck() {
  run(python, ['-m', 'mypy', 'src', '../../examples/sdk/python'], {
    cwd: sdk,
    label: 'type check',
  });
}

function test() {
  run(python, ['-m', 'pytest'], { cwd: sdk, label: 'tests' });
}

async function pack() {
  const output = await mkdtemp(join(tmpdir(), 'bastion-python-sdk-'));
  const install = await mkdtemp(join(tmpdir(), 'bastion-python-install-'));
  try {
    run(python, ['-m', 'build', '--no-isolation', '--outdir', output], {
      cwd: sdk,
      label: 'build',
    });
    const archives = (await readdir(output)).sort();
    if (
      archives.length !== 2 ||
      !archives.some((item) => item.endsWith('.whl')) ||
      !archives.some((item) => item.endsWith('.tar.gz'))
    ) {
      throw new Error('Python SDK did not produce one wheel and one source distribution');
    }
    for (const archive of archives) {
      const listing = archive.endsWith('.whl')
        ? run(python, ['-m', 'zipfile', '-l', join(output, archive)], {
            capture: true,
            label: 'wheel inspection',
          })
        : run('tar', ['-tzf', join(output, archive)], {
            capture: true,
            label: 'source archive inspection',
          });
      if (
        /(?:^|\/)(?:\.env|\.git|__pycache__|\.pytest_cache)(?:\/|$)|credential|cookie/iu.test(
          listing,
        )
      ) {
        throw new Error('Python SDK archive contains forbidden content');
      }
      if (!listing.includes('py.typed')) {
        throw new Error('Python SDK archive is missing its typing marker');
      }
      if (archive.endsWith('.tar.gz') && /(?:^|\/)tests(?:\/|$)/u.test(listing)) {
        throw new Error('Python SDK source distribution contains tests');
      }
    }
    run('python3', ['-m', 'venv', install], { label: 'disposable installation environment' });
    const installPython = join(install, 'bin/python');
    const wheelName = archives.find((item) => item.endsWith('.whl'));
    if (wheelName === undefined) throw new Error('Python SDK wheel was not produced');
    run(
      installPython,
      ['-m', 'pip', 'install', '--disable-pip-version-check', join(output, wheelName)],
      {
        label: 'disposable wheel installation',
      },
    );
    run(
      installPython,
      [
        '-c',
        `import asyncio
import httpx
from bastion_agent import AsyncBastionClient, BastionClient
payload = {
    "identity": {
        "agentDisplayName": "Package smoke agent",
        "agentId": "33333333-3333-4333-8333-333333333333",
        "agentStatus": "active",
        "credentialPublicPrefix": "bst_agent_v1.safe",
        "environmentId": "22222222-2222-4222-8222-222222222222",
        "organizationId": "11111111-1111-4111-8111-111111111111",
    },
    "requestId": "44444444-4444-4444-8444-444444444444",
    "service": "bastion-gateway",
    "status": "authenticated",
    "timestamp": "2026-07-20T12:00:00.000Z",
}
def sync_handler(_request):
    return httpx.Response(200, json=payload)
with BastionClient(base_url="http://localhost:3001", credential="synthetic-package-credential", transport=httpx.MockTransport(sync_handler)) as client:
    assert client.whoami()["identity"]["agentDisplayName"] == "Package smoke agent"
async def smoke():
    async def async_handler(_request):
        return httpx.Response(200, json=payload)
    async with AsyncBastionClient(base_url="http://localhost:3001", credential="synthetic-package-credential", transport=httpx.MockTransport(async_handler)) as client:
        assert (await client.whoami())["identity"]["agentDisplayName"] == "Package smoke agent"
asyncio.run(smoke())`,
      ],
      {
        capture: true,
        label: 'installed wheel sync and async smoke test',
      },
    );
  } finally {
    await rm(output, { force: true, recursive: true });
    await rm(install, { force: true, recursive: true });
  }
}

if (mode === 'lint') lint();
else if (mode === 'typecheck') typecheck();
else if (mode === 'test') test();
else if (mode === 'build' || mode === 'pack') await pack();
else if (mode === 'all') {
  lint();
  typecheck();
  test();
  await pack();
} else throw new Error('Unknown Python SDK validation mode');

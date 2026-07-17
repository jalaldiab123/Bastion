import { readFile, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = fileURLToPath(new URL('../src', import.meta.url));
const PACKAGE_PATH = fileURLToPath(new URL('../package.json', import.meta.url));
const FORBIDDEN_IMPORTS = [
  '@bastion/audit',
  '@bastion/auth',
  '@bastion/config',
  '@bastion/db',
  '@bastion/observability',
  '@bastion/policy-engine',
  '@bastion/shared',
  'pg',
  'drizzle-orm',
] as const;

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return ['.ts', '.tsx'].includes(extname(path)) ? [path] : [];
    }),
  );
  return nested.flat();
}

describe('marketing application security boundary', () => {
  it('depends only on public rendering packages and the visual UI package', async () => {
    const manifest = JSON.parse(await readFile(PACKAGE_PATH, 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(manifest.dependencies).sort()).toEqual([
      '@bastion/ui',
      'next',
      'react',
      'react-dom',
    ]);
  });

  it('imports no private Bastion service, database, identity, or tenant package', async () => {
    for (const file of await sourceFiles(SOURCE_ROOT)) {
      const source = await readFile(file, 'utf8');
      for (const forbidden of FORBIDDEN_IMPORTS) expect(source).not.toContain(`'${forbidden}`);
      expect(source).not.toMatch(/apps\/web|apps\/gateway|\/server\//u);
    }
  });

  it('uses no non-public custom environment variable', async () => {
    for (const file of await sourceFiles(SOURCE_ROOT)) {
      const source = await readFile(file, 'utf8');
      const matches = source.matchAll(/process\.env\.([A-Z0-9_]+)/gu);
      for (const match of matches) {
        expect(['MARKETING_ORIGIN', 'NEXT_PUBLIC_BASTION_APP_URL', 'NODE_ENV']).toContain(match[1]);
      }
    }
  });
});

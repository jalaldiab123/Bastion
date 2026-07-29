import eslint from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypeScript from 'eslint-config-next/typescript';
import tseslint from 'typescript-eslint';

const webFiles = ['apps/{web,marketing}/**/*.{js,mjs,ts,tsx}'];

export default tseslint.config(
  {
    ignores: [
      '**/.next/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/dist/**',
      '**/node_modules/**',
      'packages/db/drizzle/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  ...nextVitals.map((configuration) => ({ ...configuration, files: webFiles })),
  ...nextTypeScript.map((configuration) => ({ ...configuration, files: webFiles })),
  eslintConfigPrettier,
  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['packages/policy-engine/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^node:(?!crypto$)',
              message: 'The policy engine may use node:crypto hashing but no Node I/O APIs.',
            },
            {
              group: [
                '@bastion/*',
                'child_process',
                'dns',
                'fs',
                'fs/*',
                'http',
                'https',
                'net',
                'os',
                'path',
                'pg',
                'pino',
                'process',
                'timers',
                'worker_threads',
                'node:child_process',
                'node:fs',
                'node:fs/*',
                'node:http',
                'node:https',
                'node:net',
                'node:os',
                'node:path',
                'node:process',
                'node:timers',
                'node:worker_threads',
                '@bastion/db',
                'drizzle-orm',
                'drizzle-orm/*',
                'fastify',
                'next',
              ],
              message: 'The policy engine must remain pure and free of I/O/framework dependencies.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/marketing/**/*.{js,mjs,ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@bastion/audit',
                '@bastion/auth',
                '@bastion/config',
                '@bastion/db',
                '@bastion/observability',
                '@bastion/policy-engine',
                '@bastion/shared',
                'drizzle-orm',
                'drizzle-orm/*',
                'pg',
              ],
              message:
                'The public marketing site may import visual UI only, never private services.',
            },
            {
              regex: '^(?:.*/)?apps/(?:web|gateway)(?:/|$)',
              message: 'The public marketing site must not reach into private application code.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/sdk-typescript/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@bastion/*',
                'drizzle-orm',
                'drizzle-orm/*',
                'fastify',
                'next',
                'pg',
                'react',
              ],
              message:
                'The agent SDK must remain independent from private workspace and framework code.',
            },
          ],
        },
      ],
    },
  },
);

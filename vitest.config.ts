import { defineConfig } from 'vitest/config';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    coverage: { reporter: ['text', 'json', 'html'] },
    exclude: ['**/*.integration.test.ts', '**/dist/**', '**/.next/**', '**/node_modules/**'],
    include: ['apps/**/*.{test,spec}.{ts,tsx}', 'packages/**/*.{test,spec}.{ts,tsx}'],
    passWithNoTests: false,
  },
});

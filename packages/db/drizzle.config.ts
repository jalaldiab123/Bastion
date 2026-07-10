import { defineConfig } from 'drizzle-kit';

import { parseDatabaseConfig } from '@bastion/config';

const config = parseDatabaseConfig(process.env);

export default defineConfig({
  dbCredentials: { url: config.databaseUrl },
  dialect: 'postgresql',
  out: './drizzle',
  schema: './src/schema.ts',
  strict: true,
  verbose: false,
});

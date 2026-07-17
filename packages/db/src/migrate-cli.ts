import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

import { ConfigurationError, parseMigrationDatabaseConfig } from '@bastion/config';

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

async function main(): Promise<void> {
  const config = parseMigrationDatabaseConfig(process.env);
  const pool = new Pool({
    allowExitOnIdle: true,
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    max: Math.min(config.poolMax, 2),
    ssl:
      config.tlsMode === 'verify-full'
        ? {
            ...(config.tlsCaFile === undefined
              ? {}
              : { ca: readFileSync(config.tlsCaFile, { encoding: 'utf8' }) }),
            rejectUnauthorized: true,
          }
        : false,
  });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
    process.stdout.write('Reviewed database migrations applied successfully.\n');
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  const message =
    error instanceof ConfigurationError
      ? error.message
      : 'Database migration failed without exposing connection details.';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

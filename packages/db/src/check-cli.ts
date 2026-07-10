import { ConfigurationError, parseDatabaseConfig } from '@bastion/config';

import { createDatabase } from './index.js';

const timestamp = (): string => new Date().toISOString();

async function main(): Promise<void> {
  const database = createDatabase(parseDatabaseConfig(process.env));
  try {
    await database.check();
    process.stdout.write(
      `${JSON.stringify({ service: 'bastion-db', status: 'ready', timestamp: timestamp() })}\n`,
    );
  } catch {
    process.stderr.write(
      `${JSON.stringify({ service: 'bastion-db', status: 'not_ready', timestamp: timestamp() })}\n`,
    );
    process.exitCode = 1;
  } finally {
    await database.close();
  }
}

try {
  await main();
} catch (error) {
  const message =
    error instanceof ConfigurationError ? error.message : 'Database check failed safely';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

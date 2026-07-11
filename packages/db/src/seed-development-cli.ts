import { parseDatabaseConfig, parseWebConfig } from '@bastion/config';

import { createDatabase } from './index.js';
import { seedDevelopmentUsers } from './seed-development.js';

const webConfig = parseWebConfig(process.env);
const databaseConfig = parseDatabaseConfig(process.env);
const host = new URL(databaseConfig.databaseUrl).hostname;
const safeHost = new Set(['127.0.0.1', '::1', 'localhost']).has(host);

if (!webConfig.developmentAuthEnabled || webConfig.environment === 'production') {
  throw new Error('Development seed is disabled in this environment');
}
if (!safeHost && process.env.BASTION_CI !== 'true') {
  throw new Error('Development seed requires a loopback database unless BASTION_CI=true');
}

const database = createDatabase(databaseConfig);
try {
  const count = await seedDevelopmentUsers(database);
  process.stdout.write(`${JSON.stringify({ seededUsers: count, status: 'ready' })}\n`);
} finally {
  await database.close();
}

import { parseDatabaseConfig, parseWebConfig } from '@bastion/config';

import { createDatabase } from './index.js';
import { assertLocalDatabaseUrl } from './database-safety.js';
import { seedDevelopmentDemoWorkspace } from './seed-demo.js';
import { seedDevelopmentUsers } from './seed-development.js';

const webConfig = parseWebConfig(process.env);
const databaseConfig = parseDatabaseConfig(process.env);

if (!webConfig.developmentAuthEnabled || webConfig.environment === 'production') {
  throw new Error('Development seed is disabled in this environment');
}
assertLocalDatabaseUrl(databaseConfig.databaseUrl, 'Development seed');

const database = createDatabase(databaseConfig);
try {
  const count = await seedDevelopmentUsers(database);
  const demo = await seedDevelopmentDemoWorkspace(database);
  process.stdout.write(
    `${JSON.stringify({ demoWorkspace: demo, seededUsers: count, status: 'ready' })}\n`,
  );
} finally {
  await database.close();
}

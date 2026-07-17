import { request } from 'node:http';

import { issueAgentCredentialToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';

import { createDatabase } from './index.js';
import { DEVELOPMENT_USERS } from './seed-development.js';

const DEMO_ORGANIZATION_ID = '60000000-0000-4000-8000-000000000001';
const DEMO_AGENT_ID = '62000000-0000-4000-8000-000000000001';

async function requestWhoAmI(rawToken: string): Promise<{ body: string; statusCode: number }> {
  const url = new URL(process.env.PRODUCTION_SMOKE_GATEWAY_URL ?? '');
  return new Promise((resolve, reject) => {
    const operation = request(
      url,
      {
        headers: {
          authorization: `Bearer ${rawToken}`,
          host: process.env.PRODUCTION_SMOKE_GATEWAY_HOST ?? 'api.bastion.test',
        },
        method: 'GET',
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            body: Buffer.concat(chunks).toString('utf8'),
            statusCode: response.statusCode ?? 0,
          }),
        );
      },
    );
    operation.on('error', reject);
    operation.end();
  });
}

async function main(): Promise<void> {
  const database = createDatabase(parseDatabaseConfig(process.env));
  const issued = issueAgentCredentialToken();
  try {
    await database.pool.query(
      `insert into agent_credentials
        (agent_id, created_at, created_by_user_id, expires_at, id, label, last_used_at,
         organization_id, public_prefix, revoked_at, revoked_by_user_id, verifier, verifier_version)
       values ($1, clock_timestamp(), $2, null, $3, 'Ephemeral production simulation credential',
         null, $4, $5, null, null, $6, 1)`,
      [
        DEMO_AGENT_ID,
        DEVELOPMENT_USERS[0].id,
        issued.credentialId,
        DEMO_ORGANIZATION_ID,
        issued.publicPrefix,
        issued.verifier,
      ],
    );
    const response = await requestWhoAmI(issued.rawToken);
    if (
      response.statusCode !== 200 ||
      response.body.includes(issued.rawToken) ||
      !response.body.includes(DEMO_AGENT_ID)
    ) {
      throw new Error('agent authentication smoke check failed');
    }
    process.stdout.write('Synthetic agent authentication smoke check passed.\n');
  } finally {
    await database.pool.query('delete from agent_credentials where id = $1', [issued.credentialId]);
    await database.close();
  }
}

try {
  await main();
} catch {
  process.stderr.write('Production simulation agent authentication failed safely.\n');
  process.exitCode = 1;
}

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';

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

async function runSdk(
  command: string,
  arguments_: readonly string[],
  input: string,
  environment: Readonly<Record<string, string>>,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, arguments_, {
      env: { ...process.env, ...environment },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error('SDK smoke command failed'));
        return;
      }
      if (stderr.length > 0) {
        reject(new Error('SDK smoke command wrote unexpected diagnostics'));
        return;
      }
      resolve(stdout);
    });
    child.stdin.end(input);
  });
}

async function withGatewayProxy<T>(operation: (baseUrl: string) => Promise<T>): Promise<T> {
  const target = new URL(process.env.PRODUCTION_SMOKE_GATEWAY_URL ?? '');
  const expectedHost = process.env.PRODUCTION_SMOKE_GATEWAY_HOST ?? 'api.bastion.test';
  const proxy = createServer((incoming, outgoing) => {
    const forwarded = request(
      new URL(incoming.url ?? '/', target),
      {
        headers: { ...incoming.headers, host: expectedHost },
        method: incoming.method,
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    forwarded.on('error', () => outgoing.destroy());
    incoming.pipe(forwarded);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const address = proxy.address();
    if (address === null || typeof address === 'string') throw new Error('SDK proxy unavailable');
    return await operation(`http://127.0.0.1:${String(address.port)}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      proxy.close((error) => (error === undefined ? resolve() : reject(error))),
    );
  }
}

async function exerciseSdk(
  rawToken: string,
  baseUrl: string,
  label: 'python' | 'typescript',
  approve: (approvalRequestId: string) => Promise<void>,
): Promise<void> {
  const typescriptCli = process.env.PRODUCTION_SMOKE_TYPESCRIPT_CLI ?? '';
  const python = process.env.PRODUCTION_SMOKE_PYTHON ?? '';
  if (typescriptCli === '' || python === '') throw new Error('SDK smoke tooling is missing');
  const command = label === 'typescript' ? process.execPath : python;
  const prefix = label === 'typescript' ? [typescriptCli] : ['-m', 'bastion_agent'];
  const environment = {
    BASTION_AGENT_CREDENTIAL: rawToken,
    BASTION_BASE_URL: baseUrl,
  };
  const run = (arguments_: readonly string[], input = '') =>
    runSdk(command, [...prefix, ...arguments_], input, environment);
  const identity = JSON.parse(await run(['whoami'])) as { identity?: { agentId?: string } };
  if (identity.identity?.agentId !== DEMO_AGENT_ID) throw new Error('SDK identity mismatch');
  const action = label === 'typescript' ? 'allow-payment' : 'deny-payment';
  const authorizationInput = JSON.stringify({
    idempotencyKey: `simulation-${label}-authorize-0001`,
    request: {
      action,
      attributes: {},
      schemaVersion: 1,
      tool: 'invoice_payment',
    },
  });
  const decision = JSON.parse(await run(['authorize', '--input', '-'], authorizationInput)) as {
    decisionId?: string;
    effect?: string;
    idempotentReplay?: boolean;
  };
  if (
    decision.effect !== (label === 'typescript' ? 'allow' : 'deny') ||
    decision.decisionId === undefined
  ) {
    throw new Error('SDK authorization mismatch');
  }
  const replay = JSON.parse(await run(['authorize', '--input', '-'], authorizationInput)) as {
    decisionId?: string;
    idempotentReplay?: boolean;
  };
  if (replay.decisionId !== decision.decisionId || replay.idempotentReplay !== true) {
    throw new Error('SDK idempotent replay mismatch');
  }
  if (label === 'python') {
    const review = JSON.parse(
      await run(
        ['authorize', '--input', '-'],
        JSON.stringify({
          idempotencyKey: 'simulation-python-approval-0001',
          request: {
            action: 'review-payment',
            approvalContext: { amount: 42, currency: 'USD', vendor: 'SDK Simulation' },
            schemaVersion: 1,
            tool: 'invoice_payment',
          },
        }),
      ),
    ) as {
      approval?: { approvalRequestId?: string };
      decisionId?: string;
      effect?: string;
    };
    const approvalRequestId = review.approval?.approvalRequestId;
    if (
      review.effect !== 'approval_required' ||
      review.decisionId === undefined ||
      approvalRequestId === undefined
    ) {
      throw new Error('SDK approval authorization mismatch');
    }
    const pending = JSON.parse(await run(['approval-status', approvalRequestId])) as {
      status?: string;
    };
    if (pending.status !== 'pending') throw new Error('SDK pending approval mismatch');
    await approve(approvalRequestId);
    const approved = JSON.parse(
      await run(['approval-wait', approvalRequestId, '--max-wait', '20']),
    ) as { status?: string };
    if (approved.status !== 'approved') throw new Error('SDK approved status mismatch');
    const execution = JSON.parse(
      await run(
        ['execution-start', '--input', '-'],
        JSON.stringify({
          idempotencyKey: 'simulation-python-execution-0001',
          request: { authorizationDecisionId: review.decisionId, schemaVersion: 1 },
        }),
      ),
    ) as { executionId?: string; status?: string };
    if (execution.status !== 'started' || execution.executionId === undefined) {
      throw new Error('SDK approved execution start mismatch');
    }
    const result = JSON.parse(
      await run(
        ['execution-result', execution.executionId, '--input', '-'],
        JSON.stringify({
          idempotencyKey: 'simulation-python-result-000001',
          request: { outcome: 'failed', resultCode: 'SDK_SIMULATION_FAILED', schemaVersion: 1 },
        }),
      ),
    ) as { status?: string };
    if (result.status !== 'failed') throw new Error('SDK failed execution result mismatch');
    return;
  }
  const execution = JSON.parse(
    await run(
      ['execution-start', '--input', '-'],
      JSON.stringify({
        idempotencyKey: `simulation-${label}-execution-0001`,
        request: { authorizationDecisionId: decision.decisionId, schemaVersion: 1 },
      }),
    ),
  ) as { executionId?: string; status?: string };
  if (execution.status !== 'started' || execution.executionId === undefined) {
    throw new Error('SDK execution start mismatch');
  }
  const result = JSON.parse(
    await run(
      ['execution-result', execution.executionId, '--input', '-'],
      JSON.stringify({
        idempotencyKey: `simulation-${label}-result-000001`,
        request: { outcome: 'succeeded', resultCode: 'SDK_SIMULATION_OK', schemaVersion: 1 },
      }),
    ),
  ) as { status?: string };
  if (result.status !== 'succeeded') throw new Error('SDK execution result mismatch');
  const status = JSON.parse(await run(['execution-status', execution.executionId])) as {
    status?: string;
  };
  if (status.status !== 'succeeded') throw new Error('SDK execution status mismatch');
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
    await withGatewayProxy(async (baseUrl) => {
      const approve = async (approvalRequestId: string) => {
        const now = new Date();
        await database.pool.query(
          `insert into approval_resolutions
            (approval_request_id, approved_valid_until, id, organization_id, outcome, resolved_at,
             resolving_role_snapshot, resolved_by_user_id, reviewer_note, schema_version)
           values ($1, $2, $3, $4, 'approved', $5, 'owner', $6, null, 1)`,
          [
            approvalRequestId,
            new Date(now.getTime() + 600_000),
            randomUUID(),
            DEMO_ORGANIZATION_ID,
            now,
            DEVELOPMENT_USERS[0].id,
          ],
        );
      };
      await exerciseSdk(issued.rawToken, baseUrl, 'typescript', approve);
      await exerciseSdk(issued.rawToken, baseUrl, 'python', approve);
    });
    await database.pool.query(
      `update agent_credentials
       set revoked_at = clock_timestamp(), revoked_by_user_id = $1
       where organization_id = $2 and id = $3`,
      [DEVELOPMENT_USERS[0].id, DEMO_ORGANIZATION_ID, issued.credentialId],
    );
    const revoked = await requestWhoAmI(issued.rawToken);
    if (revoked.statusCode !== 401 || revoked.body.includes(issued.rawToken)) {
      throw new Error('revoked SDK credential did not fail safely');
    }
    process.stdout.write('Synthetic agent authentication smoke check passed.\n');
  } finally {
    const cleanup = await database.pool.connect();
    try {
      await cleanup.query('begin');
      await cleanup.query('delete from execution_results where reporting_credential_id = $1', [
        issued.credentialId,
      ]);
      await cleanup.query('delete from executions where reporting_credential_id = $1', [
        issued.credentialId,
      ]);
      await cleanup.query(
        `delete from approval_resolutions
         where approval_request_id in (
           select approvals.id
           from approval_requests approvals
           join authorization_requests requests
             on requests.organization_id = approvals.organization_id
            and requests.id = approvals.authorization_request_id
           where requests.credential_id = $1
         )`,
        [issued.credentialId],
      );
      await cleanup.query(
        `delete from approval_requests
         where authorization_request_id in (
           select id from authorization_requests where credential_id = $1
         )`,
        [issued.credentialId],
      );
      await cleanup.query(
        `delete from authorization_decisions
         where request_id in (select id from authorization_requests where credential_id = $1)`,
        [issued.credentialId],
      );
      await cleanup.query('delete from authorization_requests where credential_id = $1', [
        issued.credentialId,
      ]);
      for (const table of [
        'agent_approval_status_rate_limits',
        'agent_authorization_rate_limits',
        'agent_execution_status_rate_limits',
        'agent_execution_write_rate_limits',
      ]) {
        await cleanup.query(`delete from ${table} where credential_id = $1`, [issued.credentialId]);
      }
      await cleanup.query('delete from agent_credentials where id = $1', [issued.credentialId]);
      await cleanup.query('commit');
    } catch {
      await cleanup.query('rollback');
      process.stderr.write('Production simulation cleanup failed safely.\n');
      process.exitCode = 1;
    } finally {
      cleanup.release();
    }
    await database.close();
  }
}

try {
  await main();
} catch {
  process.stderr.write('Production simulation agent authentication failed safely.\n');
  process.exitCode = 1;
}

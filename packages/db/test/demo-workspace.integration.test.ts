import { and, count, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseDatabaseConfig } from '@bastion/config';

import {
  agentCredentials,
  agents,
  approvalRequests,
  approvalResolutions,
  assertLocalDatabaseUrl,
  authorizationDecisions,
  createDatabase,
  DEVELOPMENT_DEMO_ORGANIZATION_ID,
  environments,
  executionResults,
  executions,
  incidentActionLinks,
  incidents,
  organizationMemberships,
  organizations,
  policies,
  telemetryDataControls,
  type DatabaseRuntime,
} from '../src/index.js';
import { seedDevelopmentDemoWorkspace, seedDevelopmentUsers } from '../src/development-seed.js';

describe.sequential('development demo workspace seed', () => {
  let database: DatabaseRuntime;

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Demo workspace integration test');
    database = createDatabase(config);
  });

  afterAll(async () => database.close());

  it('idempotently seeds real tenant-scoped demo data without a retrievable credential', async () => {
    const now = new Date('2026-07-13T20:00:00.000Z');
    await seedDevelopmentUsers(database, now);
    await seedDevelopmentDemoWorkspace(database, now);
    await seedDevelopmentDemoWorkspace(database, now);

    const [organization] = await database.db
      .select({ name: organizations.name, status: organizations.status })
      .from(organizations)
      .where(eq(organizations.id, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(organization).toEqual({ name: 'Northstar Labs — Demo', status: 'active' });

    const scopedCount = async (table: typeof environments | typeof agents | typeof policies) => {
      const [result] = await database.db
        .select({ value: count() })
        .from(table)
        .where(eq(table.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
      return result?.value;
    };
    expect(await scopedCount(environments)).toBe(3);
    expect(await scopedCount(agents)).toBe(4);
    expect(await scopedCount(policies)).toBe(3);

    const [members] = await database.db
      .select({ value: count() })
      .from(organizationMemberships)
      .where(eq(organizationMemberships.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(members?.value).toBe(5);

    const decisions = await database.db
      .select({ effect: authorizationDecisions.effect })
      .from(authorizationDecisions)
      .where(eq(authorizationDecisions.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(new Set(decisions.map((decision) => decision.effect))).toEqual(
      new Set(['allow', 'deny', 'approval_required']),
    );
    expect(decisions).toHaveLength(8);

    const executionRows = await database.db
      .select({ decisionEffect: executions.decisionEffect, id: executions.id })
      .from(executions)
      .where(eq(executions.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(executionRows).toHaveLength(4);
    expect(
      executionRows.some((execution) => execution.decisionEffect === 'approval_required'),
    ).toBe(true);
    const resultRows = await database.db
      .select({ outcome: executionResults.outcome })
      .from(executionResults)
      .where(eq(executionResults.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(resultRows).toHaveLength(3);
    expect(new Set(resultRows.map((result) => result.outcome))).toEqual(
      new Set(['succeeded', 'failed']),
    );

    const incidentRows = await database.db
      .select({ status: incidents.status })
      .from(incidents)
      .where(eq(incidents.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(incidentRows).toEqual([{ status: 'investigating' }]);
    const actionLinks = await database.db
      .select({ authorizationRequestId: incidentActionLinks.authorizationRequestId })
      .from(incidentActionLinks)
      .where(eq(incidentActionLinks.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(actionLinks).toHaveLength(1);
    const controlRows = await database.db
      .select({ environmentId: telemetryDataControls.environmentId })
      .from(telemetryDataControls)
      .where(eq(telemetryDataControls.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(controlRows).toHaveLength(2);

    const approvals = await database.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(approvals).toHaveLength(4);
    const resolutions = await database.db
      .select({ outcome: approvalResolutions.outcome })
      .from(approvalResolutions)
      .where(
        and(
          eq(approvalResolutions.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID),
          inArray(approvalResolutions.outcome, ['approved', 'rejected']),
        ),
      );
    expect(new Set(resolutions.map((resolution) => resolution.outcome))).toEqual(
      new Set(['approved', 'rejected']),
    );

    const [credential] = await database.db
      .select({ publicPrefix: agentCredentials.publicPrefix, verifier: agentCredentials.verifier })
      .from(agentCredentials)
      .where(eq(agentCredentials.organizationId, DEVELOPMENT_DEMO_ORGANIZATION_ID));
    expect(credential?.publicPrefix).toBe('bst_demo_nonretrievable');
    expect(credential?.verifier).toHaveLength(32);
  });
});

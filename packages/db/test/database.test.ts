import { describe, expect, it, vi } from 'vitest';

import {
  checkDatabaseConnection,
  createDatabase,
  assertLocalDatabaseUrl,
  hasDatabaseErrorCode,
  type QueryExecutor,
} from '../src/index.js';

describe('database connectivity helper', () => {
  it('resolves after the probe query succeeds', async () => {
    const executor: QueryExecutor = {
      query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
    };

    await expect(checkDatabaseConnection(executor)).resolves.toBeUndefined();
    expect(executor.query).toHaveBeenCalledWith('select 1');
  });

  it('propagates connection failures for callers to handle safely', async () => {
    const failure = new Error('database-secret-detail');
    const executor: QueryExecutor = { query: vi.fn().mockRejectedValue(failure) };

    await expect(checkDatabaseConnection(executor)).rejects.toBe(failure);
  });

  it('handles unexpected idle pool errors without exposing the error object', async () => {
    const onUnexpectedPoolError = vi.fn();
    const database = createDatabase(
      {
        connectionTimeoutMs: 3_000,
        databaseUrl: 'postgresql://local:local@127.0.0.1:5432/local',
        idleTimeoutMs: 30_000,
        poolMax: 10,
        tlsMode: 'disable',
      },
      { onUnexpectedPoolError },
    );

    database.pool.emit('error', new Error('connection-detail-sentinel'));

    expect(onUnexpectedPoolError).toHaveBeenCalledOnce();
    expect(onUnexpectedPoolError).toHaveBeenCalledWith();
    await database.close();
  });

  it('recognizes a PostgreSQL code through a bounded wrapped cause chain', () => {
    const postgresError = Object.assign(new Error('private database detail'), { code: '23505' });
    expect(hasDatabaseErrorCode(new Error('query failed', { cause: postgresError }), '23505')).toBe(
      true,
    );
    expect(hasDatabaseErrorCode(new Error('unrelated'), '23505')).toBe(false);

    const cyclic = new Error('cycle') as Error & { cause?: unknown };
    cyclic.cause = cyclic;
    expect(hasDatabaseErrorCode(cyclic, '23505')).toBe(false);
  });
});

describe('local database safety boundary', () => {
  it('allows loopback databases and rejects non-loopback even with legacy CI flags', () => {
    expect(() =>
      assertLocalDatabaseUrl('postgresql://local:local@127.0.0.1:5432/local', 'Test'),
    ).not.toThrow();
    process.env.BASTION_CI = 'true';
    try {
      expect(() =>
        assertLocalDatabaseUrl('postgresql://local:local@database.example/local', 'Test'),
      ).toThrow('Test requires a loopback database');
    } finally {
      delete process.env.BASTION_CI;
    }
  });
});

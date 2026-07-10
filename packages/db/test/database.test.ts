import { describe, expect, it, vi } from 'vitest';

import { checkDatabaseConnection, createDatabase, type QueryExecutor } from '../src/index.js';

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
      { databaseUrl: 'postgresql://local:local@127.0.0.1:5432/local' },
      { onUnexpectedPoolError },
    );

    database.pool.emit('error', new Error('connection-detail-sentinel'));

    expect(onUnexpectedPoolError).toHaveBeenCalledOnce();
    expect(onUnexpectedPoolError).toHaveBeenCalledWith();
    await database.close();
  });
});

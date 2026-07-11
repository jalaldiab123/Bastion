const LOOPBACK_DATABASE_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

export function assertLocalDatabaseUrl(databaseUrl: string, operation: string): void {
  let hostname: string;
  try {
    hostname = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    throw new Error(`${operation} requires a valid local database URL`);
  }
  if (!LOOPBACK_DATABASE_HOSTS.has(hostname)) {
    throw new Error(`${operation} requires a loopback database`);
  }
}

import pg from 'pg';

export function createPilotDatabasePool(databaseUrl: string) {
  let endpoint: URL;
  try {
    endpoint = new URL(databaseUrl);
  } catch {
    // URL errors can include the full credential-bearing input.
    throw new Error('Pilot database connection is invalid.');
  }
  if (
    !['postgres:', 'postgresql:'].includes(endpoint.protocol)
    || !endpoint.username || !endpoint.password || !endpoint.hostname
    || !endpoint.pathname.slice(1) || endpoint.hash
  ) {
    throw new Error('Pilot database connection is invalid.');
  }
  const isLoopback = ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname);
  const pool = new pg.Pool({
    host: endpoint.hostname.replace(/^\[|\]$/g, ''),
    port: endpoint.port ? Number(endpoint.port) : 5432,
    database: decodeURIComponent(endpoint.pathname.slice(1)),
    user: decodeURIComponent(endpoint.username),
    password: decodeURIComponent(endpoint.password),
    ssl: isLoopback ? undefined : { rejectUnauthorized: true },
    max: 2,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    query_timeout: 7_000,
    idleTimeoutMillis: 10_000,
    allowExitOnIdle: true,
  });
  // Idle connections may be closed by Postgres or the pooler. pg discards them.
  pool.on('error', () => {});
  return pool;
}

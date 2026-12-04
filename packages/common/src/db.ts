// PostgreSQL access for services: one pool per service, a statement timeout on every
// connection, a start-up guard against privileged roles, Drizzle ORM on top (the SQL migrations
// stay the source of the schema; services describe their tables for Drizzle), and transaction
// helpers that record the correlation id for the outbox.
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { currentCorrelationId } from './context.ts';
import type { Logger } from './logger.ts';
import { injectTraceHeaders } from './tracing.ts';

// Dates stay 'YYYY-MM-DD' strings (no time-zone shift through JS Date); bigint counts become numbers.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`int8 value ${value} exceeds the safe integer range`);
  }
  return n;
});

export interface PoolOptions {
  readonly connectionString: string;
  readonly applicationName: string;
  readonly max?: number;
  readonly statementTimeoutMs?: number;
  /** How long a request waits for a free connection. */
  readonly connectTimeoutMs?: number;
  /** Told about connections the server closed while idle (a database restart). */
  readonly logger?: Pick<Logger, 'warn'>;
}

export function createPool({
  connectionString,
  applicationName,
  max = 10,
  statementTimeoutMs = 5_000,
  connectTimeoutMs = 5_000,
  logger,
}: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    application_name: applicationName,
    max,
    connectionTimeoutMillis: connectTimeoutMs,
    idleTimeoutMillis: 30_000,
    options: `-c statement_timeout=${statementTimeoutMs} -c idle_in_transaction_session_timeout=${statementTimeoutMs * 6}`,
  });
  // While a client is checked out, pg-pool does not listen for its errors: a connection closed by
  // the server in the middle of a transaction would be an unhandled 'error' event and end the
  // process. The next query on that client fails with the error, so nothing is lost here.
  pool.on('connect', (client) => client.on('error', () => undefined));
  // An idle connection closed by the server (PostgreSQL restarting or stopping: "terminating
  // connection due to administrator command") is reported on the pool. Without a listener that
  // 'error' event ends the process; the pool has already dropped the connection, the next query
  // opens a new one, and readiness reports the database as unavailable meanwhile.
  pool.on('error', (error) => logger?.warn({ err: error }, 'idle database connection closed by the server'));
  return pool;
}

/** The parts of a PostgreSQL error that callers decide on. */
export interface DatabaseErrorInfo {
  /** SQLSTATE, e.g. 23505 (unique violation). */
  readonly code: string;
  readonly constraint: string | undefined;
  readonly message: string;
}

/**
 * The PostgreSQL error behind `error`, also when Drizzle wrapped it (DrizzleQueryError keeps the
 * driver's error as its cause); undefined for anything else.
 */
export function databaseError(error: unknown): DatabaseErrorInfo | undefined {
  for (let e: unknown = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    const { code, constraint } = e as { code?: unknown; constraint?: unknown };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return { code, constraint: typeof constraint === 'string' ? constraint : undefined, message: e.message };
    }
  }
  return undefined;
}

/** SQLSTATEs of "not now": cancelled by a timeout, too many connections, server going down or starting. */
const OVERLOAD_CODES = new Set(['57014', '25P03', '53300', '57P01', '57P02', '57P03']);

/** Whether an error means that the database cannot answer at the moment (a retry may work). */
export function isDatabaseOverload(error: unknown): boolean {
  const code = databaseError(error)?.code;
  if (code !== undefined) {
    return OVERLOAD_CODES.has(code);
  }
  // pg-pool reports a connection that did not become free in time without a code.
  for (let e: unknown = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    if (/^timeout exceeded when trying to connect|^Connection terminated/.test(e.message)) {
      return true;
    }
  }
  return false;
}

export class UnsafeDatabaseRoleError extends Error {
  constructor(role: string, reason: string) {
    super(`Refusing to start: database role "${role}" ${reason}. Services connect as their own svc_* role.`);
    this.name = 'UnsafeDatabaseRoleError';
  }
}

/**
 * Checks the role the pool connects as. Throws when it is a superuser, can create roles or
 * databases, bypasses row security, is app_admin (owner of the schemas) or a member of it.
 * Returns the role name.
 */
export async function assertServiceRole(pool: pg.Pool): Promise<string> {
  const { rows } = await pool.query<{
    rolname: string;
    rolsuper: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
    rolbypassrls: boolean;
    admin_member: boolean;
  }>(
    `SELECT r.rolname, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls,
            EXISTS (SELECT 1 FROM pg_roles a WHERE a.rolname = 'app_admin' AND pg_has_role(r.oid, a.oid, 'MEMBER')) AS admin_member
       FROM pg_roles r WHERE r.rolname = current_user`,
  );
  const role = rows[0];
  if (role === undefined) {
    throw new UnsafeDatabaseRoleError('?', 'could not be inspected');
  }
  if (role.rolsuper) {
    throw new UnsafeDatabaseRoleError(role.rolname, 'is a superuser');
  }
  if (role.rolcreaterole || role.rolcreatedb || role.rolbypassrls) {
    throw new UnsafeDatabaseRoleError(role.rolname, 'has CREATEROLE, CREATEDB or BYPASSRLS');
  }
  if (role.admin_member) {
    throw new UnsafeDatabaseRoleError(role.rolname, 'is app_admin or a member of it (migration role)');
  }
  return role.rolname;
}

/** Readiness check: one round trip. */
export async function pingDatabase(pool: pg.Pool): Promise<void> {
  await pool.query('SELECT 1');
}

/**
 * A Drizzle database or a transaction of it: repositories take this, so the same function runs
 * alone or inside a caller's transaction.
 */
export type Database = PgDatabase<NodePgQueryResultHKT>;

/** Drizzle over the service's pool. */
export function createDatabase(pool: pg.Pool): Database {
  return drizzle({ client: pool });
}

/** Drizzle over one connection, e.g. the transaction an event consumer hands to its handler. */
export function databaseOf(client: pg.PoolClient): Database {
  return drizzle({ client });
}

function traceSettings(): { correlationId: string; traceparent: string } {
  return { correlationId: currentCorrelationId() ?? '', traceparent: injectTraceHeaders()['traceparent'] ?? '' };
}

/**
 * Drizzle transaction that, like withTransaction, records the correlation id and trace context in
 * `app.correlation_id` / `app.traceparent` for the outbox.
 */
export async function transaction<T>(db: Database, fn: (tx: Database) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const { correlationId, traceparent } = traceSettings();
    if (correlationId !== '' || traceparent !== '') {
      await tx.execute(
        sql`SELECT set_config('app.correlation_id', ${correlationId}, true), set_config('app.traceparent', ${traceparent}, true)`,
      );
    }
    return fn(tx);
  });
}

/**
 * Runs `fn` in one transaction on one connection. The current correlation id and trace context
 * are stored in the transaction-local settings `app.correlation_id` and `app.traceparent`; the
 * outbox columns default to them, so events written by SQL procedures carry them too.
 */
export async function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { correlationId, traceparent } = traceSettings();
    if (correlationId !== '' || traceparent !== '') {
      await client.query(`SELECT set_config('app.correlation_id', $1, true), set_config('app.traceparent', $2, true)`, [
        correlationId,
        traceparent,
      ]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

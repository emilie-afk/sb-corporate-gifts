import { AsyncLocalStorage } from "node:async_hooks";
import pg from "pg";

// Return DATE columns as 'YYYY-MM-DD' strings (no timezone shifting) and bigint as number.
pg.types.setTypeParser(1082, (v: string) => v);
pg.types.setTypeParser(20, (v: string) => Number(v));
pg.types.setTypeParser(1700, (v: string) => Number(v));

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not configured");
    const local = /@(localhost|127\.0\.0\.1)|host=\/tmp/.test(url) || url.includes("/tmp");
    pool = new pg.Pool({
      connectionString: url,
      max: Number(process.env.DB_POOL_MAX ?? 3),
      idleTimeoutMillis: 10_000,
      ssl: local || process.env.DATABASE_SSL === "false" ? undefined : { rejectUnauthorized: true },
    });
  }
  return pool;
}

export async function closePool() {
  if (pool) await pool.end();
  pool = null;
}

export type Db = pg.PoolClient | pg.Pool;

// ---- Read-only API scope (server/readonlyApi.ts) -------------------------------------------------------------------
// Inside withReadonlyScope, query(), one() and tx() calls that do not name a connection run on one dedicated
// connection, in a READ ONLY, REPEATABLE READ transaction with a statement timeout. The database itself then refuses
// any write and stops a statement that runs too long, even after the API has stopped waiting; once the API gives up
// (its AbortSignal fires) no further statement starts. Outside the scope nothing here changes.
const readonlyScope = new AsyncLocalStorage<{ client: pg.PoolClient; signal?: AbortSignal }>();
let readonlyStatementTimeoutMs = 7_000;   // below the API's 8 s source timeout
/** Tests only. */
export function _setReadonlyStatementTimeoutForTests(ms: number) { readonlyStatementTimeoutMs = ms; }

export class ReadonlyAbandoned extends Error { constructor() { super("read-only read abandoned after its timeout"); } }

export async function withReadonlyScope<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new ReadonlyAbandoned();
  const client = await getPool().connect();
  let discard = false;
  try {
    await client.query("begin isolation level repeatable read read only");
    await client.query(`set local statement_timeout = ${Math.max(1, Math.floor(readonlyStatementTimeoutMs))}`);
    const out = await readonlyScope.run({ client, signal }, fn);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => { discard = true; });
    throw e;
  } finally {
    client.release(discard ? true : undefined);   // never return a broken connection to the pool
  }
}

/** The connection to use when the caller named none: the read-only scope's, if one is active. */
function scoped(db: Db | undefined): Db {
  if (db) return db;
  const s = readonlyScope.getStore();
  if (!s) return getPool();
  if (s.signal?.aborted) throw new ReadonlyAbandoned();
  return s.client;
}


export async function query<T = any>(text: string, params: unknown[] = [], db?: Db): Promise<T[]> {
  const r = await scoped(db).query(text, params as any[]);
  return r.rows as T[];
}

export async function one<T = any>(text: string, params: unknown[] = [], db?: Db): Promise<T | null> {
  const rows = await query<T>(text, params, db);
  return rows[0] ?? null;
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const ro = readonlyScope.getStore();
  if (ro) { if (ro.signal?.aborted) throw new ReadonlyAbandoned(); return fn(ro.client); }
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

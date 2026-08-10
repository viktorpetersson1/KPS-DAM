/**
 * Drizzle client factory for the KPS DAM Postgres database (RDS pg16).
 *
 * Consumers:
 *   - apps/web    — Next.js on Lambda (OpenNext): use `getDb()` — the lazy
 *                   module-level singleton survives warm Lambda invocations,
 *                   so connections are reused instead of re-dialled.
 *   - apps/worker — Fargate derivative pipeline: `createDb()` per process.
 *   - apps/migrate — ETL: `createDb()` with a bigger pool if needed.
 *
 * Configuration is a single DATABASE_URL (injected by SST from SSM), e.g.
 *   postgres://dam:***@kps-dam-db.xxxxx.me-central-1.rds.amazonaws.com:5432/dam
 */

import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import * as schema from "./schema.js";

/** Full schema re-export so consumers can `import { assets } from "@kps-dam/core/db"`. */
export * from "./schema.js";
export { schema };

export interface CreateDbOptions {
  /** Overrides process.env.DATABASE_URL (tests, ETL against a tunnel, …). */
  connectionString?: string;
  /**
   * Max pooled connections. Default 5 — deliberately small: each Lambda
   * container holds its own pool, and db.t4g.micro tops out around ~85
   * connections total. Raise only for the long-lived worker/ETL processes.
   */
  max?: number;
  /** TLS settings; RDS in-VPC traffic should still verify the RDS CA bundle. */
  ssl?: pg.PoolConfig["ssl"];
}

/** The application database handle: Drizzle + full schema for relational queries. */
export type Database = ReturnType<typeof createDb>;

/**
 * Create a new Drizzle client backed by a dedicated node-postgres pool.
 * The pool is reachable as `db.$client` (e.g. for graceful shutdown).
 */
export function createDb(options: CreateDbOptions = {}) {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set and no connectionString was provided. " +
        "Expected a Postgres URL (injected by SST/SSM in deployed environments).",
    );
  }

  // DB_POOL_MAX=1 is the local-dev contract: the PGlite socket server
  // (scripts/pg-server.mjs) serves ONE client connection at a time, so the
  // pool must serialize queries over a single connection and release it
  // quickly when idle (so the seed/ingest scripts get their turn). Unset in
  // deployed environments → normal pooling against RDS.
  const envMax = Number(process.env.DB_POOL_MAX);
  const singleConnection = envMax === 1;

  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? (Number.isFinite(envMax) && envMax > 0 ? envMax : 5),
    ssl: options.ssl,
    // Fail fast rather than queueing forever behind an exhausted pool.
    connectionTimeoutMillis: 10_000,
    // Let warm-but-idle Lambda containers release connections back to RDS;
    // in single-connection (PGlite) mode release almost immediately.
    idleTimeoutMillis: singleConnection ? 300 : 30_000,
  });

  return drizzle(pool, { schema });
}

let singleton: Database | undefined;

/**
 * Lazy process-wide singleton. First call dials the pool; later calls (and
 * warm Lambda invocations) reuse it. Never hold this across `closeDb()`.
 */
export function getDb(): Database {
  singleton ??= createDb();
  return singleton;
}

/** Drain the singleton's pool (worker/ETL shutdown, test teardown). */
export async function closeDb(): Promise<void> {
  if (singleton) {
    await singleton.$client.end();
    singleton = undefined;
  }
}

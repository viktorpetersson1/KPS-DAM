/**
 * Dev-resilience wrapper for DB reads in apps/web.
 *
 * Local dev runs Postgres as a PGlite socket server (scripts/pg-server.mjs)
 * that serves ONE client connection at a time. When a second process (seed /
 * smoke scripts, another Next route worker) grabs the connection, in-flight
 * queries in this process die with "Connection terminated unexpectedly" or
 * ECONNRESET. Both are instantly retryable — the pool re-dials and the
 * connection is usually free again within the 300ms idle-release window
 * (packages/core/src/db/index.ts, DB_POOL_MAX=1 contract).
 *
 * Policy: ONE retry after a 250ms backoff, and only for those two error
 * shapes. Used by READ helpers only (lib/assets/queries.ts,
 * lib/collections/queries.ts, lib/collections/public.ts) — mutations are
 * never retried (a re-run could double-insert). @kps-dam/core semantics are
 * untouched: this is an apps/web wrapper, not a driver change.
 */

const RETRY_BACKOFF_MS = 250;

/** Walks err.cause chains and AggregateError members looking for the two codes. */
function isTransientConnectionError(err: unknown): boolean {
  const seen = new Set<unknown>();
  const queue: unknown[] = [err];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === null || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const e = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
      errors?: unknown;
    };
    if (e.code === "ECONNRESET") return true;
    if (
      typeof e.message === "string" &&
      (e.message.includes("Connection terminated unexpectedly") ||
        e.message.includes("ECONNRESET"))
    ) {
      return true;
    }
    if (e.cause !== undefined) queue.push(e.cause);
    if (Array.isArray(e.errors)) queue.push(...e.errors);
  }
  return false;
}

/**
 * Run a read-only DB operation, retrying ONCE (250ms backoff) if it dies to
 * a dropped connection. Anything else (SQL errors, constraint violations,
 * timeouts) propagates immediately.
 */
export async function withDbRetry<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isTransientConnectionError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS));
    return run();
  }
}

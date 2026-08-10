/**
 * Tiny env accessor for the local-first MVP (PLAN.md Part 4 REVISED).
 *
 * One place that reads process.env so every consumer (web, worker, migrate)
 * fails with the same actionable message instead of a scattered
 * `undefined is not a string` five layers down. Values are read lazily on
 * each call — Next.js and test runners mutate process.env after import.
 */

import path from "node:path";

/**
 * Postgres connection string. Local dev default (docker-compose.yml at the
 * repo root): postgres://kpsdam:kpsdam@localhost:5433/kpsdam
 */
export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env at the repo root " +
        "(local default: postgres://kpsdam:kpsdam@localhost:5433/kpsdam — " +
        "start the database with `docker compose up -d`).",
    );
  }
  return url;
}

/**
 * Absolute path of the local storage root. Env STORAGE_ROOT (default
 * ./data/storage), resolved against process.cwd() — never a hardcoded
 * drive-letter path. The directory is created on demand by the driver.
 */
export function getStorageRoot(): string {
  const root = process.env.STORAGE_ROOT ?? "./data/storage";
  if (root.trim() === "") {
    throw new Error(
      "STORAGE_ROOT is set but empty. Unset it to use the default ./data/storage, " +
        "or point it at a writable directory.",
    );
  }
  return path.resolve(process.cwd(), root);
}

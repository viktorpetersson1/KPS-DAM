/**
 * Local Postgres for development — WITHOUT Docker.
 *
 * Runs PGlite (real Postgres 17 compiled to WASM) and exposes it on a TCP port
 * speaking the Postgres wire protocol, so every client in the repo — the Next.js
 * app, drizzle-kit, the seed/ingest scripts — connects with the ordinary `pg`
 * driver and an ordinary DATABASE_URL. Nothing in the application knows the
 * difference, and the AWS path (RDS Postgres 16, PLAN.md Part 3) is unaffected.
 *
 * Why not Docker: the Docker engine is not available on this machine. PGlite
 * needs no daemon, no service, no admin rights — just Node.
 *
 * Data persists in <repo>/data/pgdata. Delete that directory for a clean slate.
 *
 * Usage:
 *   node scripts/pg-server.mjs              # foreground (Ctrl-C to stop)
 *   npm run db:up                           # same thing
 *
 * Caveat vs a real server: PGlite is single-writer. One server process owns the
 * data directory; that process happily serves many concurrent client
 * connections over the socket, which is exactly what we need. Don't start two.
 */

import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
// pgvector for PGlite ships as its own package on pglite 0.5.x (the old
// "@electric-sql/pglite/vector" subpath was removed) — backs asset_embeddings
// (Task B1 semantic search; schema.ts + migration 0001).
import { vector } from "@electric-sql/pglite-pgvector";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = process.env.PGDATA_DIR ?? path.join(repoRoot, "data", "pgdata");
const port = Number(process.env.PGPORT ?? 5433);
const host = process.env.PGHOST_BIND ?? "127.0.0.1";

mkdirSync(dataDir, { recursive: true });

const db = await PGlite.create({
  dataDir,
  // pg_trgm backs the fuzzy-title index in @kps-dam/core's schema; vector
  // (pgvector) backs asset_embeddings semantic search. The migrations'
  // CREATE EXTENSION statements need both modules available up front.
  extensions: { pg_trgm, vector },
});

// Drizzle's migrator and our scripts assume these exist by name.
await db.exec(`CREATE EXTENSION IF NOT EXISTS pg_trgm;`);
await db.exec(`CREATE EXTENSION IF NOT EXISTS vector;`);

// inactivityTimeout: a client that goes silent (killed dev server, crashed
// script) gets detached instead of wedging the single-connection handler
// forever — the failure mode we hit with the default (no) timeout.
const server = new PGLiteSocketServer({
  db,
  port,
  host,
  inactivityTimeout: 10_000,
});
await server.start();

server.addEventListener("error", (event) => {
  console.error("socket server error:", event?.detail ?? event);
});

console.log(`PGlite listening on postgres://postgres@${host}:${port}/postgres`);
console.log(`  data dir: ${dataDir}`);
console.log(`  stop with Ctrl-C`);

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n${signal} — stopping PGlite…`);
  try {
    await server.stop();
    await db.close();
  } finally {
    process.exit(0);
  }
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

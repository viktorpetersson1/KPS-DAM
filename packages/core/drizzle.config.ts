/**
 * drizzle-kit config (^0.31) for @kps-dam/core.
 *
 *   npm run db:generate -w @kps-dam/core   # emit SQL migrations to ./drizzle (offline)
 *   npm run db:migrate  -w @kps-dam/core   # apply them to DATABASE_URL
 *
 * `generate` never touches the database; `migrate`/`studio` use DATABASE_URL,
 * falling back to the docker-compose.yml local instance (.env.example).
 */

import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://kpsdam:kpsdam@localhost:5433/kpsdam",
  },
  strict: true,
  verbose: true,
});

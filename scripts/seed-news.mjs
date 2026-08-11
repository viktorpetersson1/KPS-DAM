/**
 * seed-news.mjs — idempotent seed of the sample news post (Task A3):
 * "Welcome to the new KPS World Brand Portal", published, authored by the
 * first admin user when one exists.
 *
 * The actual seed logic lives in apps/web/src/lib/news/seed.ts (shared with
 * the web app); Node ≥23 runs that TS directly via native type stripping —
 * the file deliberately avoids path aliases and non-erasable syntax.
 *
 * Usage:  node scripts/seed-news.mjs     (from the repo root; DATABASE_URL
 *         from .env or the shell; re-running never duplicates)
 */

import { createDb } from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";
import { seedNewsWelcomePost } from "../apps/web/src/lib/news/seed.ts";

loadEnv();

async function main() {
  const db = createDb({ max: 1 });
  try {
    const result = await seedNewsWelcomePost(db);
    console.log(
      result.created
        ? `news_posts: created "${result.slug}"`
        : `news_posts: "${result.slug}" already present — nothing to do`,
    );
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Seed failed: ${err.message}`);
  console.error("Is the database up and migrated?  npm run db:up  &&  npm run db:migrate");
  process.exitCode = 1;
});

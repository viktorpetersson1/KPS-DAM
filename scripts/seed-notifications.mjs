/**
 * seed-notifications.mjs — a small, realistic notification feed for the dev
 * admin so the header bell demos properly (Task N / GAP 9).
 *
 * Seeds five rows spanning every kind in NOTIFICATION_KINDS and both read
 * states, back-dated so the panel shows the whole relative-time vocabulary
 * ("25m ago" → "4d ago"):
 *
 *   inbox_item        25m  unread  → /inbox
 *   upload_complete    2h  unread  → /media
 *   share_opened       6h  unread  → the newest published collection
 *   collection_shared  2d  READ    → a real collection (shows the quiet style)
 *   system             4d  unread  → broadcast (user_id NULL, everyone sees it)
 *
 * Idempotent: notifications has no natural unique key, so each row is matched
 * on (recipient, kind, title) and only inserted when absent. Re-running never
 * duplicates and never resets read state. Pass --reset to delete the seeded
 * rows first (handy for re-demoing the unread badge).
 *
 * Usage:  node scripts/seed-notifications.mjs [--reset]
 *         DEV_ADMIN_EMAIL=someone@kps.local node scripts/seed-notifications.mjs
 * Requires: DB up (npm run db:up) and migrated.
 */

import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import { collections, createDb, notifications, users } from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";

loadEnv();

const DEV_ADMIN_EMAIL = (process.env.DEV_ADMIN_EMAIL ?? "dev-admin@kpsworld.com")
  .trim()
  .toLowerCase();
const RESET = process.argv.includes("--reset");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Back-dated timestamp helper — createdAt is what the "2h ago" label reads. */
function ago(ms) {
  return new Date(Date.now() - ms);
}

/**
 * Retry loop for the single-connection PGlite socket server: the running dev
 * server holds the one connection between requests and releases it after
 * ~300ms idle (same pattern as scripts/dev-smoke.mjs).
 */
async function withRetry(run, attempts = 6) {
  let lastErr;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await run();
    } catch (err) {
      const msg = String(err?.cause?.message ?? err?.message ?? err);
      if (!msg.includes("ECONNRESET") && !msg.includes("Connection terminated")) throw err;
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw lastErr;
}

async function main() {
  const db = createDb({ max: 1 });
  try {
    /* ---- recipient: the dev admin, else any admin, else any user --------- */
    const admin =
      (await withRetry(() =>
        db.select().from(users).where(eq(users.email, DEV_ADMIN_EMAIL)).limit(1),
      ))[0] ??
      (await withRetry(() =>
        db.select().from(users).where(eq(users.role, "admin")).limit(1),
      ))[0] ??
      (await withRetry(() => db.select().from(users).limit(1)))[0];

    if (!admin) {
      console.error(
        "No users in the database — run `npm run seed` first so there is someone to notify.",
      );
      process.exitCode = 1;
      return;
    }

    /* ---- an actor + real collections make the copy believable ------------ */
    const actor =
      (await withRetry(() =>
        db.select().from(users).where(eq(users.role, "admin")).limit(5),
      )).find((u) => u.id !== admin.id) ?? null;

    const someCollections = await withRetry(() =>
      db
        .select({ id: collections.id, name: collections.name, isPublished: collections.isPublished })
        .from(collections)
        .orderBy(desc(collections.updatedAt))
        .limit(10),
    );
    const published = someCollections.find((c) => c.isPublished) ?? someCollections[0] ?? null;
    const shared = someCollections.find((c) => c.id !== published?.id) ?? published;

    const collectionHref = (c) => (c ? `/collections/${c.id}` : "/collections");

    /* ---- the rows -------------------------------------------------------- */
    const rows = [
      {
        userId: admin.id,
        kind: "inbox_item",
        title: "New files awaiting review",
        body: "Amira Khaled sent 4 files through the public dropzone.",
        href: "/inbox",
        createdAt: ago(25 * MINUTE),
        readAt: null,
      },
      {
        userId: admin.id,
        kind: "upload_complete",
        title: "Upload complete",
        body: "12 files finished processing and are live in the asset bank.",
        href: "/media?added=7d",
        actorId: admin.id,
        createdAt: ago(2 * HOUR),
        readAt: null,
      },
      {
        userId: admin.id,
        kind: "share_opened",
        title: "Share link opened",
        body: published
          ? `Someone opened your share of “${published.name}”.`
          : "Someone opened one of your share links.",
        href: collectionHref(published),
        collectionId: published?.id ?? null,
        createdAt: ago(6 * HOUR),
        readAt: null,
      },
      {
        userId: admin.id,
        kind: "collection_shared",
        title: "Collection shared with you",
        body: `${actor?.displayName ?? "Robert Mitchell"} shared “${
          shared?.name ?? "Brand Guidelines"
        }” with you.`,
        href: collectionHref(shared),
        collectionId: shared?.id ?? null,
        actorId: actor?.id ?? null,
        createdAt: ago(2 * DAY),
        readAt: ago(2 * DAY - HOUR),
      },
      {
        // Broadcast: user_id NULL = every user sees it (schema.ts).
        userId: null,
        kind: "system",
        title: "Portal maintenance on Friday, 18:00 GST",
        body: "The asset bank will be read-only for about 20 minutes while backups run.",
        href: null,
        createdAt: ago(4 * DAY),
        readAt: null,
      },
    ];

    const titles = rows.map((r) => r.title);

    if (RESET) {
      const deleted = await withRetry(() =>
        db
          .delete(notifications)
          .where(inArray(notifications.title, titles))
          .returning({ id: notifications.id }),
      );
      console.log(`--reset: removed ${deleted.length} previously seeded row(s)`);
    }

    /* ---- insert only what is missing ------------------------------------- */
    let created = 0;
    let skipped = 0;
    for (const row of rows) {
      const recipient =
        row.userId === null
          ? isNull(notifications.userId)
          : eq(notifications.userId, row.userId);

      const [existing] = await withRetry(() =>
        db
          .select({ id: notifications.id })
          .from(notifications)
          .where(
            and(recipient, eq(notifications.kind, row.kind), eq(notifications.title, row.title)),
          )
          .limit(1),
      );

      if (existing) {
        skipped += 1;
        continue;
      }
      await withRetry(() => db.insert(notifications).values(row));
      created += 1;
    }

    const label = describeUser(admin);
    console.log(
      `notifications: created ${created}, already present ${skipped} (recipient ${label})`,
    );
    if (created === 0 && skipped === rows.length) {
      console.log("Nothing to do — re-run with --reset to restore the unread badge.");
    }
  } finally {
    await db.$client.end();
  }
}

function describeUser(user) {
  return `${user.email} [${user.role}]`;
}

main().catch((err) => {
  console.error(`Seed failed: ${err.message}`);
  console.error("Is the database up and migrated?  npm run db:up  &&  npm run db:migrate");
  process.exitCode = 1;
});

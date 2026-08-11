/**
 * seed-demo-events.mjs — OPT-IN demo analytics data (Task B2) so the
 * /admin/analytics dashboard and the homepage "Most downloaded" rail present
 * well before real usage accumulates.
 *
 *   node scripts/seed-demo-events.mjs --demo
 *
 * Without --demo the script explains itself and exits — it never writes by
 * default. What it seeds (ALL clearly marked as demo data):
 *
 *   - ~120 download_events spread over the last 30 days across REAL asset
 *     ids, zipf-weighted so a handful of assets dominate (like real usage).
 *     Every seeded row's reason_text starts with "[demo]" — re-running first
 *     deletes rows matching that marker, so the script is idempotent and
 *     `--demo` runs never stack.
 *   - A few demo users (demo-*@kps.local) so the "Active users" tile is
 *     non-zero; upserted on email, role viewer/contributor.
 *   - shares.view_count set to a deterministic per-token value (5–90) so the
 *     share-links table and "Share opens" tile have numbers. Skipped with a
 *     notice when no shares exist yet.
 *
 * Deterministic PRNG (fixed seed) → same plausible pattern every run.
 * Single-connection PGlite contract: one createDb() client, closed cleanly.
 */

import crypto from "node:crypto";

import { eq, inArray, like, sql } from "drizzle-orm";
import { createDb, assets, downloadEvents, shares, users } from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";

loadEnv();

/* ------------------------------- opt-in gate ------------------------------ */

if (!process.argv.includes("--demo")) {
  console.log(
    [
      "seed-demo-events.mjs — DEMO analytics data for the local portal.",
      "",
      "This writes ~120 fake download_events (marked \"[demo]\" in reason_text),",
      "a few demo-*@kps.local users, and demo share view counts, so the",
      "/admin/analytics dashboard presents well. It is OPT-IN by design.",
      "",
      "Re-run with the flag to proceed:  node scripts/seed-demo-events.mjs --demo",
    ].join("\n"),
  );
  process.exit(0);
}

/* --------------------------- deterministic PRNG --------------------------- */

/** mulberry32 — tiny deterministic PRNG; fixed seed = stable demo data. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(0x6b7073); // "kps"

function pickWeighted(entries, r) {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let x = r * total;
  for (const [value, weight] of entries) {
    x -= weight;
    if (x <= 0) return value;
  }
  return entries[entries.length - 1][0];
}

/* ------------------------------ demo content ------------------------------ */

const DEMO_USERS = [
  { email: "demo-robert@kps.local", displayName: "Robert Mitchell (demo)", role: "admin" },
  { email: "demo-amira@kps.local", displayName: "Amira Hassan (demo)", role: "contributor" },
  { email: "demo-james@kps.local", displayName: "James Carter (demo)", role: "viewer" },
  { email: "demo-lina@kps.local", displayName: "Lina Haddad (demo)", role: "viewer" },
  { email: "demo-omar@kps.local", displayName: "Omar Farouk (demo)", role: "contributor" },
];

/** reason_category → [weight, plausible free-text variants]. */
const REASONS = [
  ["tender", 0.32, [
    "Adidas tender submission",
    "Dubai Municipality bid pack",
    "BlackRock fit-out proposal",
    "Prequalification document",
  ]],
  ["marketing", 0.26, [
    "LinkedIn post",
    "Q3 case study",
    "Instagram carousel",
    "Website project page",
  ]],
  ["client", 0.22, [
    "Client requested final photography",
    "Handover pack for client",
    "Client presentation",
  ]],
  ["other", 0.08, ["Internal review", "Archive copy", ""]],
  ["direct_url", 0.12, [""]],
];

const VARIANTS = [
  ["original", 0.78],
  ["large", 0.12],
  ["zip:original", 0.1],
];

const TARGET_EVENTS = 120;
const WINDOW_DAYS = 30;
const POPULAR_POOL = 15;

/* --------------------------------- main ----------------------------------- */

async function main() {
  const db = createDb(); // DB_POOL_MAX=1 contract governs pool size locally

  try {
    const assetRows = await db
      .select({ id: assets.id, title: assets.title })
      .from(assets)
      .where(eq(assets.status, "active"));
    if (assetRows.length === 0) {
      console.error("No active assets — run `npm run ingest` first.");
      process.exitCode = 1;
      return;
    }

    console.log("=== DEMO SEEDING (seed-demo-events.mjs --demo) ===");
    console.log("All download_events written here carry a \"[demo]\" reason_text marker.");

    /* ---- demo users (upsert on email) ----------------------------------- */
    await db
      .insert(users)
      .values(DEMO_USERS)
      .onConflictDoNothing({ target: users.email });
    const demoUserRows = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.email, DEMO_USERS.map((u) => u.email)));
    console.log(`demo users: ${demoUserRows.length} present (upserted on email)`);

    /* ---- wipe previous demo events (idempotency) ------------------------- */
    const removed = await db
      .delete(downloadEvents)
      .where(like(downloadEvents.reasonText, "[demo]%"))
      .returning({ id: downloadEvents.id });
    if (removed.length > 0) {
      console.log(`removed ${removed.length} download_events from a previous --demo run`);
    }

    /* ---- pick "popular" assets, zipf-weighted --------------------------- */
    // Deterministic popularity ordering: hash the asset id so the same DB
    // always elects the same populars, independent of insertion order.
    const ranked = assetRows
      .map((a) => ({
        ...a,
        h: crypto.createHash("md5").update(a.id).digest().readUInt32BE(0),
      }))
      .sort((a, b) => a.h - b.h)
      .slice(0, Math.min(POPULAR_POOL, assetRows.length));
    const assetWeights = ranked.map((a, i) => [a, 1 / (i + 1)]);

    /* ---- generate ~120 events over the window ---------------------------- */
    const now = Date.now();
    const values = [];
    for (let i = 0; i < TARGET_EVENTS; i++) {
      const asset = pickWeighted(assetWeights, rand());

      // Day: mild recency bias (recent days a touch busier), quiet weekends.
      let dayOffset;
      do {
        dayOffset = Math.floor(rand() ** 1.3 * WINDOW_DAYS);
        const day = new Date(now - dayOffset * 86_400_000).getUTCDay();
        // 0 = Sunday, 6 = Saturday — UAE weekend; keep ~1 in 4 of those picks.
        if ((day === 0 || day === 6) && rand() < 0.75) continue;
        break;
      } while (true);
      const hour = 8 + Math.floor(rand() * 10); // 08:00–18:00 office hours
      const minute = Math.floor(rand() * 60);
      const createdAt = new Date(now - dayOffset * 86_400_000);
      createdAt.setUTCHours(hour, minute, Math.floor(rand() * 60), 0);

      const [category, , texts] = REASONS[
        pickWeighted(REASONS.map((r, idx) => [idx, r[1]]), rand())
      ];
      const text = texts[Math.floor(rand() * texts.length)];
      const variant = pickWeighted(VARIANTS, rand());

      // ~10% anonymous-ish rows (user unresolved), rest spread over demo users.
      const user =
        rand() < 0.1
          ? null
          : demoUserRows[Math.floor(rand() * demoUserRows.length)];

      values.push({
        assetId: asset.id,
        userId: user?.id ?? null,
        shareId: null,
        variant,
        reasonCategory: category,
        reasonText: text === "" ? "[demo]" : `[demo] ${text}`,
        createdAt,
      });
    }

    const inserted = await db
      .insert(downloadEvents)
      .values(values)
      .returning({ id: downloadEvents.id });
    console.log(
      `download_events: ${inserted.length} demo rows over the last ${WINDOW_DAYS} days ` +
        `across ${new Set(values.map((v) => v.assetId)).size} assets`,
    );

    /* ---- share view counts (deterministic per token) --------------------- */
    const shareRows = await db
      .select({ id: shares.id, token: shares.token, viewCount: shares.viewCount })
      .from(shares);
    if (shareRows.length === 0) {
      console.log("shares: none exist yet — share-links table stays empty (publish a collection first)");
    } else {
      let updated = 0;
      for (const share of shareRows) {
        const h = crypto.createHash("md5").update(share.token).digest().readUInt32BE(0);
        const views = 5 + (h % 86); // 5–90, stable per token
        if (share.viewCount !== views) {
          await db
            .update(shares)
            .set({ viewCount: views })
            .where(eq(shares.id, share.id));
          updated++;
        }
      }
      const [{ total }] = await db
        .select({ total: sql`coalesce(sum(${shares.viewCount}), 0)` })
        .from(shares);
      console.log(
        `shares: ${updated}/${shareRows.length} view_count(s) set (demo values, 5–90); ` +
          `total share opens now ${total}`,
      );
    }

    console.log("=== DEMO SEEDING DONE — this is fake usage data, not real audit history ===");
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Demo event seed failed: ${err.message}`);
  console.error(
    "Is the database up, migrated and seeded?  npm run db:up && npm run db:migrate && npm run seed && npm run ingest",
  );
  process.exitCode = 1;
});

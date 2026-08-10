/**
 * dev-smoke.mjs — end-to-end smoke test for the PUBLIC /c/{token} share flow
 * plus the auth boundary, against a RUNNING dev server (default
 * http://localhost:3010 — override with SMOKE_BASE_URL).
 *
 * What it does:
 *   1. Seeds (idempotently, straight through Drizzle) a "Smoke Share
 *      Collection" owned by the dev admin, with 3 active assets that have
 *      thumb renditions, plus a live published share row.
 *   2. Closes its DB connection (the local PGlite server serves ONE client
 *      at a time — holding it would starve the dev server).
 *   3. Anonymous fetches (no cookies), printing PASS/FAIL per assertion:
 *        - GET /c/{token}                        → 200 + collection title
 *        - GET {thumb url found in the page}     → 200 + image content-type
 *        - GET /media                            → 3xx to /api/auth/signin
 *        - GET /api/files/originals/{id}/{name}  → 401/403 (never bytes)
 *
 * Usage:  node scripts/dev-smoke.mjs        (dev server must be running)
 * Exit code 0 = all PASS, 1 = any FAIL.
 */

import { randomBytes } from "node:crypto";

import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import {
  assetRenditions,
  assets,
  collectionAssets,
  collections,
  createDb,
  shares,
  users,
} from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";

loadEnv();

const BASE = process.env.SMOKE_BASE_URL ?? "http://localhost:3010";
const COLLECTION_NAME = "Smoke Share Collection";
const DEV_ADMIN_EMAIL = process.env.DEV_ADMIN_EMAIL ?? "dev-admin@kpsworld.com";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
function mintToken(length = 32) {
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248) {
        out += BASE62[byte % 62];
        if (out.length === length) break;
      }
    }
  }
  return out;
}

/**
 * Retry loop — the single PGlite connection is contended while dev servers
 * run; each attempt re-dials, and the web side releases after 300ms idle.
 */
async function withRetry(run, attempts = 6) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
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

let failures = 0;
function check(label, ok, detail = "") {
  const status = ok ? "PASS" : "FAIL";
  if (!ok) failures += 1;
  console.log(`${status}  ${label}${detail ? ` — ${detail}` : ""}`);
}

/* ------------------------------------------------------------------------- */
/*  1. Fixture: collection + 3 assets + published share (idempotent)         */
/* ------------------------------------------------------------------------- */

async function seedFixture() {
  const db = createDb({ max: 1 });
  try {
    return await withRetry(async () => {
      const [owner] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, DEV_ADMIN_EMAIL))
        .limit(1);
      const ownerId =
        owner?.id ??
        (await db.select({ id: users.id }).from(users).limit(1))[0]?.id;
      if (!ownerId) throw new Error("No users row found — run `npm run seed` first.");

      // 3 active assets that have thumb renditions (so the share page shows images).
      const withThumbs = await db
        .select({
          id: assets.id,
          title: assets.title,
          originalFilename: assets.originalFilename,
        })
        .from(assets)
        .innerJoin(
          assetRenditions,
          and(eq(assetRenditions.assetId, assets.id), eq(assetRenditions.kind, "thumb")),
        )
        .where(eq(assets.status, "active"))
        .orderBy(asc(assets.uploadedAt))
        .limit(3);
      if (withThumbs.length < 3) {
        throw new Error(`Need 3 active assets with thumbs, found ${withThumbs.length}.`);
      }

      let [collection] = await db
        .select({ id: collections.id })
        .from(collections)
        .where(eq(collections.name, COLLECTION_NAME))
        .limit(1);
      if (!collection) {
        [collection] = await db
          .insert(collections)
          .values({ name: COLLECTION_NAME, ownerId, isPublished: true })
          .returning({ id: collections.id });
      } else {
        await db
          .update(collections)
          .set({ isPublished: true, updatedAt: new Date() })
          .where(eq(collections.id, collection.id));
      }

      // Reset membership to exactly these 3.
      await db
        .delete(collectionAssets)
        .where(eq(collectionAssets.collectionId, collection.id));
      await db.insert(collectionAssets).values(
        withThumbs.map((a, i) => ({
          collectionId: collection.id,
          assetId: a.id,
          position: i + 1,
        })),
      );

      let [share] = await db
        .select({ token: shares.token })
        .from(shares)
        .where(
          and(
            eq(shares.collectionId, collection.id),
            eq(shares.kind, "collection"),
            isNull(shares.revokedAt),
          ),
        )
        .limit(1);
      if (!share) {
        [share] = await db
          .insert(shares)
          .values({
            token: mintToken(),
            kind: "collection",
            collectionId: collection.id,
            createdBy: ownerId,
          })
          .returning({ token: shares.token });
      }

      return {
        token: share.token,
        collectionId: collection.id,
        assets: withThumbs,
      };
    });
  } finally {
    // Release the single PGlite connection BEFORE hitting the dev server.
    await db.$client.end();
  }
}

/* ------------------------------------------------------------------------- */
/*  2. Anonymous HTTP assertions                                             */
/* ------------------------------------------------------------------------- */

async function main() {
  console.log(`dev-smoke against ${BASE}`);
  const fixture = await seedFixture();
  console.log(
    `fixture: collection ${fixture.collectionId} · share /c/${fixture.token} · ` +
      `${fixture.assets.length} assets`,
  );

  // -- /c/{token} share page (anonymous) ----------------------------------
  const pageRes = await fetch(`${BASE}/c/${fixture.token}`, { redirect: "manual" });
  const pageBody = pageRes.status === 200 ? await pageRes.text() : "";
  check("share page /c/{token} returns 200", pageRes.status === 200, `got ${pageRes.status}`);
  check(
    "share page contains the collection title",
    pageBody.includes(COLLECTION_NAME),
    pageBody ? "" : "(no body)",
  );

  const thumbMatch = pageBody.match(
    new RegExp(`/api/public/c/${fixture.token}/thumb/[0-9a-f-]{36}`),
  );
  check("share page references a token-scoped thumb URL", thumbMatch !== null);
  if (thumbMatch) {
    const thumbRes = await fetch(`${BASE}${thumbMatch[0]}`, { redirect: "manual" });
    const contentType = thumbRes.headers.get("content-type") ?? "";
    check(
      "thumb URL serves anonymously (200, image/*)",
      thumbRes.status === 200 && contentType.startsWith("image/"),
      `got ${thumbRes.status} ${contentType}`,
    );
  }

  // -- gated portal redirects anonymously ---------------------------------
  const mediaRes = await fetch(`${BASE}/media`, { redirect: "manual" });
  const location = mediaRes.headers.get("location") ?? "";
  check(
    "/media without cookies redirects to sign-in",
    [302, 303, 307, 308].includes(mediaRes.status) && location.includes("/api/auth/signin"),
    `got ${mediaRes.status} → ${location || "(no location)"}`,
  );

  // -- originals are never anonymous --------------------------------------
  const asset = fixture.assets[0];
  const originalUrl =
    `${BASE}/api/files/originals/${asset.id}/` +
    encodeURIComponent(asset.originalFilename);
  const origRes = await fetch(originalUrl, { redirect: "manual" });
  check(
    "original file URL is blocked anonymously (401/403/redirect)",
    origRes.status === 401 || origRes.status === 403 || [302, 303, 307, 308].includes(origRes.status),
    `got ${origRes.status}`,
  );

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  // exitCode (not process.exit) — hard-exiting can race the just-closed pg
  // socket handle on Windows (libuv UV_HANDLE_CLOSING assertion).
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error("dev-smoke crashed:", err);
  process.exitCode = 1;
});

/**
 * backfill-colors.mjs — dominant colours + colour buckets for image assets
 * (Task A1: the Color facet's data source).
 *
 * For every image/* asset that is missing dominant_colors OR missing
 * custom->'colorBuckets':
 *   1. decode the stored original with sharp, downscaled to <=64px;
 *   2. dominant colour from sharp .stats() + a small median-cut over the raw
 *      pixels for the top-4 palette entries (population order);
 *   3. write the hex array to assets.dominant_colors AND the classified
 *      bucket keys to assets.custom->'colorBuckets' (merged into custom —
 *      other custom keys survive).
 *
 * The bucket classifier is the SAME code the web app uses:
 * apps/web/src/lib/assets/color-buckets.ts, imported directly via Node's
 * native TypeScript type stripping (Node >= 23.6; this repo pins Node >= 20
 * but dev runs 24). The query side (lib/assets/queries.ts) only ever reads
 * custom->'colorBuckets' with jsonb `?` — no hue math in SQL.
 *
 * Idempotent: assets that already carry both fields are skipped, so a
 * second run is a no-op. Re-run after every `npm run ingest` — ingest itself
 * was deliberately left untouched (its dominant-colour block writes one hex
 * and no buckets; this script upgrades those rows on its next run).
 * Use --force to recompute everything.
 *
 * Usage:  node scripts/backfill-colors.mjs [--force]
 * Requires: DB up (npm run db:up), migrated, assets ingested.
 */

import fs from "node:fs/promises";
import { parseArgs } from "node:util";

import sharp from "sharp";
import { and, eq, isNull, like, or, sql } from "drizzle-orm";
import { createDb, assets } from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";
import { pathForKey } from "./lib/storage.mjs";
import { bucketsForHexes } from "../apps/web/src/lib/assets/color-buckets.ts";

loadEnv();

const PALETTE_SIZE = 4; // median-cut boxes
const RESIZE_EDGE = 64; // decode budget: everything happens on a <=64px copy

/* ----------------------------- median cut -------------------------------- */

const toHex = (v) =>
  Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
const rgbToHex = ([r, g, b]) => `#${toHex(r)}${toHex(g)}${toHex(b)}`;

/**
 * Classic median-cut quantizer over an array of [r,g,b] pixels: repeatedly
 * split the box with the widest channel range at that channel's median until
 * `count` boxes exist, then average each box. Returns hex strings ordered by
 * box population (most-covering colour first).
 */
function medianCutPalette(pixels, count) {
  if (pixels.length === 0) return [];
  const boxes = [pixels];

  while (boxes.length < count) {
    // Pick the splittable box with the largest single-channel range.
    let bestBox = -1;
    let bestRange = 0;
    let bestChannel = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length < 2) continue;
      for (let ch = 0; ch < 3; ch++) {
        let min = 255;
        let max = 0;
        for (const px of box) {
          if (px[ch] < min) min = px[ch];
          if (px[ch] > max) max = px[ch];
        }
        const range = max - min;
        if (range > bestRange) {
          bestRange = range;
          bestBox = i;
          bestChannel = ch;
        }
      }
    }
    if (bestBox === -1 || bestRange === 0) break; // nothing left to split

    const box = boxes[bestBox];
    box.sort((a, b) => a[bestChannel] - b[bestChannel]);
    const mid = Math.floor(box.length / 2);
    boxes.splice(bestBox, 1, box.slice(0, mid), box.slice(mid));
  }

  return boxes
    .filter((box) => box.length > 0)
    .sort((a, b) => b.length - a.length)
    .map((box) => {
      let r = 0;
      let g = 0;
      let b = 0;
      for (const px of box) {
        r += px[0];
        g += px[1];
        b += px[2];
      }
      return rgbToHex([r / box.length, g / box.length, b / box.length]);
    });
}

/* ----------------------------- extraction -------------------------------- */

/** Dominant hex (sharp stats) + median-cut top-4, deduped, dominant first. */
async function extractColors(filePath) {
  const base = sharp(filePath, { failOn: "truncated" }).rotate();

  const { dominant } = await base.clone().stats();
  const dominantHex = rgbToHex([dominant.r, dominant.g, dominant.b]);

  const { data, info } = await base
    .clone()
    .resize(RESIZE_EDGE, RESIZE_EDGE, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = [];
  for (let i = 0; i + info.channels <= data.length; i += info.channels) {
    pixels.push([data[i], data[i + 1], data[i + 2]]);
  }

  const hexes = [dominantHex];
  for (const hex of medianCutPalette(pixels, PALETTE_SIZE)) {
    if (!hexes.includes(hex)) hexes.push(hex);
  }
  return hexes;
}

/* ------------------------------- main ------------------------------------ */

async function main() {
  const { values } = parseArgs({ options: { force: { type: "boolean" } } });
  const force = values.force === true;

  const db = createDb(); // DB_POOL_MAX=1 contract governs pool size locally

  try {
    const missing = or(
      isNull(assets.dominantColors),
      sql`not (coalesce(${assets.custom}, '{}'::jsonb) ? 'colorBuckets')`,
    );
    const rows = await db
      .select({
        id: assets.id,
        title: assets.title,
        originalKey: assets.originalKey,
      })
      .from(assets)
      .where(force ? like(assets.mime, "image/%") : and(like(assets.mime, "image/%"), missing));

    if (rows.length === 0) {
      console.log("Nothing to do — every image asset already has colors + buckets.");
      return;
    }

    let updated = 0;
    let noFile = 0;
    let failed = 0;
    const bucketHistogram = new Map();

    for (const row of rows) {
      const filePath = pathForKey(row.originalKey);
      try {
        await fs.access(filePath);
      } catch {
        noFile++;
        console.warn(`no-file ${row.title} (${row.originalKey})`);
        continue;
      }

      try {
        const hexes = await extractColors(filePath);
        const buckets = bucketsForHexes(hexes);

        await db
          .update(assets)
          .set({
            dominantColors: hexes,
            // Merge, don't replace: other custom keys must survive.
            custom: sql`coalesce(${assets.custom}, '{}'::jsonb) || ${JSON.stringify({
              colorBuckets: buckets,
            })}::jsonb`,
            updatedAt: new Date(),
          })
          .where(eq(assets.id, row.id));

        updated++;
        for (const bucket of buckets) {
          bucketHistogram.set(bucket, (bucketHistogram.get(bucket) ?? 0) + 1);
        }
        console.log(`color  ${row.title} → ${hexes.join(" ")} → [${buckets.join(", ")}]`);
      } catch (err) {
        failed++;
        console.error(`FAIL   ${row.title}: ${err.message}`);
      }
    }

    const histogram = [...bucketHistogram.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k}:${n}`)
      .join(" ");
    console.log(
      `Done: ${updated} updated, ${noFile} missing file(s), ${failed} failed, ` +
        `${rows.length} candidate(s). Bucket spread: ${histogram || "—"}`,
    );
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Backfill failed: ${err.message}`);
  console.error("Is the database up and migrated?  npm run db:up  &&  npm run db:migrate");
  process.exitCode = 1;
});

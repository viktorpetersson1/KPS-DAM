/**
 * backfill-previews.mjs — give every non-image asset a REAL preview.
 *
 * Closes Bynder-parity GAP 1 on the local build. Until now only images went
 * through sharp; PDF/PPTX/AI/INDD/MP4 assets were ingested with a "format
 * badge" placeholder thumb (scripts/ingest-manifest.mjs) and left at
 * derive_status='pending' for a Docker worker that cannot run on this box.
 * This script runs the dependency-free engine in
 * apps/web/src/lib/previews/index.ts (mupdf WASM · yauzl · ag-psd ·
 * ffmpeg-static/ffprobe-static — no Docker, no system binaries) and persists
 * the result.
 *
 * Per asset:
 *   1. stream the original out of @kps-dam/core/storage into a temp file that
 *      KEEPS its extension (preview dispatch is extension-aware);
 *   2. generatePreviews() → rendition buffers + an `assets` patch;
 *   3. storage.put() each rendition at derivatives/{assetId}/{kind}.{ext} and
 *      UPSERT the asset_renditions row (unique on asset_id+kind, so a re-run
 *      overwrites rather than duplicates — this replaces the badge
 *      placeholders in place);
 *   4. patch assets.width/height/pages/duration_seconds (+ dominant_colors and
 *      custom->colorBuckets when the row had none, so non-image assets finally
 *      show up in the Color facet) and set derive_status:
 *        done   — at least one rendition was produced
 *        none   — the format genuinely has no preview (see `reason`)
 *        failed — the pipeline broke; the message lands in derive_error
 *
 * IDEMPOTENT. Default selection = every asset that is not already
 * derive_status='done' WITH a thumb rendition, so a second run only revisits
 * the legitimately-'none' rows (cheap: a zip directory read or a marker scan)
 * and reaches the same verdict. `--all` reprocesses everything.
 *
 * Usage:
 *   node scripts/backfill-previews.mjs [--all] [--only <substring>]
 *                                      [--limit N] [--dry-run]
 *
 *   --all      also reprocess assets that already have a thumb + 'done'
 *   --only     case-insensitive substring match on title/filename
 *   --limit    stop after N assets (smoke-testing a big bank)
 *   --dry-run  compute everything, write nothing (no storage, no DB)
 *
 * Requires: npm run db:up && npm run db:migrate  (and originals in storage).
 */

import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

import { and, eq, or, sql } from "drizzle-orm";
import { createDb, assetRenditions, assets } from "@kps-dam/core/db";
import { getStorage, renditionKey } from "@kps-dam/core/storage";

import { loadEnv } from "./lib/env.mjs";
// Same TypeScript-via-Node type-stripping trick scripts/backfill-colors.mjs
// already uses (Node >= 23.6): one implementation shared by the web app and
// this script, never a copy.
import { generatePreviews } from "../apps/web/src/lib/previews/index.ts";
import { bucketsForHexes } from "../apps/web/src/lib/assets/color-buckets.ts";

loadEnv();

/* ----------------------------- helpers ----------------------------------- */

/** Bytes → "12.3 MB" for the console report. */
function human(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[i]}`;
}

/**
 * Copy an original out of the storage driver into a scratch file that keeps
 * the original extension. Going through the driver (rather than reading
 * STORAGE_ROOT directly) is what keeps this script working unchanged once the
 * S3/Blob driver lands.
 */
async function materialise(storage, key, filename, dir) {
  const ext = path.extname(filename) || path.extname(key);
  const dest = path.join(dir, `original${ext}`);
  const { stream, bytes } = await storage.getStream(key);
  await pipeline(stream, createWriteStream(dest));
  return { dest, bytes };
}

/* ------------------------------- main ------------------------------------ */

async function main() {
  const { values } = parseArgs({
    options: {
      all: { type: "boolean" },
      only: { type: "string" },
      limit: { type: "string" },
      "dry-run": { type: "boolean" },
    },
  });
  const reprocessAll = values.all === true;
  const dryRun = values["dry-run"] === true;
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    console.error(`--limit must be a positive integer, got "${values.limit}"`);
    process.exit(2);
  }

  const db = createDb({ max: 1 }); // PGlite over TCP is single-connection
  const storage = getStorage();
  const workRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kps-dam-backfill-"));

  try {
    /* ---- selection ---------------------------------------------------- */
    const missingThumb = sql`not exists (select 1 from ${assetRenditions} r where r.asset_id = ${assets.id} and r.kind = 'thumb')`;
    const needsWork = or(sql`${assets.deriveStatus} <> 'done'`, missingThumb);
    const nameFilter =
      values.only === undefined
        ? undefined
        : (() => {
            const pattern = `%${values.only.toLowerCase()}%`;
            return sql`(lower(${assets.title}) like ${pattern} or lower(${assets.originalFilename}) like ${pattern})`;
          })();

    const where = reprocessAll
      ? nameFilter
      : nameFilter
        ? and(needsWork, nameFilter)
        : needsWork;

    let rows = await db
      .select({
        id: assets.id,
        title: assets.title,
        mime: assets.mime,
        originalFilename: assets.originalFilename,
        originalKey: assets.originalKey,
        deriveStatus: assets.deriveStatus,
        dominantColors: assets.dominantColors,
      })
      .from(assets)
      .where(where)
      .orderBy(assets.uploadedAt);

    if (limit !== undefined) rows = rows.slice(0, limit);

    if (rows.length === 0) {
      console.log("Nothing to do — every asset already has a thumb and derive_status='done'.");
      return;
    }

    console.log(
      `${rows.length} asset(s) to process${dryRun ? " (DRY RUN — nothing will be written)" : ""}\n`,
    );

    const summary = { done: 0, none: 0, failed: 0, missing: 0 };
    const report = [];

    for (const row of rows) {
      const workDir = path.join(workRoot, row.id);
      await fs.mkdir(workDir, { recursive: true });
      const started = Date.now();

      try {
        /* ---- 1. original → scratch file ------------------------------- */
        let source;
        try {
          source = await materialise(storage, row.originalKey, row.originalFilename, workDir);
        } catch (err) {
          summary.missing++;
          report.push({ title: row.title, verdict: "no-original", detail: row.originalKey });
          console.warn(`no-file  ${row.title} — ${err.message}`);
          continue;
        }

        /* ---- 2. previews ---------------------------------------------- */
        const result = await generatePreviews(source.dest, row.mime, row.id);
        const elapsed = Date.now() - started;

        /* ---- 3. persist renditions ------------------------------------ */
        const renditionRows = [];
        for (const rendition of result.renditions) {
          const key = renditionKey(row.id, rendition.kind, rendition.ext);
          if (!dryRun) {
            await storage.put(key, rendition.buffer, { contentType: rendition.mime });
          }
          renditionRows.push({
            assetId: row.id,
            kind: rendition.kind,
            s3Key: key,
            mime: rendition.mime,
            bytes: rendition.buffer.length,
            width: rendition.width,
            height: rendition.height,
          });
        }

        /* ---- 4. patch the assets row ---------------------------------- */
        const patch = result.patch;
        const update = {
          deriveStatus: result.renditions.length > 0 ? "done" : "none",
          deriveError: result.renditions.length > 0 ? null : (result.reason ?? null),
          updatedAt: new Date(),
        };
        if (patch.width !== undefined) update.width = patch.width;
        if (patch.height !== undefined) update.height = patch.height;
        if (patch.pages !== undefined) update.pages = patch.pages;
        if (patch.durationS !== undefined) update.durationSeconds = patch.durationS;

        // Colours: never overwrite what scripts/backfill-colors.mjs computed
        // (its median-cut palette is better) — only fill an empty column.
        const wantsColors =
          patch.dominantColors !== undefined &&
          patch.dominantColors.length > 0 &&
          (row.dominantColors === null || row.dominantColors.length === 0);
        if (wantsColors) {
          update.dominantColors = patch.dominantColors;
          // Merge into custom (never replace): the Color facet reads
          // custom->'colorBuckets', and other custom keys must survive.
          update.custom = sql`coalesce(${assets.custom}, '{}'::jsonb) || ${JSON.stringify({
            colorBuckets: bucketsForHexes(patch.dominantColors),
          })}::jsonb`;
        }

        if (!dryRun) {
          await db.transaction(async (tx) => {
            if (renditionRows.length > 0) {
              await tx
                .insert(assetRenditions)
                .values(renditionRows)
                .onConflictDoUpdate({
                  target: [assetRenditions.assetId, assetRenditions.kind],
                  set: {
                    s3Key: sql`excluded.s3_key`,
                    mime: sql`excluded.mime`,
                    bytes: sql`excluded.bytes`,
                    width: sql`excluded.width`,
                    height: sql`excluded.height`,
                  },
                });
            }
            await tx.update(assets).set(update).where(eq(assets.id, row.id));
          });
        }

        /* ---- 5. report ------------------------------------------------- */
        if (result.renditions.length > 0) {
          summary.done++;
          const kinds = result.renditions
            .map((r) => `${r.kind}${r.width ? ` ${r.width}×${r.height}` : ""}`)
            .join(", ");
          report.push({
            title: row.title,
            verdict: "done",
            detail: `${result.handler} · ${kinds}`,
          });
          console.log(
            `done     ${row.title}\n` +
              `         ${result.handler} · ${human(source.bytes ?? 0)} original · ${elapsed}ms\n` +
              `         ${result.renditions
                .map((r) => `${r.kind}=${human(r.buffer.length)}${r.width ? ` (${r.width}×${r.height})` : ""}`)
                .join("  ")}\n` +
              `         patch ${JSON.stringify(patch)}`,
          );
        } else {
          summary.none++;
          report.push({ title: row.title, verdict: "none", detail: result.reason ?? "" });
          console.log(
            `none     ${row.title}\n         ${result.handler} · ${result.reason}` +
              (Object.keys(patch).length > 0 ? `\n         patch ${JSON.stringify(patch)}` : ""),
          );
        }
      } catch (err) {
        summary.failed++;
        const message = err instanceof Error ? err.message : String(err);
        report.push({ title: row.title, verdict: "failed", detail: message });
        console.error(`FAIL     ${row.title}: ${message}`);
        if (!dryRun) {
          await db
            .update(assets)
            .set({ deriveStatus: "failed", deriveError: message.slice(0, 2000), updatedAt: new Date() })
            .where(eq(assets.id, row.id));
        }
      } finally {
        await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    console.log(
      `\n${summary.done} previewed · ${summary.none} legitimately none · ` +
        `${summary.failed} failed · ${summary.missing} original missing`,
    );
    for (const r of report.filter((r) => r.verdict !== "done")) {
      console.log(`  ${r.verdict.padEnd(11)} ${r.title} — ${r.detail}`);
    }
    if (summary.failed > 0) process.exitCode = 1;
  } finally {
    await fs.rm(workRoot, { recursive: true, force: true }).catch(() => {});
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`backfill-previews failed: ${err.message}`);
  console.error("Is the database up and migrated?  npm run db:up && npm run db:migrate");
  process.exitCode = 1;
});

/**
 * ai-embed.mjs — CLIP image embeddings for every image asset (Task B1 AI
 * search; PLAN.md Part 5 Phase 4 "pgvector + CLIP embeddings (local, no API
 * cost)").
 *
 * For each image/* asset that has a `preview` rendition (1200px WebP — the
 * best quality/decode-cost tradeoff we store) and no row in asset_embeddings:
 *   1. load the preview from local storage;
 *   2. encode with CLIP ViT-B/32 (Xenova/clip-vit-base-patch32, quantized
 *      ONNX via @xenova/transformers — runs fully locally, ~90MB download on
 *      first use);
 *   3. L2-normalize the 512-d image embedding and upsert it into
 *      asset_embeddings (model 'clip-vit-b32').
 *
 * The query side (apps/web/src/lib/assets/semantic.ts) encodes search text
 * with the SAME model's text tower; cosine distance (`embedding <=> $vec`)
 * ranks assets. Normalized vectors mean cosine distance == 1 - dot product.
 *
 * Model cache: ./data/models (env override AI_MODEL_DIR) — after the first
 * run the script works fully offline.
 *
 * Idempotent/resumable: assets already embedded with the current model are
 * skipped, and each embedding commits as it is produced, so Ctrl-C mid-run
 * loses nothing. --force re-embeds everything (model upgrades).
 *
 * Usage:    node scripts/ai-embed.mjs [--force] [--batch 8]
 * Requires: DB up (npm run db:up), migrated (0001 asset_embeddings),
 *           assets ingested with preview renditions.
 */

import path from "node:path";
import fs from "node:fs/promises";
import { parseArgs } from "node:util";

import { and, eq, isNull, like, sql } from "drizzle-orm";
import { createDb, assets, assetRenditions, assetEmbeddings } from "@kps-dam/core/db";

import { loadEnv, REPO_ROOT } from "./lib/env.mjs";
import { pathForKey } from "./lib/storage.mjs";

loadEnv();

/** Recorded in asset_embeddings.model — bump when the encoder changes. */
const MODEL_TAG = "clip-vit-b32";
const MODEL_ID = "Xenova/clip-vit-base-patch32";
const DEFAULT_BATCH = 8;

/** In-place L2 normalization (Float32Array | number[]) → plain number[]. */
function l2Normalize(vec) {
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  return Array.from(vec, (v) => v / norm);
}

async function main() {
  const { values } = parseArgs({
    options: {
      force: { type: "boolean" },
      batch: { type: "string" },
    },
  });
  const force = values.force === true;
  const batchSize = Math.max(1, Number.parseInt(values.batch ?? "", 10) || DEFAULT_BATCH);

  // Model cache under the repo's data dir → offline after the first download.
  const { AutoProcessor, CLIPVisionModelWithProjection, RawImage, env: hfEnv } =
    await import("@xenova/transformers");
  hfEnv.cacheDir = process.env.AI_MODEL_DIR ?? path.join(REPO_ROOT, "data", "models");
  await fs.mkdir(hfEnv.cacheDir, { recursive: true });

  console.log(`Loading ${MODEL_ID} image encoder (cache: ${hfEnv.cacheDir}) …`);
  const t0 = Date.now();
  const [processor, visionModel] = await Promise.all([
    AutoProcessor.from_pretrained(MODEL_ID),
    CLIPVisionModelWithProjection.from_pretrained(MODEL_ID),
  ]);
  console.log(`Model ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const db = createDb(); // DB_POOL_MAX=1 contract governs pool size locally

  try {
    // Image assets with a preview rendition; skip ones already embedded with
    // the current model unless --force. (A model upgrade bumps MODEL_TAG and
    // naturally re-embeds because the model comparison stops matching.)
    const candidates = await db
      .select({
        id: assets.id,
        title: assets.title,
        previewKey: assetRenditions.s3Key,
      })
      .from(assets)
      .innerJoin(
        assetRenditions,
        and(eq(assetRenditions.assetId, assets.id), eq(assetRenditions.kind, "preview")),
      )
      .leftJoin(assetEmbeddings, eq(assetEmbeddings.assetId, assets.id))
      .where(
        and(
          like(assets.mime, "image/%"),
          eq(assets.status, "active"),
          ...(force
            ? []
            : [
                sql`(${isNull(assetEmbeddings.assetId)} or ${assetEmbeddings.model} <> ${MODEL_TAG})`,
              ]),
        ),
      );

    if (candidates.length === 0) {
      console.log("Nothing to do — every image asset is already embedded.");
      return;
    }
    console.log(`Embedding ${candidates.length} asset(s), batch size ${batchSize} …`);

    let embedded = 0;
    let noFile = 0;
    let failed = 0;
    const tRun = Date.now();

    for (let start = 0; start < candidates.length; start += batchSize) {
      const batch = candidates.slice(start, start + batchSize);

      // Load images; drop (and count) rows whose preview file is missing.
      const loaded = [];
      for (const row of batch) {
        const filePath = pathForKey(row.previewKey);
        try {
          const image = await RawImage.read(filePath);
          loaded.push({ row, image });
        } catch (err) {
          noFile++;
          console.warn(`no-file ${row.title} (${row.previewKey}): ${err.message}`);
        }
      }
      if (loaded.length === 0) continue;

      try {
        const inputs = await processor(loaded.map((l) => l.image));
        const { image_embeds } = await visionModel(inputs);
        const [, dim] = image_embeds.dims;

        for (let i = 0; i < loaded.length; i++) {
          const { row } = loaded[i];
          const embedding = l2Normalize(image_embeds.data.slice(i * dim, (i + 1) * dim));
          await db
            .insert(assetEmbeddings)
            .values({ assetId: row.id, embedding, model: MODEL_TAG })
            .onConflictDoUpdate({
              target: assetEmbeddings.assetId,
              set: { embedding, model: MODEL_TAG, createdAt: new Date() },
            });
          embedded++;
          console.log(`embed  ${row.title}`);
        }
      } catch (err) {
        failed += loaded.length;
        console.error(`FAIL   batch @${start}: ${err.message}`);
      }
    }

    const secs = ((Date.now() - tRun) / 1000).toFixed(1);
    console.log(
      `Done: ${embedded} embedded, ${noFile} missing file(s), ${failed} failed, ` +
        `${candidates.length} candidate(s) in ${secs}s (model ${MODEL_TAG}).`,
    );
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Embed run failed: ${err.message}`);
  console.error(
    "Is the database up and migrated?  npm run db:up  &&  npm run db:migrate\n" +
      "First run needs network access once to download the CLIP model (~90MB).",
  );
  process.exitCode = 1;
});

/**
 * Semantic (AI) search over asset_embeddings — Task B1 (PLAN.md Part 5
 * Phase 4, pulled forward to the local build).
 *
 * scripts/ai-embed.mjs stores one L2-normalized 512-d CLIP ViT-B/32 image
 * embedding per image asset (model tag 'clip-vit-b32'). This module encodes
 * the user's query with the SAME model's text tower — locally, via
 * @xenova/transformers (no API cost; the package is on Next's default
 * serverExternalPackages list so the ONNX native runtime is never bundled) —
 * and ranks assets by pgvector cosine distance (`embedding <=> $vec`).
 *
 * Cold start: the text encoder loads lazily into a module-level singleton on
 * the first smart search after boot — expect ~2–5s once (plus a one-time
 * ~90MB model download if scripts/ai-embed.mjs never ran on this machine;
 * cache dir ./data/models, override AI_MODEL_DIR). Subsequent queries are
 * tens of milliseconds.
 *
 * Failure policy: /media must NEVER 500 because of this feature. Missing
 * pgvector extension, missing asset_embeddings table, empty embedding set,
 * model-load failure (offline first run) — every path returns null and the
 * caller (app/media/page.tsx) falls back to ordinary full-text search.
 *
 * URL contract addition (parsed in page.tsx, toggled by SmartSearchToggle):
 * `smart=1` + `q` → semantic ranking replaces tsvector search. All other
 * facet filters keep working: semanticAssetPage intersects the ranked ids
 * with the same facet conditions the classic query applies.
 */

import { and, eq, gte, inArray, like, lt, or, sql, type SQL } from "drizzle-orm";

import { assetEmbeddings, assetSubtypes, assets, getDb, projects } from "@kps-dam/core/db";

import path from "node:path";

import { withDbRetry } from "../db";
import type { ColorBucketKey } from "./color-buckets";
import { extBadge } from "./format";
import { queryAssetPage, queryMatchingIds } from "./queries";
import {
  ADDED_WINDOW_DAYS,
  FILETYPE_TO_MIMES,
  PAGE_SIZE,
  SIZE_BAND_M_MAX_BYTES,
  SIZE_BAND_S_MAX_BYTES,
  type ExtendedAssetFilters,
} from "./search-params";
import type { AssetPage } from "./types";

/** Must match scripts/ai-embed.mjs MODEL_TAG — mismatched vectors never rank. */
const MODEL_TAG = "clip-vit-b32";
const MODEL_ID = "Xenova/clip-vit-base-patch32";

/**
 * Ranked-pool cap: a semantic query returns the top-N nearest images, not the
 * whole bank (12k at migration). Two URL pages' worth today; tune upward once
 * relevance on the full corpus is proven.
 */
const SEMANTIC_POOL = 120;

/**
 * Cosine-distance ceiling (1 - cosine similarity). CLIP text→image matches
 * land around 0.65–0.8; ≥0.9 is noise even for loose queries. Deliberately
 * permissive — ordering does the real work, this only trims degenerates.
 */
const MAX_DISTANCE = 0.9;

/**
 * Hybrid-mode tail limits. In the single merged search box the semantic half
 * only ADDS to keyword hits, so it must be conservative: a strict distance
 * ceiling plus a hard cap, or every query returns "45 assets" and the count
 * conveys nothing. Tuned on the local corpus — revisit on the full 12k bank.
 */
const HYBRID_MAX_DISTANCE = 0.78;
const HYBRID_TAIL = 24;

/* ------------------------------------------------------------------------- */
/*  Text encoder singleton                                                   */
/* ------------------------------------------------------------------------- */

type TextEncoder = (query: string) => Promise<number[]>;

let encoderPromise: Promise<TextEncoder> | null = null;

/** Lazy, once-per-process CLIP text tower. Rejection clears the cache so a
 *  transient failure (e.g. offline before first model download) can retry. */
function getTextEncoder(): Promise<TextEncoder> {
  encoderPromise ??= (async (): Promise<TextEncoder> => {
    const { AutoTokenizer, CLIPTextModelWithProjection, env: hfEnv } = await import(
      "@xenova/transformers"
    );
    // Same cache location as scripts/ai-embed.mjs (dev server runs from the
    // repo root — see the 3007/3010 run commands); offline after first run.
    hfEnv.cacheDir =
      process.env.AI_MODEL_DIR ?? path.resolve(process.cwd(), "data", "models");

    const [tokenizer, textModel] = await Promise.all([
      AutoTokenizer.from_pretrained(MODEL_ID),
      CLIPTextModelWithProjection.from_pretrained(MODEL_ID),
    ]);

    return async (query: string): Promise<number[]> => {
      const inputs = tokenizer([query], { padding: true, truncation: true });
      const { text_embeds } = await textModel(inputs);
      const raw = text_embeds.data as Float32Array;
      let sum = 0;
      for (const v of raw) sum += v * v;
      const norm = Math.sqrt(sum) || 1;
      return Array.from(raw, (v) => v / norm);
    };
  })();
  encoderPromise.catch(() => {
    encoderPromise = null;
  });
  return encoderPromise;
}

/* ------------------------------------------------------------------------- */
/*  Ranked ids                                                               */
/* ------------------------------------------------------------------------- */

/**
 * Embed `query` and return asset ids ranked by cosine distance (best first),
 * capped at `limit`. Returns null when semantic search is unavailable
 * (encoder failed, pgvector/table missing, no embeddings yet) — callers fall
 * back to classic search; /media never 500s on this path.
 */
export async function semanticSearch(
  query: string,
  limit = SEMANTIC_POOL,
  maxDistance = MAX_DISTANCE,
): Promise<string[] | null> {
  let vec: number[];
  try {
    vec = await (await getTextEncoder())(query);
  } catch (error) {
    console.warn("[semantic] text encoder unavailable:", error);
    return null;
  }

  // pgvector literal: '[0.1,0.2,…]'::vector — parameterized as text.
  const vecLiteral = `[${vec.join(",")}]`;

  try {
    const rows = await withDbRetry(() =>
      getDb()
        .select({
          assetId: assetEmbeddings.assetId,
          distance: sql<number>`${assetEmbeddings.embedding} <=> ${vecLiteral}::vector`
            .mapWith(Number)
            .as("distance"),
        })
        .from(assetEmbeddings)
        .where(eq(assetEmbeddings.model, MODEL_TAG))
        .orderBy(sql`distance`)
        .limit(limit),
    );
    const kept = rows.filter((r) => r.distance <= maxDistance).map((r) => r.assetId);
    return kept.length > 0 ? kept : rows.length > 0 ? [] : null;
  } catch (error) {
    // 42P01 undefined_table / 42704 undefined_object (vector type) etc. —
    // the schema simply isn't migrated here. Degrade, don't crash.
    console.warn("[semantic] vector query failed (extension/table missing?):", error);
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/*  Facet intersection (mirror of queries.ts dimCondition, minus `q`)        */
/* ------------------------------------------------------------------------- */

/**
 * The same facet WHERE conditions lib/assets/queries.ts applies, minus the
 * tsvector search (semantic ranking replaces it). Kept here as a deliberate
 * mirror — queries.ts does not export its internal builder, and the smart
 * branch must not change classic-search behavior. If a facet is added there,
 * add it here (grep marker: FACET-CONDITIONS-MIRROR).
 */
function facetConditions(f: ExtendedAssetFilters): SQL[] {
  const conds: SQL[] = [eq(assets.status, "active")];

  if (f.company.length > 0) conds.push(inArray(assets.company, f.company) as SQL);
  if (f.type.length > 0) conds.push(inArray(assets.assetType, f.type) as SQL);
  if (f.subtype.length > 0) conds.push(inArray(assets.subtypeId, f.subtype) as SQL);
  if (f.project.length > 0) conds.push(inArray(assets.projectId, f.project) as SQL);
  if (f.campaign.length > 0) conds.push(inArray(assets.campaignId, f.campaign) as SQL);
  if (f.location.length > 0) conds.push(inArray(assets.locationId, f.location) as SQL);
  if (f.year.length > 0) conds.push(inArray(assets.year, f.year) as SQL);

  if (f.orientation.length > 0) {
    conds.push(
      or(
        ...f.orientation.map((o) =>
          o === "landscape"
            ? sql`${assets.width} > ${assets.height}`
            : o === "portrait"
              ? sql`${assets.width} < ${assets.height}`
              : sql`${assets.width} = ${assets.height}`,
        ),
      ) as SQL,
    );
  }

  if (f.added !== undefined) {
    conds.push(
      gte(assets.uploadedAt, new Date(Date.now() - ADDED_WINDOW_DAYS[f.added] * 86_400_000)),
    );
  }

  if (f.filetype.length > 0) {
    conds.push(inArray(assets.mime, f.filetype.flatMap((t) => FILETYPE_TO_MIMES[t])) as SQL);
  }

  if (f.sizeband.length > 0) {
    conds.push(
      or(
        ...f.sizeband.map((b) =>
          b === "s"
            ? lt(assets.bytes, SIZE_BAND_S_MAX_BYTES)
            : b === "l"
              ? gte(assets.bytes, SIZE_BAND_M_MAX_BYTES)
              : (and(
                  gte(assets.bytes, SIZE_BAND_S_MAX_BYTES),
                  lt(assets.bytes, SIZE_BAND_M_MAX_BYTES),
                ) as SQL),
        ),
      ) as SQL,
    );
  }

  if (f.color.length > 0) {
    conds.push(
      or(
        ...f.color.map(
          (bucket: ColorBucketKey) => sql`(${assets.custom} -> 'colorBuckets') ? ${bucket}`,
        ),
      ) as SQL,
    );
  }

  if (f.tags.length > 0) {
    const list = sql.join(
      f.tags.map((t) => sql`${t}`),
      sql`, `,
    );
    conds.push(
      sql`exists (select 1 from asset_tags filter_at join tags filter_t on filter_t.id = filter_at.tag_id where filter_at.asset_id = ${assets.id} and lower(filter_t.name) in (${list}))`,
    );
  }

  return conds;
}

/* ------------------------------------------------------------------------- */
/*  Smart-search page                                                        */
/* ------------------------------------------------------------------------- */

/**
 * The /media page query for smart mode: semantic ranking ∩ current facet
 * filters, hydrated into the same AssetPage shape queryAssetPage returns
 * (grid/list/lightbox components stay untouched). Ordering is semantic
 * relevance — sort/dir are ignored while smart search is active. `total` is
 * the size of the intersected ranked pool (top matches), not a bank-wide
 * count. Returns null when semantic search is unavailable → caller falls
 * back to the classic query path.
 */
export async function semanticAssetPage(f: ExtendedAssetFilters): Promise<AssetPage | null> {
  if (f.q === undefined || f.q.trim() === "") return null;

  const ranked = await semanticSearch(f.q, SEMANTIC_POOL);
  if (ranked === null) return null;

  if (ranked.length === 0) {
    return { items: [], total: 0, page: 1, pageCount: 1, pageSize: PAGE_SIZE };
  }

  const rows = await withDbRetry(() =>
    getDb()
      .select({
        id: assets.id,
        title: assets.title,
        originalFilename: assets.originalFilename,
        assetType: assets.assetType,
        mime: assets.mime,
        bytes: assets.bytes,
        width: assets.width,
        height: assets.height,
        year: assets.year,
        uploadedAt: assets.uploadedAt,
        projectName: projects.name,
        subtypeLabel: assetSubtypes.label,
      })
      .from(assets)
      .leftJoin(projects, eq(assets.projectId, projects.id))
      .leftJoin(assetSubtypes, eq(assets.subtypeId, assetSubtypes.id))
      .where(and(inArray(assets.id, ranked), ...facetConditions(f))),
  );

  // Re-impose semantic order (SQL IN() has none), then slice the URL page.
  const rankOf = new Map(ranked.map((id, i) => [id, i]));
  rows.sort((a, b) => (rankOf.get(a.id) ?? 0) - (rankOf.get(b.id) ?? 0));

  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(f.page, pageCount);
  const items = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((r) => ({
    id: r.id,
    title: r.title,
    originalFilename: r.originalFilename,
    assetType: r.assetType,
    ext: extBadge(r.originalFilename, r.mime),
    mime: r.mime,
    bytes: r.bytes,
    width: r.width,
    height: r.height,
    year: r.year,
    projectName: r.projectName,
    subtypeLabel: r.subtypeLabel,
    uploadedAt: r.uploadedAt.toISOString(),
  }));

  return { items, total, page, pageCount, pageSize: PAGE_SIZE };
}

/* ------------------------------------------------------------------------- */
/*  Hybrid search — the ONE search box                                       */
/* ------------------------------------------------------------------------- */

/**
 * Hybrid keyword + semantic search (Viktor, 2026-08-11: one search box, not
 * two — the main search IS the smart search).
 *
 * Ordering is deliberate and matches what people expect when they type:
 *   1. keyword hits first, in relevance order — typing a filename
 *      ("2P0A2927") or a tag ("letterhead") must return that exact thing;
 *   2. then semantically-similar images the words never matched — typing
 *      "open plan office with plants" finds the photo whose filename is a
 *      camera serial.
 * Dedup keeps an asset at its keyword position if it appears in both.
 *
 * Falls back to pure keyword results whenever semantic search is unavailable
 * (no pgvector / no embeddings / encoder offline) — never throws, never 500s.
 * Non-image assets have no embeddings by definition, so documents and videos
 * are always found by the keyword half.
 */
export async function hybridAssetPage(f: ExtendedAssetFilters): Promise<AssetPage> {
  if (f.q === undefined || f.q.trim() === "") {
    return queryAssetPage(f);
  }

  // Both halves in parallel; the semantic half is best-effort.
  // The tail is deliberately strict (see HYBRID_* above): in one merged box a
  // permissive threshold appends nearly the whole bank to every query and the
  // result count stops meaning anything.
  const [keywordIds, rankedIds] = await Promise.all([
    queryMatchingIds(f),
    semanticSearch(f.q, HYBRID_TAIL, HYBRID_MAX_DISTANCE).catch(() => null),
  ]);

  // Semantic ids must still respect the active facet filters (the vector
  // search itself is facet-blind), and must exclude non-active assets.
  let semanticIds: string[] = [];
  if (rankedIds !== null && rankedIds.length > 0) {
    const allowed = await withDbRetry(() =>
      getDb()
        .select({ id: assets.id })
        .from(assets)
        .where(and(inArray(assets.id, rankedIds), ...facetConditions(f))),
    );
    const allowedSet = new Set(allowed.map((r) => r.id));
    semanticIds = rankedIds.filter((id) => allowedSet.has(id));
  }

  const seen = new Set(keywordIds);
  const union = [...keywordIds, ...semanticIds.filter((id) => !seen.has(id))];

  const total = union.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(f.page, pageCount);
  const pageIds = union.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  if (pageIds.length === 0) {
    return { items: [], total: 0, page: 1, pageCount: 1, pageSize: PAGE_SIZE };
  }

  const rows = await withDbRetry(() =>
    getDb()
      .select({
        id: assets.id,
        title: assets.title,
        originalFilename: assets.originalFilename,
        assetType: assets.assetType,
        mime: assets.mime,
        bytes: assets.bytes,
        width: assets.width,
        height: assets.height,
        year: assets.year,
        uploadedAt: assets.uploadedAt,
        projectName: projects.name,
        subtypeLabel: assetSubtypes.label,
      })
      .from(assets)
      .leftJoin(projects, eq(assets.projectId, projects.id))
      .leftJoin(assetSubtypes, eq(assets.subtypeId, assetSubtypes.id))
      .where(inArray(assets.id, pageIds)),
  );

  // SQL IN() has no order — re-impose the union ranking.
  const rankOf = new Map(pageIds.map((id, i) => [id, i]));
  rows.sort((a, b) => (rankOf.get(a.id) ?? 0) - (rankOf.get(b.id) ?? 0));

  const items = rows.map((r) => ({
    id: r.id,
    title: r.title,
    originalFilename: r.originalFilename,
    assetType: r.assetType,
    ext: extBadge(r.originalFilename, r.mime),
    mime: r.mime,
    bytes: r.bytes,
    width: r.width,
    height: r.height,
    year: r.year,
    projectName: r.projectName,
    subtypeLabel: r.subtypeLabel,
    uploadedAt: r.uploadedAt.toISOString(),
  }));

  return { items, total, page, pageCount, pageSize: PAGE_SIZE };
}

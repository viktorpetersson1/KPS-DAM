"use server";

/**
 * Related assets — the "Related Assets" strip at the bottom of the lightbox
 * (Bynder parity; Task L gap 2).
 *
 * Ranking, best first:
 *   VISUAL  — pgvector nearest neighbours over `asset_embeddings` when this
 *             asset itself has a CLIP embedding (model 'clip-vit-b32').
 *             Written with the same grammar as lib/assets/semantic.ts
 *             (`<=>` cosine distance, degrade-never-crash) but as a small
 *             LOCAL query: semantic.ts does not export its internals, and a
 *             related-strip failure must never take the lightbox down.
 *   then the metadata ladder, in this exact order:
 *     4 — same project
 *     3 — same campaign
 *     2 — same sub-type AND same location
 *     1 — same upload batch, or uploaded the same (UTC) calendar day
 *
 * Visual neighbours are PREFERRED; if fewer than `limit` come back (no
 * pgvector, no embedding for this asset, small bank) the remaining slots are
 * topped up from the metadata ladder, de-duplicated. Self is always excluded
 * and only `status = 'active'` assets are ever returned.
 *
 * Why a "use server" module rather than a plain server query: the lightbox is
 * a client component whose server data contract (AssetDetail, another zone)
 * stays untouched, so the strip loads through a server action — the same
 * pattern the Public-link section in Lightbox.tsx already uses. Every call is
 * session-gated here, exactly like the page that renders it.
 */

import {
  and,
  desc,
  eq,
  gte,
  lt,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { assetEmbeddings, assets, getDb } from "@kps-dam/core/db";

import { auth } from "@/auth";
import { withDbRetry } from "@/lib/db";

import { extBadge, thumbUrl } from "./format";
import { UUID_RE } from "./search-params";

/** Must match scripts/ai-embed.mjs / semantic.ts — other models never rank. */
const MODEL_TAG = "clip-vit-b32";

/**
 * Cosine-distance ceiling for "related". Looser than the hybrid search tail
 * (0.78): here the user has already committed to one asset, so near-misses
 * are still useful context. Beyond 0.9 CLIP is returning noise.
 */
const MAX_DISTANCE = 0.9;

/** Hard cap on the strip regardless of what the caller asks for. */
const MAX_LIMIT = 24;

/** One tile in the strip. Everything display-ready (client component). */
export interface RelatedAsset {
  id: string;
  title: string;
  originalFilename: string;
  /** Uppercase format badge, e.g. "JPG". */
  ext: string;
  /** /api/files/derivatives/{id}/thumb.webp — 404s fall back client-side. */
  thumbUrl: string;
  /** Quiet micro-label explaining why this tile is here. */
  reason: string;
}

const REASON_BY_SCORE: Record<number, string> = {
  4: "Same project",
  3: "Same campaign",
  2: "Same type & location",
  1: "Same upload",
};

/* ------------------------------------------------------------------------- */
/*  Visual neighbours (pgvector)                                             */
/* ------------------------------------------------------------------------- */

/**
 * Nearest images by CLIP cosine distance. Returns [] — never throws — when
 * pgvector/the table/the embedding is absent, so the caller silently falls
 * through to the metadata ladder.
 */
async function visualNeighbours(assetId: string, limit: number): Promise<RelatedAsset[]> {
  const selfEmb = alias(assetEmbeddings, "self_emb");
  const otherEmb = alias(assetEmbeddings, "other_emb");

  try {
    const rows = await withDbRetry(() =>
      getDb()
        .select({
          id: assets.id,
          title: assets.title,
          originalFilename: assets.originalFilename,
          mime: assets.mime,
          distance: sql<number>`(${otherEmb.embedding} <=> ${selfEmb.embedding})`
            .mapWith(Number)
            .as("distance"),
        })
        .from(selfEmb)
        .innerJoin(
          otherEmb,
          and(eq(otherEmb.model, selfEmb.model), ne(otherEmb.assetId, selfEmb.assetId)),
        )
        .innerJoin(assets, and(eq(assets.id, otherEmb.assetId), eq(assets.status, "active")))
        .where(and(eq(selfEmb.assetId, assetId), eq(selfEmb.model, MODEL_TAG)))
        .orderBy(sql`distance`)
        .limit(limit),
    );

    return rows
      .filter((r) => r.distance <= MAX_DISTANCE)
      .map((r) => ({
        id: r.id,
        title: r.title,
        originalFilename: r.originalFilename,
        ext: extBadge(r.originalFilename, r.mime),
        thumbUrl: thumbUrl(r.id),
        reason: "Visually similar",
      }));
  } catch (error) {
    // 42P01 undefined_table / 42704 undefined_object (vector) — the semantic
    // layer simply is not migrated here. Degrade, don't crash.
    console.warn("[related] vector neighbours unavailable:", error);
    return [];
  }
}

/* ------------------------------------------------------------------------- */
/*  Metadata ladder                                                          */
/* ------------------------------------------------------------------------- */

interface SourceAsset {
  id: string;
  projectId: string | null;
  campaignId: string | null;
  subtypeId: string | null;
  locationId: string | null;
  uploadBatchId: string | null;
  uploadedAt: Date;
}

async function metadataSiblings(
  source: SourceAsset,
  limit: number,
  exclude: string[],
): Promise<RelatedAsset[]> {
  const FALSE = sql`false`;

  const projectCond =
    source.projectId !== null ? eq(assets.projectId, source.projectId) : null;
  const campaignCond =
    source.campaignId !== null ? eq(assets.campaignId, source.campaignId) : null;
  const subtypeLocationCond =
    source.subtypeId !== null && source.locationId !== null
      ? (and(
          eq(assets.subtypeId, source.subtypeId),
          eq(assets.locationId, source.locationId),
        ) as SQL)
      : null;
  const batchCond =
    source.uploadBatchId !== null ? eq(assets.uploadBatchId, source.uploadBatchId) : null;

  // Same UTC calendar day — bounds computed in JS so no timezone-dependent
  // SQL sneaks in (format.ts renders dates in UTC for the same reason).
  const dayStart = new Date(
    Date.UTC(
      source.uploadedAt.getUTCFullYear(),
      source.uploadedAt.getUTCMonth(),
      source.uploadedAt.getUTCDate(),
    ),
  );
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const sameDayCond = and(
    gte(assets.uploadedAt, dayStart),
    lt(assets.uploadedAt, dayEnd),
  ) as SQL;
  const batchOrDayCond =
    batchCond !== null ? (or(batchCond, sameDayCond) as SQL) : sameDayCond;

  const anyMatch = or(
    ...([projectCond, campaignCond, subtypeLocationCond, batchOrDayCond].filter(
      (c): c is SQL => c !== null,
    ) as SQL[]),
  ) as SQL;

  // The ladder, expressed once as a scored CASE so ordering and the "why"
  // label can never drift apart.
  const score = sql<number>`case
      when ${projectCond ?? FALSE} then 4
      when ${campaignCond ?? FALSE} then 3
      when ${subtypeLocationCond ?? FALSE} then 2
      else 1 end`
    .mapWith(Number)
    .as("rel_score");

  const conds: SQL[] = [
    eq(assets.status, "active"),
    ne(assets.id, source.id) as SQL,
    anyMatch,
  ];
  if (exclude.length > 0) conds.push(notInArray(assets.id, exclude) as SQL);

  const rows = await withDbRetry(() =>
    getDb()
      .select({
        id: assets.id,
        title: assets.title,
        originalFilename: assets.originalFilename,
        mime: assets.mime,
        score,
      })
      .from(assets)
      .where(and(...conds))
      // ORDER BY the output name: one CASE evaluation, and Postgres allows it.
      .orderBy(sql`rel_score desc`, desc(assets.uploadedAt))
      .limit(limit),
  );

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    originalFilename: r.originalFilename,
    ext: extBadge(r.originalFilename, r.mime),
    thumbUrl: thumbUrl(r.id),
    reason: REASON_BY_SCORE[r.score] ?? "Related",
  }));
}

/* ------------------------------------------------------------------------- */
/*  Entry point                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Siblings of `assetId` for the lightbox strip — visual neighbours first,
 * topped up from the metadata ladder. Returns [] for a signed-out caller, an
 * unknown/archived asset, or a bank with nothing related; never throws.
 */
export async function queryRelatedAssets(
  assetId: string,
  limit = 8,
): Promise<RelatedAsset[]> {
  const session = await auth().catch(() => null);
  if (!session?.user) return [];
  if (!UUID_RE.test(assetId)) return [];

  const capped = Math.min(Math.max(Math.trunc(limit) || 8, 1), MAX_LIMIT);

  try {
    const source = await withDbRetry(() =>
      getDb().query.assets.findFirst({
        where: eq(assets.id, assetId),
        columns: {
          id: true,
          status: true,
          projectId: true,
          campaignId: true,
          subtypeId: true,
          locationId: true,
          uploadBatchId: true,
          uploadedAt: true,
        },
      }),
    );
    if (!source || source.status !== "active") return [];

    const picked = new Map<string, RelatedAsset>();
    for (const row of await visualNeighbours(assetId, capped)) {
      picked.set(row.id, row);
    }

    if (picked.size < capped) {
      const filler = await metadataSiblings(source, capped - picked.size, [
        ...picked.keys(),
      ]);
      for (const row of filler) if (!picked.has(row.id)) picked.set(row.id, row);
    }

    return [...picked.values()].slice(0, capped);
  } catch (error) {
    console.error("[related] query failed:", error);
    return [];
  }
}

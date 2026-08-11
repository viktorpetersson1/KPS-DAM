"use server";

/**
 * Crop-tool source lookup (Task L gap 3 — Bynder "Crop / Extend canvas").
 *
 * The CropTool is a client component; before it can map a drag rectangle on a
 * DOWNSCALED rendition back to ORIGINAL pixel coordinates it needs two facts
 * the lightbox's server contract (AssetDetail, another zone) does not carry:
 * the original's pixel dimensions, and which rendition to drag over.
 *
 * Gate: any signed-in user — the same bar the original-download route applies
 * (app/api/files/[...key]/route.ts requires a session, no role check), which
 * is what a crop ultimately is: a derived download of the original.
 *
 * The dimensions returned here are the RECORDED ones (assets.width/height,
 * written by the derivative worker). POST /api/assets/{id}/crop re-derives the
 * real dimensions from the stored file with sharp and validates the rectangle
 * against THOSE — so a stale/incorrect row can only ever produce a clean 400,
 * never an out-of-bounds read.
 */

import { and, eq, inArray } from "drizzle-orm";

import { assetRenditions, assets, getDb } from "@kps-dam/core/db";

import { auth } from "@/auth";
import { withDbRetry } from "@/lib/db";

import { fileUrl } from "./format";
import { UUID_RE } from "./search-params";

/** What the CropTool needs to draw its surface and talk pixel coordinates. */
export type CropSource =
  | {
      ok: true;
      assetId: string;
      /** Original pixel width — the coordinate space of the POST payload. */
      width: number;
      height: number;
      /** Rendition to drag over (large → preview → thumb). */
      previewUrl: string;
      /** Original filename; the server derives the download name from it. */
      filename: string;
      mime: string;
    }
  | { ok: false; reason: string };

/** Renditions usable as a crop surface, best (largest) first. */
const SURFACE_KINDS = ["large", "preview", "thumb"] as const;

export async function getCropSource(assetId: string): Promise<CropSource> {
  const session = await auth().catch(() => null);
  if (!session?.user) return { ok: false, reason: "Sign in to crop this asset." };
  if (!UUID_RE.test(assetId)) return { ok: false, reason: "Invalid asset id." };

  try {
    const db = getDb();
    const row = await withDbRetry(() =>
      db.query.assets.findFirst({
        where: eq(assets.id, assetId),
        columns: {
          id: true,
          status: true,
          mime: true,
          width: true,
          height: true,
          originalFilename: true,
        },
      }),
    );
    if (!row || row.status !== "active") return { ok: false, reason: "Asset not found." };
    if (!row.mime.startsWith("image/")) {
      return { ok: false, reason: "Cropping is available for image assets only." };
    }
    if (row.width === null || row.height === null || row.width < 1 || row.height < 1) {
      return {
        ok: false,
        reason: "This file has no recorded pixel dimensions yet — re-run the preview pipeline.",
      };
    }

    const renditionRows = await withDbRetry(() =>
      db
        .select({ kind: assetRenditions.kind, s3Key: assetRenditions.s3Key })
        .from(assetRenditions)
        .where(
          and(
            eq(assetRenditions.assetId, row.id),
            inArray(assetRenditions.kind, [...SURFACE_KINDS]),
          ),
        ),
    );
    const byKind = new Map(renditionRows.map((r) => [r.kind, r.s3Key]));
    const surfaceKey = SURFACE_KINDS.map((k) => byKind.get(k)).find(
      (k): k is string => k !== undefined,
    );
    if (surfaceKey === undefined) {
      return { ok: false, reason: "No preview rendition yet — try again once it is generated." };
    }

    return {
      ok: true,
      assetId: row.id,
      width: row.width,
      height: row.height,
      previewUrl: fileUrl(surfaceKey),
      filename: row.originalFilename,
      mime: row.mime,
    };
  } catch (error) {
    console.error("[crop] source lookup failed:", error);
    return { ok: false, reason: "Could not load this asset — try again shortly." };
  }
}

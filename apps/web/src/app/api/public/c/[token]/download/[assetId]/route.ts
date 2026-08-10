/**
 * GET /api/public/c/{token}/download/{assetId} — anonymous per-asset download
 * for the public share page.
 *
 * Policy (task + schema):
 *   - shares.allow_download false → 403 (page hides the links, route enforces).
 *   - shares.allow_original true  → stream the untouched original.
 *   - otherwise (the minted default) → best available RENDITION only
 *     (large → preview → thumb), never the original.
 * Every download is recorded in download_events (anonymous: user_id null,
 * share_id set) fire-and-forget via after() — audit parity with Bynder.
 */
import { eq } from "drizzle-orm";
import { after } from "next/server";

import { assets, downloadEvents, getDb } from "@kps-dam/core/db";

import {
  isShareMember,
  pickRendition,
  resolveCollectionShare,
  streamStorageObject,
} from "@/lib/collections/public";

export const dynamic = "force-dynamic";

function logDownload(assetId: string, shareId: string, variant: string) {
  after(async () => {
    try {
      await getDb().insert(downloadEvents).values({
        assetId,
        shareId,
        variant,
        reasonCategory: "public_share",
      });
    } catch {
      // Audit logging must never break a client download.
    }
  });
}

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ token: string; assetId: string }> },
) {
  const { token, assetId } = await ctx.params;

  const share = await resolveCollectionShare(token);
  if (!share) return new Response("Not found", { status: 404 });
  if (!(await isShareMember(share, assetId))) {
    return new Response("Not found", { status: 404 });
  }
  if (!share.allowDownload) {
    return new Response("Downloads are disabled for this share", { status: 403 });
  }

  const db = getDb();
  const [asset] = await db
    .select({
      id: assets.id,
      originalKey: assets.originalKey,
      originalFilename: assets.originalFilename,
      mime: assets.mime,
    })
    .from(assets)
    .where(eq(assets.id, assetId))
    .limit(1);
  if (!asset) return new Response("Not found", { status: 404 });

  if (share.allowOriginal) {
    logDownload(asset.id, share.id, "original");
    return streamStorageObject(asset.originalKey, {
      contentType: asset.mime,
      downloadName: asset.originalFilename,
      cacheControl: "private, no-store",
    });
  }

  const rendition = await pickRendition(assetId, ["large", "preview", "thumb"]);
  if (!rendition) {
    return new Response("No downloadable rendition is available yet", { status: 404 });
  }

  const stem = asset.originalFilename.replace(/\.[^.]+$/, "") || "asset";
  const ext = rendition.s3Key.slice(rendition.s3Key.lastIndexOf(".") + 1);
  logDownload(asset.id, share.id, rendition.kind);
  return streamStorageObject(rendition.s3Key, {
    contentType: rendition.mime,
    downloadName: `${stem}-${rendition.kind}.${ext}`,
    cacheControl: "private, no-store",
  });
}

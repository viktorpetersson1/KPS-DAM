/**
 * GET /f/{publicId}/{variant} — the PERMANENT PUBLIC link-to-file route
 * (Task A2; Bynder "link to file" + embed parity). No session: middleware
 * already exempts /^\/f\/[^/]+/ and this handler never reads auth.
 *
 * Variants: thumb | preview | large (rendition rows) | original (the
 * untouched file — deliberately allowed, Bynder serves originals on public
 * links). Anything else, unknown ids, revoked links (custom.public_link not
 * true — see lib/assets/public-links-actions.ts), inbox/archived assets and
 * missing renditions are all a plain 404: the URL space leaks nothing.
 *
 * `?download=1` adds Content-Disposition: attachment. Renditions cache
 * publicly for 1h (embed traffic); originals for 5min — short enough that a
 * revocation (which rotates public_id) also falls out of shared caches fast.
 */

import { and, eq, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";

import { assetRenditions, assets, getDb } from "@kps-dam/core/db";

import { streamStorageObject } from "@/lib/collections/public";
import { PUBLIC_LINK_VARIANTS, type PublicLinkVariant } from "@/lib/assets/batch-shared";
import { withDbRetry } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Minted ids are 32-char base62; the alphabet/range also tolerates
 *  nanoid-style ids (`_`/`-`, 21 chars) from the ingest scripts. */
const PUBLIC_ID_RE = /^[0-9A-Za-z_-]{16,64}$/;

function isVariant(value: string): value is PublicLinkVariant {
  return (PUBLIC_LINK_VARIANTS as readonly string[]).includes(value);
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ publicId: string; variant: string }> },
) {
  const { publicId, variant } = await context.params;
  if (!PUBLIC_ID_RE.test(publicId) || !isVariant(variant)) {
    return new Response("Not found", { status: 404 });
  }

  const db = getDb();
  const [asset] = await withDbRetry(() =>
    db
      .select({
        id: assets.id,
        originalKey: assets.originalKey,
        originalFilename: assets.originalFilename,
        mime: assets.mime,
      })
      .from(assets)
      .where(
        and(
          eq(assets.publicId, publicId),
          eq(assets.status, "active"),
          // The live/revoked switch — jsonb flag written by mint/revoke.
          sql`${assets.custom} ->> 'public_link' = 'true'`,
        ),
      )
      .limit(1),
  );
  if (!asset) return new Response("Not found", { status: 404 });

  const download = request.nextUrl.searchParams.get("download") === "1";

  if (variant === "original") {
    return streamStorageObject(asset.originalKey, {
      contentType: asset.mime,
      downloadName: download ? asset.originalFilename : undefined,
      cacheControl: "public, max-age=300",
    });
  }

  const [rendition] = await withDbRetry(() =>
    db
      .select({ s3Key: assetRenditions.s3Key, mime: assetRenditions.mime })
      .from(assetRenditions)
      .where(and(eq(assetRenditions.assetId, asset.id), eq(assetRenditions.kind, variant)))
      .limit(1),
  );
  if (!rendition) return new Response("Not found", { status: 404 });

  const stem = asset.originalFilename.replace(/\.[^.]+$/, "") || "asset";
  const ext = rendition.s3Key.slice(rendition.s3Key.lastIndexOf(".") + 1);
  return streamStorageObject(rendition.s3Key, {
    contentType: rendition.mime,
    downloadName: download ? `${stem}-${variant}.${ext}` : undefined,
    cacheControl: "public, max-age=3600, stale-while-revalidate=86400",
  });
}

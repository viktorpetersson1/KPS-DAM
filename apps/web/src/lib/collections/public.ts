/**
 * Shared plumbing for the ANONYMOUS file routes under /api/public/c/[token]
 * (middleware exempts /api/public/*). Every byte served here is gated by a
 * live share token — unknown/revoked/expired tokens and non-member assets
 * all resolve to 404 before any storage access, so revoking a share
 * instantly cuts off its files (unlike a blanket-public derivatives route).
 */
import { Readable } from "node:stream";

import { and, eq, inArray, isNull } from "drizzle-orm";

import { assetRenditions, collectionAssets, getDb, shares } from "@kps-dam/core/db";
import { getStorage } from "@kps-dam/core/storage";

import { withDbRetry } from "../db";
import { TOKEN_RE, UUID_RE } from "./share";

export type ShareRow = typeof shares.$inferSelect;
export type RenditionRow = typeof assetRenditions.$inferSelect;

/** Live (non-revoked, non-expired) collection share for a token, or null. */
export async function resolveCollectionShare(token: string): Promise<ShareRow | null> {
  if (!TOKEN_RE.test(token)) return null;
  const [share] = await withDbRetry(() =>
    getDb()
      .select()
      .from(shares)
      .where(
        and(eq(shares.token, token), eq(shares.kind, "collection"), isNull(shares.revokedAt)),
      )
      .limit(1),
  );
  if (!share?.collectionId) return null;
  if (share.expiresAt && share.expiresAt.getTime() <= Date.now()) return null;
  return share;
}

/** Is the asset a member of the shared collection? (404 shield per file.) */
export async function isShareMember(share: ShareRow, assetId: string): Promise<boolean> {
  if (!UUID_RE.test(assetId) || !share.collectionId) return false;
  const collectionId = share.collectionId;
  const [row] = await withDbRetry(() =>
    getDb()
      .select({ assetId: collectionAssets.assetId })
      .from(collectionAssets)
      .where(
        and(
          eq(collectionAssets.collectionId, collectionId),
          eq(collectionAssets.assetId, assetId),
        ),
      )
      .limit(1),
  );
  return Boolean(row);
}

/** First existing rendition of `assetId` in `kinds` preference order. */
export async function pickRendition(
  assetId: string,
  kinds: Array<RenditionRow["kind"]>,
): Promise<RenditionRow | null> {
  const rows = await withDbRetry(() =>
    getDb()
      .select()
      .from(assetRenditions)
      .where(and(eq(assetRenditions.assetId, assetId), inArray(assetRenditions.kind, kinds))),
  );
  for (const kind of kinds) {
    const hit = rows.find((r) => r.kind === kind);
    if (hit) return hit;
  }
  return null;
}

/** RFC 6266 attachment header, safe for non-ASCII original filenames. */
function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export interface StreamOptions {
  contentType?: string;
  /** Set to serve as a download (Content-Disposition: attachment). */
  downloadName?: string;
  cacheControl?: string;
}

/** Stream a storage object as a Response (404 on missing objects). */
export async function streamStorageObject(
  key: string,
  { contentType, downloadName, cacheControl }: StreamOptions = {},
): Promise<Response> {
  const storage = getStorage();
  let obj;
  try {
    obj = await storage.getStream(key);
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const headers = new Headers();
  const effectiveType = contentType ?? obj.contentType ?? "application/octet-stream";
  headers.set("Content-Type", effectiveType);
  if (obj.bytes !== undefined) headers.set("Content-Length", String(obj.bytes));
  headers.set("Cache-Control", cacheControl ?? "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  // Stored-XSS guard: SVG (and anything HTML-ish) can carry scripts. When such
  // a file is opened as a top-level document on OUR origin (public /f links,
  // share downloads), a sandbox CSP neuters script execution; <img> embeds are
  // unaffected (CSP applies to the document context only).
  if (/^image\/svg|^text\/html|^application\/xhtml/i.test(effectiveType)) {
    headers.set("Content-Security-Policy", "sandbox");
  }
  if (downloadName) headers.set("Content-Disposition", contentDisposition(downloadName));

  return new Response(Readable.toWeb(obj.stream) as unknown as BodyInit, {
    status: 200,
    headers,
  });
}

/**
 * Read-side data loaders for zone B2: /collections, /collections/[id] and the
 * public /c/[token] page. Server-only (imported from server components and
 * route handlers exclusively).
 *
 * File URL contract
 * -----------------
 * Authenticated pages reference derivatives through `/api/files/{s3Key}`
 * (i.e. /api/files/derivatives/{assetId}/{kind}.{ext}) — the asset-bank
 * zone's file-serving route. The PUBLIC /c/[token] page does NOT use that
 * route: its thumbs/downloads go through /api/public/c/{token}/… (this
 * zone), which validates the share token per request so revoking a share
 * instantly cuts off file access and no middleware exemption for /api/files
 * is required.
 */
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";

import {
  assetRenditions,
  collectionAssets,
  collections,
  getDb,
  shares,
} from "@kps-dam/core/db";

import { withDbRetry } from "../db";
import { TOKEN_RE } from "./share";

/** URL for a stored object on AUTHENTICATED pages (asset-bank file route). */
export function fileUrl(s3Key: string): string {
  return `/api/files/${s3Key}`;
}

/** Uppercase format badge (JPG / PNG / …) from filename, mime as fallback. */
export function formatBadge(filename: string, mime: string): string {
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot + 1) : "";
  const label = ext || mime.split("/")[1] || "";
  return label.toUpperCase().slice(0, 6);
}

/* -------------------------------------------------------------------------- */
/*  Create (extracted from the createCollection server action so a plain     */
/*  node harness can exercise the exact insert path — scripts/dev-smoke.mjs) */
/* -------------------------------------------------------------------------- */

/**
 * Validate + insert a collection. Throws on invalid input (the server action
 * catches and renders the message inline). NOT a server action itself — this
 * file has no "use server", so exporting it never mints an action reference.
 */
export async function createCollectionRecord(
  rawTitle: string,
  ownerId: string,
): Promise<{ id: string; name: string }> {
  const title = rawTitle.trim();
  if (!title) throw new Error("Give the collection a title.");
  if (title.length > 200) throw new Error("Title is too long (max 200 characters).");

  const db = getDb();
  const [row] = await db
    .insert(collections)
    .values({ name: title, ownerId })
    .returning({ id: collections.id, name: collections.name });
  return row;
}

/* -------------------------------------------------------------------------- */
/*  /collections — index                                                      */
/* -------------------------------------------------------------------------- */

export interface CollectionCard {
  id: string;
  name: string;
  ownerId: string | null;
  isPublished: boolean;
  assetCount: number;
  /** Thumb of the cover asset (explicit cover, else first member), if any. */
  coverThumbUrl: string | null;
}

/** Retry-wrapped (withDbRetry): see lib/db.ts — single-connection dev PGlite. */
export function listCollections(): Promise<CollectionCard[]> {
  return withDbRetry(listCollectionsInner);
}

async function listCollectionsInner(): Promise<CollectionCard[]> {
  const db = getDb();

  const rows = await db
    .select({
      id: collections.id,
      name: collections.name,
      ownerId: collections.ownerId,
      isPublished: collections.isPublished,
      coverAssetId: collections.coverAssetId,
      assetCount: count(collectionAssets.assetId),
    })
    .from(collections)
    .leftJoin(collectionAssets, eq(collectionAssets.collectionId, collections.id))
    .groupBy(collections.id)
    .orderBy(asc(collections.name));

  // Cover asset per collection: explicit coverAssetId wins, else the first
  // member by curator order (position, then addedAt).
  const coverByCollection = new Map<string, string>();
  for (const row of rows) {
    if (row.coverAssetId) coverByCollection.set(row.id, row.coverAssetId);
  }
  const needFirst = rows.filter((r) => !r.coverAssetId).map((r) => r.id);
  if (needFirst.length > 0) {
    const firsts = await db
      .selectDistinctOn([collectionAssets.collectionId], {
        collectionId: collectionAssets.collectionId,
        assetId: collectionAssets.assetId,
      })
      .from(collectionAssets)
      .where(inArray(collectionAssets.collectionId, needFirst))
      .orderBy(
        collectionAssets.collectionId,
        asc(collectionAssets.position),
        asc(collectionAssets.addedAt),
      );
    for (const first of firsts) coverByCollection.set(first.collectionId, first.assetId);
  }

  const coverAssetIds = [...new Set(coverByCollection.values())];
  const thumbByAsset = new Map<string, string>();
  if (coverAssetIds.length > 0) {
    const thumbs = await db
      .select({ assetId: assetRenditions.assetId, s3Key: assetRenditions.s3Key })
      .from(assetRenditions)
      .where(
        and(
          inArray(assetRenditions.assetId, coverAssetIds),
          eq(assetRenditions.kind, "thumb"),
        ),
      );
    for (const thumb of thumbs) thumbByAsset.set(thumb.assetId, fileUrl(thumb.s3Key));
  }

  return rows.map((row) => {
    const coverAssetId = coverByCollection.get(row.id);
    return {
      id: row.id,
      name: row.name,
      ownerId: row.ownerId,
      isPublished: row.isPublished,
      assetCount: row.assetCount,
      coverThumbUrl: coverAssetId ? (thumbByAsset.get(coverAssetId) ?? null) : null,
    };
  });
}

/** Lightweight list for the upload form's "add to collection" select. */
export async function listCollectionOptions(): Promise<Array<{ id: string; name: string }>> {
  return withDbRetry(() =>
    getDb()
      .select({ id: collections.id, name: collections.name })
      .from(collections)
      .orderBy(asc(collections.name)),
  );
}

/* -------------------------------------------------------------------------- */
/*  /collections/[id] — detail                                                */
/* -------------------------------------------------------------------------- */

export interface CollectionAssetItem {
  assetId: string;
  title: string;
  originalFilename: string;
  format: string;
  thumbUrl: string | null;
}

export interface CollectionDetail {
  id: string;
  name: string;
  description: string | null;
  ownerId: string | null;
  ownerName: string | null;
  isPublished: boolean;
  assets: CollectionAssetItem[];
  activeShare: {
    id: string;
    token: string;
    allowDownload: boolean;
    allowOriginal: boolean;
  } | null;
}

/** Retry-wrapped (withDbRetry): see lib/db.ts — single-connection dev PGlite. */
export function getCollectionDetail(id: string): Promise<CollectionDetail | null> {
  return withDbRetry(() => getCollectionDetailInner(id));
}

async function getCollectionDetailInner(id: string): Promise<CollectionDetail | null> {
  const db = getDb();

  const row = await db.query.collections.findFirst({
    where: eq(collections.id, id),
    with: {
      owner: true,
      collectionAssets: {
        orderBy: (ca, { asc: ascOp }) => [ascOp(ca.position), ascOp(ca.addedAt)],
        with: { asset: { with: { renditions: true } } },
      },
    },
  });
  if (!row) return null;

  const [activeShare] = await db
    .select({
      id: shares.id,
      token: shares.token,
      allowDownload: shares.allowDownload,
      allowOriginal: shares.allowOriginal,
    })
    .from(shares)
    .where(
      and(
        eq(shares.collectionId, id),
        eq(shares.kind, "collection"),
        isNull(shares.revokedAt),
      ),
    )
    .limit(1);

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    ownerId: row.ownerId,
    ownerName: row.owner?.displayName ?? null,
    isPublished: row.isPublished,
    assets: row.collectionAssets.map((ca) => {
      const thumb =
        ca.asset.renditions.find((r) => r.kind === "thumb") ??
        ca.asset.renditions.find((r) => r.kind === "preview");
      return {
        assetId: ca.asset.id,
        title: ca.asset.title,
        originalFilename: ca.asset.originalFilename,
        format: formatBadge(ca.asset.originalFilename, ca.asset.mime),
        thumbUrl: thumb ? fileUrl(thumb.s3Key) : null,
      };
    }),
    activeShare: activeShare ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/*  /c/[token] — public share view                                            */
/* -------------------------------------------------------------------------- */

export interface PublicCollectionView {
  shareId: string;
  token: string;
  allowDownload: boolean;
  name: string;
  description: string | null;
  assets: Array<{
    assetId: string;
    title: string;
    filename: string;
    format: string;
    hasThumb: boolean;
  }>;
}

/**
 * Resolve a share token to its public collection view. Returns null for
 * unknown, revoked, expired, non-collection or dangling tokens — callers
 * turn null into a 404.
 */
export function loadPublicCollection(token: string): Promise<PublicCollectionView | null> {
  if (!TOKEN_RE.test(token)) return Promise.resolve(null);
  return withDbRetry(() => loadPublicCollectionInner(token));
}

async function loadPublicCollectionInner(token: string): Promise<PublicCollectionView | null> {
  const db = getDb();

  const share = await db.query.shares.findFirst({
    where: and(
      eq(shares.token, token),
      eq(shares.kind, "collection"),
      isNull(shares.revokedAt),
    ),
    with: {
      collection: {
        with: {
          collectionAssets: {
            orderBy: (ca, { asc: ascOp }) => [ascOp(ca.position), ascOp(ca.addedAt)],
            with: { asset: { with: { renditions: true } } },
          },
        },
      },
    },
  });
  if (!share?.collection) return null;
  if (share.expiresAt && share.expiresAt.getTime() <= Date.now()) return null;

  return {
    shareId: share.id,
    token: share.token,
    allowDownload: share.allowDownload,
    name: share.collection.name,
    description: share.collection.description,
    assets: share.collection.collectionAssets
      // Archived/inbox assets never leak through a public link.
      .filter((ca) => ca.asset.status === "active")
      .map((ca) => ({
        assetId: ca.asset.id,
        title: ca.asset.title,
        filename: ca.asset.originalFilename,
        format: formatBadge(ca.asset.originalFilename, ca.asset.mime),
        hasThumb: ca.asset.renditions.some(
          (r) => r.kind === "thumb" || r.kind === "preview",
        ),
      })),
  };
}

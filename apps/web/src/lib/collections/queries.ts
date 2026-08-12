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
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import {
  assetRenditions,
  collectionAssets,
  collectionGroupMembers,
  collectionGroups,
  collectionMembers,
  collections,
  getDb,
  shares,
  users,
  type CollectionMemberRole,
} from "@kps-dam/core/db";

import { withDbRetry } from "../db";
import type {
  CollectionSortDir,
  CollectionSortKey,
  CollectionView,
} from "./search-params";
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
  /* ---- Task C additions (older callers simply ignore these) ---- */
  description: string | null;
  ownerName: string | null;
  createdAt: Date;
  /** The *viewer's* membership role, null when they are not a member. */
  viewerRole: CollectionMemberRole | null;
  /** How many colleagues the collection is shared with (owner excluded). */
  memberCount: number;
}

/**
 * Which slice of the collections list to return. Mirrors the sidebar buckets
 * (lib/collections/search-params.ts — see COLLECTION_VIEW_NOTES for why
 * "received" is the viewer-role subset of "shared").
 *
 * Visibility note: this portal is internal and every signed-in user may browse
 * every collection ("All collections" = all rows, unchanged from the MVP —
 * the homepage cards, the upload picker and the asset-bank batch bar all rely
 * on that). The buckets are *filters over that*, not an access-control layer;
 * access control lives in ./authz.ts and applies to mutations.
 */
export interface CollectionListOptions {
  scope?: CollectionView;
  /** users.id of the signed-in viewer; null when signed out. */
  viewerId?: string | null;
  /** Search WITHIN the list — matches name or description, case-insensitive. */
  q?: string;
  sort?: CollectionSortKey;
  dir?: CollectionSortDir;
  /** Drill into one group (only used when scope === "groups"). */
  groupId?: string | null;
  /** False + groupId ⇒ order by the group's manual position instead of sort. */
  sortExplicit?: boolean;
}

/** Escape LIKE wildcards so a literal % or _ in the query text stays literal. */
function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * Retry-wrapped (withDbRetry): see lib/db.ts — single-connection dev PGlite.
 * Zero-arg call keeps the pre-Task-C behaviour (every collection, name A→Z).
 */
export function listCollections(
  options: CollectionListOptions = {},
): Promise<CollectionCard[]> {
  return withDbRetry(() => listCollectionsInner(options));
}

async function listCollectionsInner(
  options: CollectionListOptions,
): Promise<CollectionCard[]> {
  const {
    scope = "all",
    viewerId = null,
    q,
    // Defaults MUST match parseCollectionSearchParams (added/desc) — they
    // disagreed, so any caller that omitted them silently got name/asc.
    sort = "added",
    dir = "desc",
    groupId = null,
    sortExplicit = false,
  } = options;

  // Buckets that are defined relative to "me" are empty for a signed-out
  // reader — short-circuit rather than emitting `= NULL` predicates.
  if ((scope === "mine" || scope === "shared" || scope === "received") && !viewerId) {
    return [];
  }

  const db = getDb();

  /* Membership of the VIEWER (at most one row) — powers both the "shared"/
     "received" filters and the viewerRole badge. */
  const memberOn = viewerId
    ? and(
        eq(collectionMembers.collectionId, collections.id),
        eq(collectionMembers.userId, viewerId),
      )
    : sql`false`;

  const where: Array<SQL | undefined> = [];
  if (scope === "mine") where.push(eq(collections.ownerId, viewerId!));
  if (scope === "shared" || scope === "received") {
    where.push(isNotNull(collectionMembers.userId));
    // IS DISTINCT FROM: owner_id NULL (ETL / departed owner) still counts as
    // "not me", which plain <> would swallow.
    where.push(sql`${collections.ownerId} is distinct from ${viewerId}::uuid`);
    if (scope === "received") where.push(eq(collectionMembers.role, "viewer"));
  }
  if (scope === "published") where.push(eq(collections.isPublished, true));
  if (q) {
    const needle = `%${likeEscape(q)}%`;
    where.push(or(ilike(collections.name, needle), ilike(collections.description, needle)));
  }

  const direction = dir === "asc" ? asc : desc;
  const byName = sql`lower(${collections.name})`;
  const orderBy: SQL[] =
    groupId && !sortExplicit
      ? [asc(collectionGroupMembers.position), asc(byName)]
      : sort === "name"
        ? [direction(byName)]
        : [direction(collections.createdAt), asc(byName)];

  let qb = db
    .select({
      id: collections.id,
      name: collections.name,
      description: collections.description,
      ownerId: collections.ownerId,
      ownerName: users.displayName,
      isPublished: collections.isPublished,
      coverAssetId: collections.coverAssetId,
      createdAt: collections.createdAt,
      viewerRole: collectionMembers.role,
      assetCount: count(collectionAssets.assetId),
    })
    .from(collections)
    .leftJoin(users, eq(users.id, collections.ownerId))
    .leftJoin(collectionMembers, memberOn)
    .leftJoin(collectionAssets, eq(collectionAssets.collectionId, collections.id))
    .$dynamic();

  if (groupId) {
    qb = qb.innerJoin(
      collectionGroupMembers,
      and(
        eq(collectionGroupMembers.collectionId, collections.id),
        eq(collectionGroupMembers.groupId, groupId),
      ),
    );
  }

  // Every non-aggregated column from a JOINED table must be grouped; the
  // collections.* columns ride along on the PK's functional dependency.
  const rows = await qb
    .where(where.length > 0 ? and(...where) : undefined)
    .groupBy(
      ...(groupId
        ? [collections.id, users.displayName, collectionMembers.role, collectionGroupMembers.position]
        : [collections.id, users.displayName, collectionMembers.role]),
    )
    .orderBy(...orderBy);

  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);

  /* Member counts (shown as "shared with N") — one grouped query. */
  const memberCounts = new Map<string, number>();
  const memberRows = await db
    .select({ collectionId: collectionMembers.collectionId, n: count() })
    .from(collectionMembers)
    .where(inArray(collectionMembers.collectionId, ids))
    .groupBy(collectionMembers.collectionId);
  for (const row of memberRows) memberCounts.set(row.collectionId, row.n);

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
      description: row.description,
      ownerId: row.ownerId,
      ownerName: row.ownerName,
      isPublished: row.isPublished,
      assetCount: row.assetCount,
      createdAt: row.createdAt,
      viewerRole: row.viewerRole,
      memberCount: memberCounts.get(row.id) ?? 0,
      coverThumbUrl: coverAssetId ? (thumbByAsset.get(coverAssetId) ?? null) : null,
    };
  });
}

/* -------------------------------------------------------------------------- */
/*  Sidebar bucket counts (one round trip — the dev PGlite serves ONE conn)   */
/* -------------------------------------------------------------------------- */

export interface CollectionSidebarCounts {
  all: number;
  mine: number;
  shared: number;
  received: number;
  published: number;
  groups: number;
}

/**
 * Live counts for every sidebar bucket. `viewerId` null (signed out) yields
 * zeros for the personal buckets — the `= NULL` / join-on-NULL predicates
 * match nothing, which is exactly right, so no branching is needed.
 */
export function getCollectionSidebarCounts(
  viewerId: string | null,
): Promise<CollectionSidebarCounts> {
  return withDbRetry(async () => {
    const result = await getDb().execute<{
      all_count: number;
      mine: number;
      shared: number;
      received: number;
      published: number;
      groups: number;
    }>(sql`
      select
        (select count(*) from ${collections})::int as all_count,
        (select count(*) from ${collections}
           where ${collections.ownerId} = ${viewerId}::uuid)::int as mine,
        (select count(*) from ${collections} c
           join ${collectionMembers} m
             on m.collection_id = c.id and m.user_id = ${viewerId}::uuid
          where c.owner_id is distinct from ${viewerId}::uuid)::int as shared,
        (select count(*) from ${collections} c
           join ${collectionMembers} m
             on m.collection_id = c.id and m.user_id = ${viewerId}::uuid
          where c.owner_id is distinct from ${viewerId}::uuid
            and m.role = 'viewer')::int as received,
        (select count(*) from ${collections}
           where ${collections.isPublished})::int as published,
        (select count(*) from ${collectionGroups})::int as groups
    `);
    const row = result.rows[0];
    return {
      all: Number(row?.all_count ?? 0),
      mine: Number(row?.mine ?? 0),
      shared: Number(row?.shared ?? 0),
      received: Number(row?.received ?? 0),
      published: Number(row?.published ?? 0),
      groups: Number(row?.groups ?? 0),
    };
  });
}

/* -------------------------------------------------------------------------- */
/*  Groups (Bynder "Groups" — named folders of collections)                   */
/* -------------------------------------------------------------------------- */

export interface CollectionGroupRow {
  id: string;
  name: string;
  ownerId: string | null;
  ownerName: string | null;
  collectionCount: number;
  createdAt: Date;
}

/** All groups (optionally filtered by the ?q= search), newest-relevant first. */
export function listCollectionGroups(q?: string): Promise<CollectionGroupRow[]> {
  return withDbRetry(async () => {
    const where = q ? ilike(collectionGroups.name, `%${likeEscape(q)}%`) : undefined;
    return getDb()
      .select({
        id: collectionGroups.id,
        name: collectionGroups.name,
        ownerId: collectionGroups.ownerId,
        ownerName: users.displayName,
        createdAt: collectionGroups.createdAt,
        collectionCount: count(collectionGroupMembers.collectionId),
      })
      .from(collectionGroups)
      .leftJoin(users, eq(users.id, collectionGroups.ownerId))
      .leftJoin(
        collectionGroupMembers,
        eq(collectionGroupMembers.groupId, collectionGroups.id),
      )
      .where(where)
      .groupBy(collectionGroups.id, users.displayName)
      .orderBy(asc(sql`lower(${collectionGroups.name})`));
  });
}

/** One group's header row (null when the id is unknown). */
export function getCollectionGroup(groupId: string): Promise<CollectionGroupRow | null> {
  return withDbRetry(async () => {
    const [row] = await getDb()
      .select({
        id: collectionGroups.id,
        name: collectionGroups.name,
        ownerId: collectionGroups.ownerId,
        ownerName: users.displayName,
        createdAt: collectionGroups.createdAt,
        collectionCount: count(collectionGroupMembers.collectionId),
      })
      .from(collectionGroups)
      .leftJoin(users, eq(users.id, collectionGroups.ownerId))
      .leftJoin(
        collectionGroupMembers,
        eq(collectionGroupMembers.groupId, collectionGroups.id),
      )
      .where(eq(collectionGroups.id, groupId))
      .groupBy(collectionGroups.id, users.displayName)
      .limit(1);
    return row ?? null;
  });
}

/** Which groups a collection is filed under (chips on the detail page). */
export function listGroupsForCollection(
  collectionId: string,
): Promise<Array<{ id: string; name: string }>> {
  return withDbRetry(() =>
    getDb()
      .select({ id: collectionGroups.id, name: collectionGroups.name })
      .from(collectionGroupMembers)
      .innerJoin(
        collectionGroups,
        eq(collectionGroups.id, collectionGroupMembers.groupId),
      )
      .where(eq(collectionGroupMembers.collectionId, collectionId))
      .orderBy(asc(sql`lower(${collectionGroups.name})`)),
  );
}

/** Collections NOT yet in the group — the "add to group" picker's options. */
export function listCollectionsNotInGroup(
  groupId: string,
): Promise<Array<{ id: string; name: string }>> {
  return withDbRetry(() =>
    getDb()
      .select({ id: collections.id, name: collections.name })
      .from(collections)
      .where(
        sql`not exists (select 1 from ${collectionGroupMembers} gm
              where gm.group_id = ${groupId}::uuid and gm.collection_id = ${collections.id})`,
      )
      .orderBy(asc(sql`lower(${collections.name})`)),
  );
}

/* -------------------------------------------------------------------------- */
/*  Internal sharing — collection_members                                     */
/* -------------------------------------------------------------------------- */

export interface CollectionMemberRow {
  userId: string;
  email: string;
  displayName: string;
  role: CollectionMemberRole;
  isActive: boolean;
  createdAt: Date;
}

/** Everyone a collection is shared with (the owner is implicit, never a row). */
export function listCollectionMembers(
  collectionId: string,
): Promise<CollectionMemberRow[]> {
  return withDbRetry(() =>
    getDb()
      .select({
        userId: collectionMembers.userId,
        email: users.email,
        displayName: users.displayName,
        role: collectionMembers.role,
        isActive: users.isActive,
        createdAt: collectionMembers.createdAt,
      })
      .from(collectionMembers)
      .innerJoin(users, eq(users.id, collectionMembers.userId))
      .where(eq(collectionMembers.collectionId, collectionId))
      .orderBy(asc(sql`lower(${users.displayName})`)),
  );
}

export interface ShareCandidate {
  id: string;
  email: string;
  displayName: string;
}

/**
 * People the collection can still be shared with: active users who are
 * neither the owner nor already a member. (No self-service registration in
 * this portal — the user list is small and pre-provisioned, so a plain select
 * beats a typeahead.)
 */
export function listShareCandidates(
  collectionId: string,
  ownerId: string | null,
): Promise<ShareCandidate[]> {
  return withDbRetry(() =>
    getDb()
      .select({ id: users.id, email: users.email, displayName: users.displayName })
      .from(users)
      .where(
        and(
          eq(users.isActive, true),
          ownerId ? sql`${users.id} <> ${ownerId}::uuid` : undefined,
          sql`not exists (select 1 from ${collectionMembers} cm
                where cm.collection_id = ${collectionId}::uuid and cm.user_id = ${users.id})`,
        ),
      )
      .orderBy(asc(sql`lower(${users.displayName})`)),
  );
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

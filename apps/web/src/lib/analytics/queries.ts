/**
 * Usage-analytics queries (Task B2) — server-only, read-only Drizzle over the
 * existing audit/analytics tables (download_events, events, shares, assets,
 * users — schema.ts "Audit + analytics"). No new tables, no mutations.
 *
 * Consumers:
 *   /admin/analytics (app/admin/analytics/page.tsx) — the dashboard
 *   /                (app/page.tsx)                 — "Most downloaded" rail
 *
 * Every entry point is wrapped in withDbRetry (lib/db) per the local
 * single-connection PGlite contract. Time windows are computed at query time
 * (30 rolling days, same convention as lib/assets/queries.ts addedSince).
 */

import { and, count, desc, eq, gte, isNotNull, sql } from "drizzle-orm";

import {
  assetSubtypes,
  assetRenditions,
  assets,
  collections,
  downloadEvents,
  events,
  getDb,
  shares,
} from "@kps-dam/core/db";

import { withDbRetry } from "@/lib/db";
import { extBadge, formatDate, thumbUrl } from "@/lib/assets/format";

const WINDOW_DAYS = 30;

function windowStart(): Date {
  return new Date(Date.now() - WINDOW_DAYS * 86_400_000);
}

/* ------------------------------------------------------------------------- */
/*  Totals (stat tiles)                                                      */
/* ------------------------------------------------------------------------- */

export interface AnalyticsTotals {
  /** download_events rows in the last 30 days (all variants). */
  downloads30d: number;
  /** Distinct signed-in users seen in download_events ∪ events, 30 days. */
  activeUsers30d: number;
  /** Sum of shares.view_count — every public share-page open ever. */
  shareOpens: number;
  /** Active assets in the bank. */
  assetCount: number;
  /** Active assets uploaded in the last 30 days. */
  recentUploads30d: number;
}

export async function queryAnalyticsTotals(): Promise<AnalyticsTotals> {
  const since = windowStart();
  const [downloadRows, dlUsers, evUsers, shareRows, assetRows, uploadRows] =
    await withDbRetry(() => {
      const db = getDb();
      return Promise.all([
        db
          .select({ n: count() })
          .from(downloadEvents)
          .where(gte(downloadEvents.createdAt, since)),
        // Distinct ids per table; the cross-table union happens in JS (tiny
        // sets — at most one row per user).
        db
          .selectDistinct({ userId: downloadEvents.userId })
          .from(downloadEvents)
          .where(
            and(gte(downloadEvents.createdAt, since), isNotNull(downloadEvents.userId)),
          ),
        db
          .selectDistinct({ userId: events.userId })
          .from(events)
          .where(and(gte(events.createdAt, since), isNotNull(events.userId))),
        db
          .select({
            opens: sql<number>`coalesce(sum(${shares.viewCount}), 0)`.mapWith(Number),
          })
          .from(shares),
        db.select({ n: count() }).from(assets).where(eq(assets.status, "active")),
        db
          .select({ n: count() })
          .from(assets)
          .where(and(eq(assets.status, "active"), gte(assets.uploadedAt, since))),
      ]);
    });

  const activeIds = new Set<string>();
  for (const row of [...dlUsers, ...evUsers]) {
    if (row.userId !== null) activeIds.add(row.userId);
  }

  return {
    downloads30d: downloadRows[0]?.n ?? 0,
    activeUsers30d: activeIds.size,
    shareOpens: shareRows[0]?.opens ?? 0,
    assetCount: assetRows[0]?.n ?? 0,
    recentUploads30d: uploadRows[0]?.n ?? 0,
  };
}

/* ------------------------------------------------------------------------- */
/*  Downloads per day (bar chart)                                            */
/* ------------------------------------------------------------------------- */

export interface DayCount {
  /** ISO day, UTC ("2026-08-10"). */
  day: string;
  /** Short display label ("10 Aug"). */
  label: string;
  count: number;
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/**
 * One bucket per calendar day (UTC) for the last 30 days, zero-filled so the
 * chart never has gaps. Today is included as the final (partial) bucket.
 */
export async function queryDownloadsPerDay(): Promise<DayCount[]> {
  const since = windowStart();
  const rows = await withDbRetry(() =>
    getDb()
      .select({
        day: sql<string>`to_char(${downloadEvents.createdAt} at time zone 'utc', 'YYYY-MM-DD')`,
        n: count(),
      })
      .from(downloadEvents)
      .where(gte(downloadEvents.createdAt, since))
      .groupBy(sql`1`),
  );

  const byDay = new Map(rows.map((r) => [r.day, r.n]));
  const out: DayCount[] = [];
  const today = new Date();
  for (let i = WINDOW_DAYS - 1; i >= 0; i--) {
    const iso = isoDay(new Date(today.getTime() - i * 86_400_000));
    out.push({ day: iso, label: dayLabel(iso), count: byDay.get(iso) ?? 0 });
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/*  Top downloaded assets                                                    */
/* ------------------------------------------------------------------------- */

export interface TopDownloadItem {
  assetId: string;
  /** 1-based position in the ranking. */
  rank: number;
  title: string;
  assetType: string;
  subtypeLabel: string | null;
  mime: string;
  /** Format badge ("JPG") derived like the asset grid does. */
  ext: string;
  downloads: number;
  /** True when the worker produced a thumb rendition (safe to render). */
  hasThumb: boolean;
  /** /api/files/derivatives/... URL — only meaningful when hasThumb. */
  thumbUrl: string;
}

/**
 * All-time top downloaded active assets, most-downloaded first. Two passes:
 * a grouped count over download_events, then one lookup for titles, subtype
 * labels and thumb availability (LEFT JOIN on the thumb rendition row).
 */
export async function queryTopDownloads(limit = 10): Promise<TopDownloadItem[]> {
  return withDbRetry(async () => {
    const db = getDb();
    const counts = await db
      .select({ assetId: downloadEvents.assetId, n: count() })
      .from(downloadEvents)
      .groupBy(downloadEvents.assetId)
      .orderBy(desc(count()), desc(downloadEvents.assetId))
      .limit(limit * 2); // headroom: archived assets are filtered below

    if (counts.length === 0) return [];

    const rows = await db
      .select({
        id: assets.id,
        title: assets.title,
        assetType: assets.assetType,
        mime: assets.mime,
        originalFilename: assets.originalFilename,
        subtypeLabel: assetSubtypes.label,
        thumbId: assetRenditions.id,
      })
      .from(assets)
      .leftJoin(assetSubtypes, eq(assets.subtypeId, assetSubtypes.id))
      .leftJoin(
        assetRenditions,
        and(eq(assetRenditions.assetId, assets.id), eq(assetRenditions.kind, "thumb")),
      )
      .where(
        and(
          eq(assets.status, "active"),
          sql`${assets.id} in (${sql.join(
            counts.map((c) => sql`${c.assetId}::uuid`),
            sql`, `,
          )})`,
        ),
      );

    const byId = new Map(rows.map((r) => [r.id, r]));
    const out: TopDownloadItem[] = [];
    for (const c of counts) {
      const row = byId.get(c.assetId);
      if (row === undefined) continue; // archived/inbox — not shown
      out.push({
        assetId: row.id,
        rank: out.length + 1,
        title: row.title,
        assetType: row.assetType,
        subtypeLabel: row.subtypeLabel,
        mime: row.mime,
        ext: extBadge(row.originalFilename, row.mime),
        downloads: c.n,
        hasThumb: row.thumbId !== null,
        thumbUrl: thumbUrl(row.id),
      });
      if (out.length === limit) break;
    }
    return out;
  });
}

/* ------------------------------------------------------------------------- */
/*  Downloads by reason category                                             */
/* ------------------------------------------------------------------------- */

export interface ReasonSlice {
  category: string;
  label: string;
  count: number;
  /** 0–1 fraction of the largest slice (drives the bar width). */
  fraction: number;
}

/** Display labels for every reason_category the routes actually write. */
const REASON_LABELS: Record<string, string> = {
  tender: "Tender / bid submission",
  marketing: "Marketing / social media",
  client: "Client request",
  other: "Other",
  direct_url: "Direct file link",
  public_share: "Public share page",
};

/** Downloads by reason_category over the last 30 days, largest first. */
export async function queryReasonBreakdown(): Promise<ReasonSlice[]> {
  const since = windowStart();
  const rows = await withDbRetry(() =>
    getDb()
      .select({ category: downloadEvents.reasonCategory, n: count() })
      .from(downloadEvents)
      .where(gte(downloadEvents.createdAt, since))
      .groupBy(downloadEvents.reasonCategory)
      .orderBy(desc(count())),
  );

  const max = rows[0]?.n ?? 0;
  return rows.map((r) => {
    const category = r.category ?? "unspecified";
    return {
      category,
      label: REASON_LABELS[category] ?? "Unspecified",
      count: r.n,
      fraction: max > 0 ? r.n / max : 0,
    };
  });
}

/* ------------------------------------------------------------------------- */
/*  Share links                                                              */
/* ------------------------------------------------------------------------- */

export interface ShareLinkRow {
  id: string;
  /** Collection name; asset shares fall back to "Asset share". */
  name: string;
  /** First 8 token chars + ellipsis — enough to recognize, never the link. */
  tokenPrefix: string;
  viewCount: number;
  createdLabel: string;
  revoked: boolean;
}

/** Every share link, newest first (388 collections at migration — no paging yet). */
export async function queryShareLinks(limit = 100): Promise<ShareLinkRow[]> {
  const rows = await withDbRetry(() =>
    getDb()
      .select({
        id: shares.id,
        kind: shares.kind,
        token: shares.token,
        viewCount: shares.viewCount,
        createdAt: shares.createdAt,
        revokedAt: shares.revokedAt,
        collectionName: collections.name,
      })
      .from(shares)
      .leftJoin(collections, eq(shares.collectionId, collections.id))
      .orderBy(desc(shares.createdAt), desc(shares.id))
      .limit(limit),
  );

  return rows.map((r) => ({
    id: r.id,
    name: r.collectionName ?? (r.kind === "asset" ? "Asset share" : "Untitled collection"),
    tokenPrefix: `${r.token.slice(0, 8)}…`,
    viewCount: r.viewCount,
    createdLabel: formatDate(r.createdAt),
    revoked: r.revokedAt !== null,
  }));
}

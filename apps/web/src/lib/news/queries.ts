/**
 * News read-side (Task A3) — server-only (drizzle via @kps-dam/core).
 *
 * /news lists PUBLISHED posts (published_at set — null means draft, schema
 * comment); /news/admin lists everything. Hero images resolve through the
 * hero asset's derivative renditions (preview for the article, thumb for
 * cards) served by the standard /api/files route.
 */
import { and, desc, eq, isNotNull, like } from "drizzle-orm";

import { assets, getDb, newsPosts } from "@kps-dam/core/db";

import { withDbRetry } from "../db";
import { fileUrl, formatDate } from "../assets/format";
import { excerptFromBody } from "./markdown";

export interface NewsCard {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  dateLabel: string;
  heroThumbUrl: string | null;
}

export interface NewsArticle {
  id: string;
  slug: string;
  title: string;
  body: string;
  dateLabel: string;
  authorName: string | null;
  heroUrl: string | null;
}

export interface AdminNewsRow {
  id: string;
  slug: string;
  title: string;
  body: string;
  heroAssetId: string | null;
  isPublished: boolean;
  dateLabel: string;
  updatedLabel: string;
}

export interface HeroAssetOption {
  id: string;
  title: string;
}

type PostWithHero = {
  heroAsset: { renditions: Array<{ kind: string; s3Key: string }> } | null;
};

function heroRendition(post: PostWithHero, kinds: string[]): string | null {
  const renditions = post.heroAsset?.renditions ?? [];
  for (const kind of kinds) {
    const hit = renditions.find((r) => r.kind === kind);
    if (hit) return fileUrl(hit.s3Key);
  }
  return null;
}

/** Published posts, newest first — the /news index. */
export function listPublishedNews(): Promise<NewsCard[]> {
  return withDbRetry(async () => {
    const rows = await getDb().query.newsPosts.findMany({
      where: isNotNull(newsPosts.publishedAt),
      orderBy: [desc(newsPosts.publishedAt)],
      with: { heroAsset: { with: { renditions: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      excerpt: excerptFromBody(row.body),
      dateLabel: formatDate(row.publishedAt ?? row.createdAt),
      heroThumbUrl: heroRendition(row, ["thumb", "preview"]),
    }));
  });
}

/** One published article by slug (null → 404). */
export function getPublishedNewsBySlug(slug: string): Promise<NewsArticle | null> {
  return withDbRetry(async () => {
    const row = await getDb().query.newsPosts.findFirst({
      where: eq(newsPosts.slug, slug),
      with: {
        heroAsset: { with: { renditions: true } },
        author: true,
      },
    });
    if (!row || row.publishedAt === null) return null;
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      body: row.body,
      dateLabel: formatDate(row.publishedAt),
      authorName: row.author?.displayName ?? null,
      heroUrl: heroRendition(row, ["preview", "large", "thumb"]),
    };
  });
}

/** Every post (drafts included) for /news/admin, newest first. */
export function listAllNewsForAdmin(): Promise<AdminNewsRow[]> {
  return withDbRetry(async () => {
    const rows = await getDb().query.newsPosts.findMany({
      orderBy: [desc(newsPosts.createdAt)],
    });
    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      body: row.body,
      heroAssetId: row.heroAssetId,
      isPublished: row.publishedAt !== null,
      dateLabel: formatDate(row.publishedAt ?? row.createdAt),
      updatedLabel: formatDate(row.updatedAt),
    }));
  });
}

/**
 * Recent ACTIVE image assets for the hero picker (simple select — task
 * spec). Recency = upload date; 40 keeps the dropdown scannable.
 */
export function listRecentImageAssets(limit = 40): Promise<HeroAssetOption[]> {
  return withDbRetry(() =>
    getDb()
      .select({ id: assets.id, title: assets.title })
      .from(assets)
      .where(and(eq(assets.status, "active"), like(assets.mime, "image/%")))
      .orderBy(desc(assets.uploadedAt))
      .limit(limit),
  );
}

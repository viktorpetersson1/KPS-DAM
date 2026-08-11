/**
 * News seed (Task A3) — one idempotent sample post, invoked by
 * scripts/seed-news.mjs (repo root) and safe to re-run forever.
 *
 * IMPORTANT: this file is executed directly by Node (native type stripping)
 * from the .mjs seed script, so it must stay erasable-TS only, use NO "@/"
 * path aliases and import nothing from Next.js — @kps-dam/core resolves to
 * built dist JS everywhere.
 */
import { eq } from "drizzle-orm";

import { newsPosts, users, type Database } from "@kps-dam/core/db";

export const WELCOME_SLUG = "welcome-to-the-new-kps-world-brand-portal";

const WELCOME_TITLE = "Welcome to the new KPS World Brand Portal";

const WELCOME_BODY = `The KPS World Brand Portal has a new home — built in-house, for KPS and Mart, and designed to feel instantly familiar to everyone who used the previous portal.

## What you'll find

Everything lives where it always did: the full asset bank with faceted filters and search, curated collections with shareable client links, and the upload tools for contributors. Photography, presentations, documents, video and brand artwork are all here, organised by company, project, campaign, location and year.

## What's better

The new platform is faster, searches are more forgiving of typos, and sharing with clients keeps the same simple links you're used to. External partners can send us material through the public "Share your files" page — submissions land in a moderated inbox before they join the library, so the bank stays clean.

## Questions or feedback

Spot something missing, or have an idea for the portal? Drop the marketing team a line — this platform is ours now, which means it can grow in whatever direction the work needs.`;

export interface SeedNewsResult {
  created: boolean;
  slug: string;
}

/**
 * Insert the welcome post if (and only if) its slug is absent. Published
 * immediately; authored by the first admin user when one exists.
 */
export async function seedNewsWelcomePost(db: Database): Promise<SeedNewsResult> {
  const existing = await db
    .select({ id: newsPosts.id })
    .from(newsPosts)
    .where(eq(newsPosts.slug, WELCOME_SLUG))
    .limit(1);
  if (existing.length > 0) {
    return { created: false, slug: WELCOME_SLUG };
  }

  const admins = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, "admin"))
    .limit(1);

  await db.insert(newsPosts).values({
    slug: WELCOME_SLUG,
    title: WELCOME_TITLE,
    body: WELCOME_BODY,
    authorId: admins[0]?.id ?? null,
    publishedAt: new Date(),
  });
  return { created: true, slug: WELCOME_SLUG };
}

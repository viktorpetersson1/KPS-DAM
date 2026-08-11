/**
 * /news — portal news index (Task A3; PLAN.md Part 1 "Portal CMS": News
 * articles). Session-gated by the default-deny middleware (no exemption).
 *
 * House card style: white cards, subtle borders, serif titles, hero image
 * (hero asset's thumb/preview rendition) with the navy-gradient fallback
 * used across the portal. Admins get a quiet link to /news/admin.
 */
import type { Metadata } from "next";
import Link from "next/link";

import { auth } from "@/auth";
import { listPublishedNews, type NewsCard } from "@/lib/news/queries";

import "./news.css";

export const metadata: Metadata = {
  title: "News — KPS World Brand Portal",
};

export const dynamic = "force-dynamic";

export default async function NewsPage() {
  const session = await auth();
  const isAdmin = session?.user?.role === "admin";

  let posts: NewsCard[] = [];
  let dbDown = false;
  try {
    posts = await listPublishedNews();
  } catch (error) {
    console.error("[/news] query failed:", error);
    dbDown = true;
  }

  return (
    <main className="container nw-page">
      <div className="nw-head">
        <h1 className="nw-title">News</h1>
        {isAdmin && (
          <Link href="/news/admin" className="nav-link">
            Manage posts
          </Link>
        )}
      </div>

      {dbDown ? (
        <div className="nw-empty">
          The database is not reachable — start it with <code>npm run db:up</code> and
          reload.
        </div>
      ) : posts.length === 0 ? (
        <div className="nw-empty">No news yet — check back soon.</div>
      ) : (
        <div className="nw-grid">
          {posts.map((post) => (
            <Link key={post.id} href={`/news/${post.slug}`} className="nw-card">
              <div
                className="nw-card__media"
                style={
                  post.heroThumbUrl
                    ? { backgroundImage: `url(${post.heroThumbUrl})` }
                    : undefined
                }
              />
              <div className="nw-card__body">
                <span className="nw-kicker">{post.dateLabel}</span>
                <h2 className="nw-card__title">{post.title}</h2>
                {post.excerpt !== "" && (
                  <p className="nw-card__excerpt">{post.excerpt}</p>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}

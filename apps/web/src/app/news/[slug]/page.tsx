/**
 * /news/[slug] — article page (Task A3). Session-gated by the default-deny
 * middleware. Body is markdown-ish plain text rendered by the tiny parser in
 * lib/news/markdown (## headings + paragraphs only, no dependency, no HTML
 * interpretation). Unknown or draft slugs 404.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";

import { getPublishedNewsBySlug } from "@/lib/news/queries";
import { parseNewsBody } from "@/lib/news/markdown";

import "../news.css";

export const dynamic = "force-dynamic";

/** Dedupe the loader between generateMetadata and the page render. */
const loadArticle = cache(getPublishedNewsBySlug);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const article = await loadArticle(slug).catch(() => null);
  return {
    title: article
      ? `${article.title} — KPS World Brand Portal`
      : "News — KPS World Brand Portal",
  };
}

export default async function NewsArticlePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const article = await loadArticle(slug).catch(() => null);
  if (!article) notFound();

  const blocks = parseNewsBody(article.body);

  return (
    <main className="container nw-page">
      <article className="nw-article">
        <Link href="/news" className="nw-back">
          ← All news
        </Link>

        {article.heroUrl && (
          <div
            className="nw-article__hero"
            style={{ backgroundImage: `url(${article.heroUrl})` }}
            role="img"
            aria-label={article.title}
          />
        )}

        <span className="nw-kicker">
          {article.dateLabel}
          {article.authorName ? ` · ${article.authorName}` : ""}
        </span>
        <h1 className="nw-article__title">{article.title}</h1>

        <div className="nw-article__body">
          {blocks.map((block, i) =>
            block.type === "h2" ? (
              <h2 key={i}>{block.text}</h2>
            ) : (
              <p key={i}>{block.text}</p>
            ),
          )}
        </div>
      </article>
    </main>
  );
}

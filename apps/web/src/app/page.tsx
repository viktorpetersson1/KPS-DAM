/**
 * Homepage — Bynder-parity landing (PLAN.md Part 1 "Portal CMS"):
 * hero (navy gradient stand-in for the carousel imagery, centered search,
 * Albra 48px welcome) + curated quick-link card grid.
 *
 * Cards come from `homepage_cards` (@kps-dam/core) when a database is
 * reachable; otherwise — no DATABASE_URL, Postgres container still starting,
 * schema not migrated yet — the page falls back to six static placeholder
 * cards so the shell always renders. The route is dynamic anyway (the Header
 * reads the session), so no DB access happens at build time.
 */
import Link from "next/link";

import { getDb } from "@kps-dam/core/db";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { cx } from "@/lib/design";

interface QuickLinkCard {
  key: string;
  title: string;
  company: "kps" | "mart";
  href: string;
}

/** Mirrors the curated cards observed on the live portal (audit 2026-08-10). */
const PLACEHOLDER_CARDS: QuickLinkCard[] = [
  { key: "mart-brand-guidelines", title: "Mart brand guidelines", company: "mart", href: "/collections" },
  { key: "mart-people", title: "Mart people", company: "mart", href: "/collections" },
  { key: "kps-projects", title: "KPS projects", company: "kps", href: "/collections" },
  { key: "kps-brand-elements", title: "KPS brand elements", company: "kps", href: "/collections" },
  { key: "kps-powerpoint", title: "KPS PowerPoint", company: "kps", href: "/collections" },
  { key: "share-your-files", title: "Share your files", company: "kps", href: "/share-files" },
];

async function loadQuickLinks(): Promise<QuickLinkCard[]> {
  if (!process.env.DATABASE_URL) {
    return PLACEHOLDER_CARDS;
  }
  try {
    const db = getDb();
    const rows = await db.query.homepageCards.findMany({
      where: (cards, { eq }) => eq(cards.isVisible, true),
      orderBy: (cards, { asc }) => [asc(cards.company), asc(cards.position)],
      with: { collection: true },
    });
    if (rows.length === 0) {
      return PLACEHOLDER_CARDS;
    }
    return rows.map((row) => ({
      key: row.id,
      // `title` is the optional per-card override; default is the collection name.
      title: row.title ?? row.collection.name,
      company: row.company,
      href: `/collections/${row.collectionId}`,
    }));
  } catch {
    // Graceful: DB unreachable/unmigrated must never blank the homepage.
    return PLACEHOLDER_CARDS;
  }
}

export default async function HomePage() {
  const cards = await loadQuickLinks();

  return (
    <main>
      <section className="hero">
        <div className="container">
          <h1 className="hero__title">Welcome to our brand portal</h1>
          <p className="hero__subtitle">
            Find, download and share KPS and Mart brand assets — photography,
            guidelines, templates, videos and more.
          </p>
          <form action="/media" method="get" className="search-box hero__search" role="search">
            <svg
              className="search-box__icon"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="M11 11l3.5 3.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
            <input
              type="search"
              name="q"
              placeholder="Search assets"
              aria-label="Search assets"
              className="input search-box__input"
              autoComplete="off"
            />
          </form>
          {/* Inverse (white) variant: the token-navy primary would vanish on
              the navy hero; below the fold primaries stay navy. */}
          <Button href="/media" variant="inverse" size="lg">
            Go to all assets
          </Button>
        </div>
      </section>

      <section className="quick-links" aria-labelledby="quick-links-title">
        <div className="container">
          <h2 id="quick-links-title" className="section-title">
            Quick links
          </h2>
          <div className="card-grid">
            {cards.map((card) => (
              <Link key={card.key} href={card.href} className="link-card">
                <span
                  className={cx(
                    "link-card__media",
                    card.company === "mart" && "link-card__media--mart",
                  )}
                >
                  <span className="link-card__title">{card.title}</span>
                </span>
                <span className="link-card__meta">
                  <Badge>{card.company === "kps" ? "KPS" : "Mart"}</Badge>
                  <span>View →</span>
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}

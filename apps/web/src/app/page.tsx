/**
 * Homepage (Viktor, 2026-08-11 — running order settled in /mockup variant B):
 *
 *   hero carousel (shortened) → action bar (search + 3 icon CTAs)
 *   1. Brand guidelines      — reference cards
 *   2. Templates and packs   — reference cards
 *   3. Projects              — photo rail
 *   4. What's new?           — live: latest uploads
 *   5. Most downloaded       — live: top download_events (hidden when empty)
 *
 * Sections 1–3 are curated: they link into /media with label filters, which
 * stay valid across environments (no hard-coded ids). Sections 4–5 read the
 * database and degrade to nothing if it is unreachable — the page must never
 * blank because of a feed.
 */
import Link from "next/link";

import { ActionBar } from "@/components/home/ActionBar";
import { CardRow } from "@/components/home/CardRow";
import { HeroCarousel } from "@/components/home/HeroCarousel";
import { queryTopDownloads, type TopDownloadItem } from "@/lib/analytics/queries";
import { queryWhatsNew, type WhatsNewItem } from "@/lib/home/queries";

interface RefCard {
  key: string;
  title: string;
  caption: string;
  tag: string;
  href: string;
  image?: string;
}

const GUIDELINES: RefCard[] = [
  {
    key: "kps-guidelines",
    title: "KPS brand guidelines",
    caption: "Bringing our brand to life",
    tag: "PDF",
    href: "/media?subtype=Brand+Guideline&company=KPS",
    image: "/brand/hero-4.jpg",
  },
  {
    key: "mart-guidelines",
    title: "Mart® brand guidelines",
    caption: "How to apply the Mart brand",
    tag: "PDF",
    href: "/media?subtype=Brand+Guideline&company=Mart",
    image: "/brand/card-people.webp",
  },
  {
    key: "logos",
    title: "Logos & brand marks",
    caption: "KPS and Mart, all formats",
    tag: "Corporate Logo",
    href: "/media?subtype=Corporate+Logo",
  },
  {
    key: "devices",
    title: "Colours & brand devices",
    caption: "Palette and graphic elements",
    tag: "Brand Device",
    href: "/media?subtype=Brand+Device",
  },
];

const TEMPLATES: RefCard[] = [
  {
    key: "powerpoint",
    title: "PowerPoint",
    caption: "Company profiles & decks",
    tag: "Presentation",
    href: "/media?type=Presentation",
    image: "/brand/hero-2.jpg",
  },
  {
    key: "documents",
    title: "Word & documents",
    caption: "Reports, proposals, forms",
    tag: "Document",
    href: "/media?type=Document",
  },
  {
    key: "letterheads",
    title: "Letterheads",
    caption: "Official stationery",
    tag: "Letterhead",
    href: "/media?subtype=Letterhead",
  },
  {
    key: "screens",
    title: "Screens & digital",
    caption: "Office screens, banners",
    tag: "Horizontal Screen",
    href: "/media?subtype=Horizontal+Screen",
    image: "/brand/hero.jpg",
  },
];

const PROJECTS: RefCard[] = [
  {
    key: "project-photography",
    title: "Project photography",
    caption: "Interiors from delivered projects",
    tag: "6,306",
    href: "/media?subtype=Project+Photography",
    image: "/brand/card-projects.webp",
  },
  {
    key: "all-photography",
    title: "All photography",
    caption: "The full photo library",
    tag: "10,162",
    href: "/media?type=Photography",
    image: "/brand/hero.jpg",
  },
  {
    key: "site-progress",
    title: "On-site & progress",
    caption: "Site staff and progress shots",
    tag: "411",
    href: "/media?subtype=Site+Staff+Photography",
    image: "/brand/hero-3.jpg",
  },
  {
    key: "hospitality",
    title: "Hospitality & amenity",
    caption: "Cafés, lounges and breakout",
    tag: "Project Photography",
    href: "/media?subtype=Project+Photography",
    image: "/brand/hero-2.jpg",
  },
];

const PEOPLE: RefCard[] = [
  {
    key: "staff",
    title: "Staff photography",
    caption: "Portraits & team photos",
    tag: "761",
    href: "/media?subtype=Staff+Photography",
    image: "/brand/card-people.webp",
  },
  {
    key: "events",
    title: "Company events",
    caption: "Celebrations & campaigns",
    tag: "2,351",
    href: "/media?subtype=Event+Photography",
    image: "/brand/hero-5.jpg",
  },
  {
    key: "site-teams",
    title: "Site teams",
    caption: "The people on our projects",
    tag: "411",
    href: "/media?subtype=Site+Staff+Photography",
    image: "/brand/hero-3.jpg",
  },
  {
    key: "kps-events",
    title: "KPS events",
    caption: "Talks, awards and community",
    tag: "1,409",
    href: "/media?subtype=KPS+Event",
  },
];

async function loadWhatsNew(): Promise<WhatsNewItem[]> {
  try {
    return await queryWhatsNew(12);
  } catch {
    return [];
  }
}

async function loadMostDownloaded(): Promise<TopDownloadItem[]> {
  try {
    return await queryTopDownloads(12);
  } catch {
    return [];
  }
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

const MIME_BADGES: Record<string, string> = {
  "image/jpeg": "JPG",
  "image/png": "PNG",
  "image/webp": "WEBP",
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
  "video/mp4": "MP4",
  "video/quicktime": "MOV",
  "application/postscript": "AI",
  "application/x-indesign": "INDD",
};

function formatBadge(mime: string, assetType: string): string {
  return MIME_BADGES[mime] ?? assetType.toUpperCase().slice(0, 5);
}

/**
 * Section header. The heading itself is the link to the full set (Viktor
 * 2026-08-11) — the separate right-hand "All guidelines →" links are gone;
 * one target per section, no duplicate affordance.
 */
function SectionHead({
  id,
  title,
  blurb,
  href,
}: {
  id: string;
  title: string;
  blurb: string;
  href: string;
}) {
  return (
    <div className="container">
      <div className="home-section__head">
        <div>
          <h2 id={id} className="section-title">
            <Link href={href} className="section-title__link">
              {title}
              <span className="section-title__arrow" aria-hidden="true">
                →
              </span>
            </Link>
          </h2>
          <p className="home-section__blurb">{blurb}</p>
        </div>
      </div>
    </div>
  );
}

/** Reference row (mockup variant B): 16:9 card, serif title over the image. */
function RefRow({ items }: { items: RefCard[] }) {
  return (
    <div className="container container--row">
      <CardRow>
        {items.map((card) => (
          <Link key={card.key} href={card.href} className="ref-card">
            <span
              className={`ref-card__media${card.image ? " ref-card__media--photo" : ""}`}
              style={card.image ? { backgroundImage: `url(${card.image})` } : undefined}
            >
              <span className="ref-card__title">{card.title}</span>
            </span>
            <span className="ref-card__meta">
              <span>{card.caption}</span>
              <span className="ref-card__tag">{card.tag}</span>
            </span>
          </Link>
        ))}
      </CardRow>
    </div>
  );
}

export default async function HomePage() {
  const [whatsNew, mostDownloaded] = await Promise.all([loadWhatsNew(), loadMostDownloaded()]);

  return (
    <main>
      <HeroCarousel />
      <ActionBar />

      <section className="home-section" aria-labelledby="section-guidelines">
        <SectionHead
          id="section-guidelines"
          title="Brand guidelines"
          blurb="How to apply the KPS and Mart brands — the source of truth."
          href="/media?subtype=Brand+Guideline"
        />
        <RefRow items={GUIDELINES} />
      </section>

      <section className="home-section" aria-labelledby="section-templates">
        <SectionHead
          id="section-templates"
          title="Templates and packs"
          blurb="Approved documents to start from — never rebuild the basics."
          href="/media?type=Document"
        />
        <RefRow items={TEMPLATES} />
      </section>

      <section className="home-section" aria-labelledby="section-projects">
        <SectionHead
          id="section-projects"
          title="Projects"
          blurb="Completed fit-out photography, ready for tenders and case studies."
          href="/media?type=Photography"
        />
        <RefRow items={PROJECTS} />
      </section>

      <section className="home-section" aria-labelledby="section-people">
        <SectionHead
          id="section-people"
          title="People"
          blurb="The teams behind the work — portraits, site teams and events."
          href="/media?subtype=Staff+Photography"
        />
        <RefRow items={PEOPLE} />
      </section>

      {whatsNew.length > 0 && (
        <section className="home-section" aria-labelledby="section-whats-new">
          <SectionHead
            id="section-whats-new"
            title="What's new?"
            blurb="The latest photography, documents and brand assets as they land."
            href="/media?sort=added&dir=desc"
          />
          <div className="container container--row">
            <CardRow>
              {whatsNew.map((item) => (
                <Link key={item.id} href={`/media?mediaId=${item.id}`} className="asset-tile">
                  <span className="asset-tile__thumb asset-tile__thumb--placeholder">
                    <span className="asset-tile__format">
                      {formatBadge(item.mime, item.assetType)}
                    </span>
                    {item.isFresh && <span className="asset-tile__new">NEW</span>}
                  </span>
                  <span className="asset-tile__title">{item.title}</span>
                  <span className="asset-tile__meta">
                    {item.subtype ?? item.assetType} · {formatDate(item.uploadedAt)}
                  </span>
                </Link>
              ))}
            </CardRow>
          </div>
        </section>
      )}

      {mostDownloaded.length > 0 && (
        <section className="home-section" aria-labelledby="section-most-downloaded">
          <SectionHead
            id="section-most-downloaded"
            title="Most downloaded"
            blurb="What the team reaches for most often."
            href="/admin/analytics"
          />
          <div className="container container--row">
            <CardRow>
              {mostDownloaded.map((item) => (
                <Link
                  key={item.assetId}
                  href={`/media?mediaId=${item.assetId}`}
                  className="asset-tile"
                >
                  <span className="asset-tile__thumb asset-tile__thumb--placeholder">
                    <span className="asset-tile__format">{item.ext}</span>
                    {item.rank <= 3 && <span className="asset-tile__new">#{item.rank}</span>}
                  </span>
                  <span className="asset-tile__title">{item.title}</span>
                  <span className="asset-tile__meta">
                    {item.subtypeLabel ?? "Asset"} · {item.downloads} downloads
                  </span>
                </Link>
              ))}
            </CardRow>
          </div>
        </section>
      )}
    </main>
  );
}

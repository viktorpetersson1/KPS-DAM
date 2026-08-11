/**
 * Homepage — presentation landing, round 2 (Viktor, 2026-08-10):
 *
 *   1. Hero carousel — five rolling slides (kpsworld.com style): welcome +
 *      search, then purpose / identity / heritage / values over real
 *      project photography.
 *   2. Quick actions — upload, new collection, logo pack, guidelines,
 *      request-an-asset.
 *   3. "What's new?" — Netflix-style rail of the latest uploads (live DB
 *      query; on the real portal this feed runs ~1,800 uploads/year).
 *   4. Curated rails: Projects / Templates / Brand Guidelines / People —
 *      horizontal card rows, no dead whitespace on wide screens.
 *
 * Card links target /media label-filter URLs (stable across environments).
 */
import Link from "next/link";

import { CardRow } from "@/components/home/CardRow";
import { HeroCarousel } from "@/components/home/HeroCarousel";
import { QuickActions } from "@/components/home/QuickActions";
import { queryTopDownloads, type TopDownloadItem } from "@/lib/analytics/queries";
import { queryWhatsNew, type WhatsNewItem } from "@/lib/home/queries";
import { cx } from "@/lib/design";

interface SectionCard {
  key: string;
  title: string;
  caption: string;
  href: string;
  image?: string;
  brand?: "kps" | "mart";
}

interface HomeSection {
  key: string;
  title: string;
  blurb: string;
  cards: SectionCard[];
}

const SECTIONS: HomeSection[] = [
  {
    key: "projects",
    title: "Projects",
    blurb: "Completed fit-out photography, ready for tenders and case studies.",
    cards: [
      {
        key: "project-photography",
        title: "Project photography",
        caption: "Interiors from delivered projects",
        href: "/media?subtype=Project+Photography",
        image: "/brand/card-projects.webp",
      },
      {
        key: "all-photography",
        title: "All photography",
        caption: "The full photo library",
        href: "/media?type=Photography",
        image: "/brand/hero.jpg",
      },
      {
        key: "site-progress",
        title: "On-site & progress",
        caption: "Site staff and progress shots",
        href: "/media?subtype=Site+Staff+Photography",
        image: "/brand/hero-3.jpg",
      },
      {
        key: "skyline",
        title: "Hospitality & amenity",
        caption: "Cafés, lounges and breakout",
        href: "/media?subtype=Project+Photography",
        image: "/brand/hero-2.jpg",
      },
    ],
  },
  {
    key: "templates",
    title: "Templates",
    blurb: "Approved documents to start from — never rebuild the basics.",
    cards: [
      {
        key: "powerpoint",
        title: "PowerPoint",
        caption: "Company profiles & decks",
        href: "/media?type=Presentation",
        brand: "kps",
      },
      {
        key: "documents",
        title: "Word & documents",
        caption: "Reports, proposals, forms",
        href: "/media?type=Document",
        brand: "kps",
      },
      {
        key: "letterheads",
        title: "Letterheads",
        caption: "Official stationery",
        href: "/media?subtype=Letterhead",
        brand: "mart",
      },
      {
        key: "screens",
        title: "Screens & digital",
        caption: "Office screens, banners",
        href: "/media?subtype=Horizontal+Screen",
        brand: "kps",
      },
    ],
  },
  {
    key: "guidelines",
    title: "Brand Guidelines",
    blurb: "How to apply the KPS and Mart brands — the source of truth.",
    cards: [
      {
        key: "kps-guidelines",
        title: "KPS brand guidelines",
        caption: "Bringing our brand to life",
        href: "/media?subtype=Brand+Guideline&company=KPS",
        brand: "kps",
      },
      {
        key: "mart-guidelines",
        title: "Mart® brand guidelines",
        caption: "How to apply the Mart brand",
        href: "/media?subtype=Brand+Guideline&company=Mart",
        brand: "mart",
      },
      {
        key: "logos",
        title: "Logos & brand elements",
        caption: "Marks, devices and colours",
        href: "/media?subtype=Corporate+Logo",
        brand: "kps",
      },
      {
        key: "devices",
        title: "Brand devices",
        caption: "Frames and graphic elements",
        href: "/media?subtype=Brand+Device",
        brand: "mart",
      },
    ],
  },
  {
    key: "people",
    title: "People",
    blurb: "The teams behind the work — staff portraits and company events.",
    cards: [
      {
        key: "staff",
        title: "Staff photography",
        caption: "Portraits & team photos",
        href: "/media?subtype=Staff+Photography",
        image: "/brand/card-people.webp",
      },
      {
        key: "events",
        title: "Events",
        caption: "Company events & campaigns",
        href: "/media?subtype=Event+Photography",
        image: "/brand/hero-5.jpg",
      },
      {
        key: "site-staff",
        title: "Site teams",
        caption: "The people on our projects",
        href: "/media?subtype=Site+Staff+Photography",
        brand: "kps",
      },
    ],
  },
];

async function loadWhatsNew(): Promise<WhatsNewItem[]> {
  try {
    return await queryWhatsNew(12);
  } catch {
    return []; // DB down must never blank the homepage.
  }
}

/**
 * "Most downloaded" rail (Task B2): top downloaded assets, all time. Empty
 * when download_events has no rows yet — the section simply doesn't render
 * (same graceful no-DB fallback as What's new).
 */
async function loadMostDownloaded(): Promise<TopDownloadItem[]> {
  try {
    return await queryTopDownloads(12);
  } catch {
    return []; // DB down must never blank the homepage.
  }
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** Short format label for the What's-new placeholder tiles. */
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

export default async function HomePage() {
  const [whatsNew, mostDownloaded] = await Promise.all([
    loadWhatsNew(),
    loadMostDownloaded(),
  ]);

  return (
    <main>
      <HeroCarousel />
      <QuickActions />

      {whatsNew.length > 0 && (
        <section className="home-section" aria-labelledby="section-whats-new">
          <div className="container">
            <div className="home-section__head">
              <div>
                <h2 id="section-whats-new" className="section-title">
                  What&rsquo;s new?
                </h2>
                <p className="home-section__blurb">
                  The latest photography, documents and brand assets as they land.
                </p>
              </div>
            </div>
          </div>
          <div className="container container--row">
            <CardRow>
              {whatsNew.map((item) => (
                // Clean navy placeholder tiles (Viktor 2026-08-10) — real
                // thumbnails return once live content replaces test data.
                <Link
                  key={item.id}
                  href={`/media?mediaId=${item.id}`}
                  className="asset-tile"
                >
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
          <div className="container">
            <div className="home-section__head">
              <div>
                <h2 id="section-most-downloaded" className="section-title">
                  Most downloaded
                </h2>
                <p className="home-section__blurb">
                  What the team reaches for most — straight from the download log.
                </p>
              </div>
            </div>
          </div>
          <div className="container container--row">
            <CardRow>
              {mostDownloaded.map((item) => (
                // Same placeholder-tile treatment as What's new; the subtle
                // hairline pill carries the rank for the top three.
                <Link
                  key={item.assetId}
                  href={`/media?mediaId=${item.assetId}`}
                  className="asset-tile"
                >
                  <span className="asset-tile__thumb asset-tile__thumb--placeholder">
                    <span className="asset-tile__format">
                      {formatBadge(item.mime, item.assetType)}
                    </span>
                    {item.rank <= 3 && (
                      <span className="asset-tile__new">#{item.rank}</span>
                    )}
                  </span>
                  <span className="asset-tile__title">{item.title}</span>
                  <span className="asset-tile__meta">
                    {item.subtypeLabel ?? item.assetType} · {item.downloads}{" "}
                    {item.downloads === 1 ? "download" : "downloads"}
                  </span>
                </Link>
              ))}
            </CardRow>
          </div>
        </section>
      )}

      {SECTIONS.map((section) => (
        <section
          key={section.key}
          className="home-section"
          aria-labelledby={`section-${section.key}`}
        >
          <div className="container">
            <div className="home-section__head">
              <div>
                <h2 id={`section-${section.key}`} className="section-title">
                  {section.title}
                </h2>
                <p className="home-section__blurb">{section.blurb}</p>
              </div>
            </div>
          </div>
          <div className="container container--row">
            <CardRow>
              {section.cards.map((card) => (
                <Link key={card.key} href={card.href} className="link-card link-card--row">
                  <span
                    className={cx(
                      "link-card__media",
                      card.image && "link-card__media--photo",
                      !card.image && card.brand === "mart" && "link-card__media--mart",
                    )}
                    style={
                      card.image ? { backgroundImage: `url(${card.image})` } : undefined
                    }
                  >
                    <span className="link-card__title">{card.title}</span>
                  </span>
                  <span className="link-card__meta">
                    <span>{card.caption}</span>
                    <span aria-hidden="true">→</span>
                  </span>
                </Link>
              ))}
            </CardRow>
          </div>
        </section>
      ))}
    </main>
  );
}

/**
 * Homepage — presentation-ready landing (Viktor, 2026-08-10):
 * real photography in the hero (UBS project shoot, served from /public/brand),
 * and the quick-link jumble replaced by four curated sub-sections:
 *
 *   Projects        — project photography, filtered straight into the bank
 *   Templates       — PowerPoint, Word, letterheads (typographic navy cards)
 *   Brand Guidelines— the KPS + Mart guideline documents
 *   People          — staff, site-staff and event photography
 *
 * Card links target /media filter URLs (label params — stable across
 * environments, no hard-coded ids). Photo cards use stills exported from the
 * real ingested assets; typographic cards use the navy ground with Albra-stack
 * serif titles, matching the dark cards on the live Bynder portal.
 */
import Link from "next/link";

import { Button } from "@/components/ui/Button";
import { cx } from "@/lib/design";

interface SectionCard {
  key: string;
  title: string;
  caption: string;
  href: string;
  /** Photo cards carry a background image; typographic cards a navy ground. */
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
        brand: "kps",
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
        brand: "mart",
      },
    ],
  },
];

export default function HomePage() {
  return (
    <main>
      <section className="hero hero--photo">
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
            <div className="card-grid">
              {section.cards.map((card) => (
                <Link key={card.key} href={card.href} className="link-card">
                  <span
                    className={cx(
                      "link-card__media",
                      card.image && "link-card__media--photo",
                      !card.image && card.brand === "mart" && "link-card__media--mart",
                    )}
                    style={
                      card.image
                        ? { backgroundImage: `url(${card.image})` }
                        : undefined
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
            </div>
          </div>
        </section>
      ))}
    </main>
  );
}

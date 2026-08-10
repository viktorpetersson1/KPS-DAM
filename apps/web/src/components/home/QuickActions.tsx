/**
 * Quick actions strip (Viktor, 2026-08-10) — the things people come to a
 * brand portal to DO, one click from the landing page. Server-component safe.
 *
 * Icons: one consistent thin-line set — 24px grid, 1.5 stroke, round caps,
 * minimal geometry (cleanliness pass per Viktor). Logo pack carries the real
 * KPS diamond brandmark cropped from the official lockup.
 *
 * Wired now: Upload media, New collection, Logo pack, Brand guidelines,
 * Request an asset (email to the brand team). Candidates once their features
 * land: "Share files with KPS" (public dropzone), "Download brand pack",
 * "Report a brand issue".
 */
import Link from "next/link";

interface Action {
  key: string;
  label: string;
  caption: string;
  href: string;
  icon: React.ReactNode;
  external?: boolean;
}

const line = {
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  fill: "none",
};

const ACTIONS: Action[] = [
  {
    key: "upload",
    label: "Upload media",
    caption: "Add new photography or files",
    href: "/upload",
    // Arrow rising from a baseline — minimal upload glyph.
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 16V6" {...line} />
        <path d="m8 10 4-4 4 4" {...line} />
        <path d="M5 20h14" {...line} />
      </svg>
    ),
  },
  {
    key: "collection",
    label: "New collection",
    caption: "Curate and share a set",
    href: "/collections",
    // Plus in a rounded square — one shape, no stacked-rect clutter.
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4.5" y="4.5" width="15" height="15" rx="3" {...line} />
        <path d="M12 9.5v5M9.5 12h5" {...line} />
      </svg>
    ),
  },
  {
    key: "logos",
    label: "Logo pack",
    caption: "Official KPS & Mart marks",
    href: "/media?subtype=Corporate+Logo",
    // The real KPS brandmark (cropped from the official horizontal lockup).
    icon: (
      // eslint-disable-next-line @next/next/no-img-element -- 3KB static PNG
      <img
        src="/brand/kps-brandmark.png"
        alt=""
        style={{ height: 24, width: "auto", display: "block" }}
      />
    ),
  },
  {
    key: "guidelines",
    label: "Brand guidelines",
    caption: "How to apply the brands",
    href: "/media?subtype=Brand+Guideline",
    // Open book — reads as "guidelines" at a glance.
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 7c-1.8-1.4-4.6-1.6-7-.6v11.2c2.4-1 5.2-.8 7 .6 1.8-1.4 4.6-1.6 7-.6V6.4c-2.4-1-5.2-.8-7 .6Z" {...line} />
        <path d="M12 7v11.2" {...line} />
      </svg>
    ),
  },
  {
    key: "request",
    label: "Request an asset",
    caption: "Can't find it? Ask the brand team",
    href: "mailto:marketing@kpsworld.com?subject=Brand%20portal%20asset%20request",
    external: true,
    // Envelope, single outline + flap.
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="6.5" width="16" height="11" rx="2" {...line} />
        <path d="m5.5 8.5 6.5 5 6.5-5" {...line} />
      </svg>
    ),
  },
];

export function QuickActions() {
  return (
    <section className="quick-actions" aria-label="Quick actions">
      <div className="container quick-actions__row">
        {ACTIONS.map((action) =>
          action.external ? (
            <a key={action.key} href={action.href} className="quick-action">
              <span className="quick-action__icon">{action.icon}</span>
              <span>
                <span className="quick-action__label">{action.label}</span>
                <span className="quick-action__caption">{action.caption}</span>
              </span>
            </a>
          ) : (
            <Link key={action.key} href={action.href} className="quick-action">
              <span className="quick-action__icon">{action.icon}</span>
              <span>
                <span className="quick-action__label">{action.label}</span>
                <span className="quick-action__caption">{action.caption}</span>
              </span>
            </Link>
          ),
        )}
      </div>
    </section>
  );
}

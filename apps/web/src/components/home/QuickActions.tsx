/**
 * Quick actions strip (Viktor, 2026-08-10) — the things people come to a
 * brand portal to DO, one click from the landing page. Server-component safe.
 *
 * Wired now: Upload media, New collection, Logo pack, Brand guidelines,
 * Request an asset (email to the brand team). Candidates once their features
 * land: "Share files with KPS" (public dropzone), "Download brand pack"
 * (zip bundle), "Report an issue".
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

const stroke = { stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, fill: "none" };

const ACTIONS: Action[] = [
  {
    key: "upload",
    label: "Upload media",
    caption: "Add new photography or files",
    href: "/upload",
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 16V4m0 0 4.5 4.5M12 4 7.5 8.5" {...stroke} />
        <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" {...stroke} />
      </svg>
    ),
  },
  {
    key: "collection",
    label: "New collection",
    caption: "Curate and share a set",
    href: "/collections",
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="7" width="13" height="13" rx="1.5" {...stroke} />
        <path d="M8 7V5.5A1.5 1.5 0 0 1 9.5 4H19a1.5 1.5 0 0 1 1.5 1.5V15a1.5 1.5 0 0 1-1.5 1.5H17" {...stroke} />
        <path d="M10.5 13.5h6M13.5 10.5v6" {...stroke} />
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
      <img src="/brand/kps-brandmark.png" alt="" width={22} height={23} />
    ),
  },
  {
    key: "guidelines",
    label: "Brand guidelines",
    caption: "How to apply the brands",
    href: "/media?subtype=Brand+Guideline",
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 5.5A1.5 1.5 0 0 1 6.5 4h11A1.5 1.5 0 0 1 19 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5Z" {...stroke} />
        <path d="M9 8.5h6M9 12h6M9 15.5h3.5" {...stroke} />
      </svg>
    ),
  },
  {
    key: "request",
    label: "Request an asset",
    caption: "Can't find it? Ask the brand team",
    href: "mailto:marketing@kpsworld.com?subject=Brand%20portal%20asset%20request",
    external: true,
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="6" width="16" height="12" rx="1.5" {...stroke} />
        <path d="m5 7.5 7 5.5 7-5.5" {...stroke} />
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

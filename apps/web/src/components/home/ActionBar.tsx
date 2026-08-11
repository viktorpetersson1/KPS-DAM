"use client";

/**
 * Homepage action bar (Viktor, 2026-08-11) — replaces the five labelled
 * quick-action cards with one compact row: a search field plus three
 * icon-only buttons (upload media, new collection, request an asset).
 *
 * Icon-only means the labels live in `aria-label` + `title`, so the row stays
 * quiet without becoming a guessing game for screen readers or new starters.
 * Upload opens the shared modal via the OPEN_UPLOAD_EVENT window event rather
 * than navigating.
 */
import Link from "next/link";

import { OPEN_UPLOAD_EVENT } from "@/components/shell/UploadModal";

const stroke = {
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  fill: "none",
};

export function ActionBar() {
  return (
    <section className="action-bar" aria-label="Search and quick actions">
      <div className="container action-bar__row">
        <form action="/media" method="get" className="search-box action-bar__search" role="search">
          <svg
            className="search-box__icon"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" />
            <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            name="q"
            placeholder="Search or describe an asset — “open plan office with plants”"
            aria-label="Search assets"
            className="input search-box__input"
            autoComplete="off"
          />
        </form>

        <div className="action-bar__actions">
          <button
            type="button"
            className="action-fab"
            aria-label="Upload media"
            title="Upload media"
            onClick={() => window.dispatchEvent(new Event(OPEN_UPLOAD_EVENT))}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 16V6" {...stroke} />
              <path d="m8 10 4-4 4 4" {...stroke} />
              <path d="M5 20h14" {...stroke} />
            </svg>
          </button>

          <Link
            href="/collections"
            className="action-fab"
            aria-label="New collection"
            title="New collection"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="4.5" y="4.5" width="15" height="15" rx="3" {...stroke} />
              <path d="M12 9.5v5M9.5 12h5" {...stroke} />
            </svg>
          </Link>

          <a
            href="mailto:marketing@kpsworld.com?subject=Brand%20portal%20asset%20request"
            className="action-fab"
            aria-label="Request an asset"
            title="Request an asset"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="4" y="6.5" width="16" height="11" rx="2" {...stroke} />
              <path d="m5.5 8.5 6.5 5 6.5-5" {...stroke} />
            </svg>
          </a>
        </div>
      </div>
    </section>
  );
}

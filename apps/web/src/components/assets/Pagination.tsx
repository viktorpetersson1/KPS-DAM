/**
 * Pagination — Previous / Page X of Y / Next (Task B1; offset pagination,
 * page size 60). Server component; hrefs preserve all filter state. Page 1
 * drops the param entirely so canonical URLs stay clean.
 */

import Link from "next/link";

import { hrefWith, type RawSearchParams } from "@/lib/assets/search-params";

import styles from "./assets.module.css";

export function Pagination({
  sp,
  page,
  pageCount,
}: {
  sp: RawSearchParams;
  page: number;
  pageCount: number;
}) {
  if (pageCount <= 1) return null;

  const prevHref =
    page > 1
      ? hrefWith(sp, { page: page - 1 <= 1 ? null : String(page - 1), mediaId: null })
      : null;
  const nextHref =
    page < pageCount ? hrefWith(sp, { page: String(page + 1), mediaId: null }) : null;

  return (
    <nav className={styles.pagination} aria-label="Asset pages">
      {prevHref !== null ? (
        <Link href={prevHref} className="btn btn--ghost">
          ← Previous
        </Link>
      ) : (
        <span className="btn btn--ghost" aria-disabled="true" style={{ opacity: 0.45 }}>
          ← Previous
        </span>
      )}
      <span>
        Page {page} of {pageCount}
      </span>
      {nextHref !== null ? (
        <Link href={nextHref} className="btn btn--ghost">
          Next →
        </Link>
      ) : (
        <span className="btn btn--ghost" aria-disabled="true" style={{ opacity: 0.45 }}>
          Next →
        </span>
      )}
    </nav>
  );
}

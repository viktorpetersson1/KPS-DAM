/**
 * /media — the asset bank (Task B1; PLAN.md Part 1 "Asset bank" parity).
 *
 * Server component. URL is the single source of truth (searchParams contract
 * in src/lib/assets/search-params.ts): faceted filters, websearch full-text
 * q, sort/dir, grid|list view, offset pagination (60/page) and the
 * ?mediaId= lightbox deep link — all shareable, all survive sign-in
 * round-trips (middleware carries the callbackUrl).
 *
 * Data comes from src/lib/assets/queries.ts (Drizzle over @kps-dam/core).
 * A dead database (Docker still starting, schema unmigrated) degrades to a
 * friendly notice instead of a crash — same policy as the homepage.
 */

import type { Metadata } from "next";

import { AssetGrid } from "@/components/assets/AssetGrid";
import { AssetListTable } from "@/components/assets/AssetListTable";
import { FilterBar } from "@/components/assets/FilterBar";
import { Lightbox } from "@/components/assets/Lightbox";
import { Pagination } from "@/components/assets/Pagination";
import { SmartSearchToggle } from "@/components/assets/SmartSearchToggle";
import { Toolbar } from "@/components/assets/Toolbar";
import { Card } from "@/components/ui/Card";
import {
  queryAssetDetail,
  queryAssetPage,
  queryFacetCounts,
  resolveAssetFilters,
} from "@/lib/assets/queries";
import { semanticAssetPage } from "@/lib/assets/semantic";
import { listSavedFilters } from "@/lib/assets/saved-filters-actions";
import {
  hrefWith,
  parseAssetSearchParams,
  type ExtendedFacetCounts,
  type RawSearchParams,
  type SavedFilterItem,
} from "@/lib/assets/search-params";
import type { AssetDetail, AssetPage } from "@/lib/assets/types";
import styles from "@/components/assets/assets.module.css";

export const metadata: Metadata = {
  title: "Assets — KPS World Brand Portal",
};

/** Always render per-request: session-gated, URL-driven, DB-backed. */
export const dynamic = "force-dynamic";

export default async function MediaPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  // Parsed filters may still carry display labels (?subtype=Project+Photography);
  // resolveAssetFilters maps them to row uuids (DB) before anything queries.
  let filters = parseAssetSearchParams(sp);

  // Task B1 smart search: ?smart=1 (SmartSearchToggle) + q → CLIP semantic
  // ranking instead of tsvector. Kept out of parseAssetSearchParams — that
  // contract file belongs to the filter-bar zone.
  const rawSmart = Array.isArray(sp.smart) ? sp.smart[0] : sp.smart;
  const smart = rawSmart === "1";

  let page: AssetPage | null = null;
  let facets: ExtendedFacetCounts | null = null;
  let detail: AssetDetail | null = null;
  let dbDown = false;
  try {
    filters = await resolveAssetFilters(filters);
    if (smart && filters.q !== undefined) {
      // Semantic ranking ∩ facet filters. Facet counts drop q (the semantic
      // pool is rank-based, not a WHERE the counts could share); null =
      // embeddings/extension unavailable → classic search takes over.
      const [smartPage, smartFacets] = await Promise.all([
        semanticAssetPage(filters),
        queryFacetCounts({ ...filters, q: undefined }),
      ]);
      if (smartPage !== null) {
        page = smartPage;
        facets = smartFacets;
      }
    }
    if (page === null || facets === null) {
      [page, facets] = await Promise.all([
        queryAssetPage(filters),
        queryFacetCounts(filters),
      ]);
    }
    if (filters.mediaId !== undefined) {
      detail = await queryAssetDetail(filters.mediaId);
    }
  } catch (error) {
    console.error("[/media] asset queries failed:", error);
    dbDown = true;
  }

  // Saved filters are personal decoration on the bar — a failure here must
  // never take the asset bank down with it.
  let savedFilters: SavedFilterItem[] = [];
  try {
    savedFilters = await listSavedFilters();
  } catch (error) {
    console.error("[/media] saved filters failed:", error);
  }

  if (dbDown || page === null || facets === null) {
    return (
      <main>
        <div className="container">
          <Card className={styles.notice}>
            <h1 className={styles.noticeTitle}>Asset bank unavailable</h1>
            <p className={styles.noticeBody}>
              The database is not reachable. Start it with{" "}
              <code>docker compose up -d</code> (repo root), run the
              migrations, then reload this page.
            </p>
          </Card>
        </div>
      </main>
    );
  }

  /* Lightbox prev/next walk the current result page (Bynder behavior).
     A deep-linked asset outside this page still opens — arrows just hide. */
  const ids = page.items.map((item) => item.id);
  const index = detail !== null ? ids.indexOf(detail.id) : -1;
  const prevHref = index > 0 ? hrefWith(sp, { mediaId: ids[index - 1] }) : null;
  const nextHref =
    index >= 0 && index < ids.length - 1
      ? hrefWith(sp, { mediaId: ids[index + 1] })
      : null;
  const closeHref = hrefWith(sp, { mediaId: null });

  return (
    <main>
      <div className={styles.filterSection}>
        <div className="container">
          <FilterBar facets={facets} filters={filters} savedFilters={savedFilters} />
        </div>
      </div>

      <div className="container">
        <SmartSearchToggle active={smart} />
        <Toolbar total={page.total} filters={filters} />

        {page.items.length === 0 ? (
          <Card className={styles.notice}>
            <h1 className={styles.noticeTitle}>No assets found</h1>
            <p className={styles.noticeBody}>
              {filters.q !== undefined
                ? `Nothing matches “${filters.q}” with the current filters.`
                : "Nothing matches the current filters."}{" "}
              Try removing a filter or clearing the search.
            </p>
          </Card>
        ) : filters.view === "list" ? (
          <AssetListTable items={page.items} sp={sp} />
        ) : (
          <AssetGrid items={page.items} sp={sp} />
        )}

        <Pagination sp={sp} page={page.page} pageCount={page.pageCount} />
      </div>

      {detail !== null && (
        <Lightbox
          detail={detail}
          closeHref={closeHref}
          prevHref={prevHref}
          nextHref={nextHref}
        />
      )}
    </main>
  );
}

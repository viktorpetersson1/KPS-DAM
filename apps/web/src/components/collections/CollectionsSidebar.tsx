/**
 * /collections sidebar — Bynder's bucket list with live counts (Task C).
 *
 *   All collections · My collections · Shared with me · Received ·
 *   Published online · Groups
 *
 * Plain links (no client JS): each one keeps the current ?q= and sort so a
 * search survives switching bucket. Server-component safe.
 *
 * The "Shared with me" / "Received" split is a real subset of the data, not a
 * placeholder — see COLLECTION_VIEW_NOTES in lib/collections/search-params.ts
 * for the reasoning; the note under the active bucket says it in the UI too.
 */
import Link from "next/link";

import { Badge } from "@/components/ui/Badge";
import type { CollectionSidebarCounts } from "@/lib/collections/queries";
import {
  COLLECTION_VIEWS,
  COLLECTION_VIEW_LABELS,
  COLLECTION_VIEW_NOTES,
  viewHref,
  type CollectionView,
  type RawSearchParams,
} from "@/lib/collections/search-params";
import { cx } from "@/lib/design";

export function CollectionsSidebar({
  active,
  counts,
  searchParams,
}: {
  active: CollectionView;
  counts: CollectionSidebarCounts;
  searchParams: RawSearchParams;
}) {
  const note = COLLECTION_VIEW_NOTES[active];

  return (
    <aside className="col-sidebar" aria-label="Collection views">
      <h2 className="col-sidebar__title">Collections</h2>

      <nav className="col-sidebar__nav">
        {COLLECTION_VIEWS.map((view) => (
          <Link
            key={view}
            href={viewHref(searchParams, view)}
            className={cx(
              "col-sidebar__link",
              view === active && "col-sidebar__link--active",
            )}
            aria-current={view === active ? "page" : undefined}
          >
            <span>{COLLECTION_VIEW_LABELS[view]}</span>
            <Badge>{counts[view]}</Badge>
          </Link>
        ))}
      </nav>

      {note && <p className="col-sidebar__note">{note}</p>}
    </aside>
  );
}

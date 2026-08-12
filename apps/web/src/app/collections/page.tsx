/**
 * /collections — collections index (zone B2, Task C = Bynder parity).
 *
 * Sidebar buckets with live counts (All · My · Shared with me · Received ·
 * Published online · Groups), search-within (?q=) and sort (?sort=&dir=), plus
 * the Groups surface: quiet hairline rows listing every group, drilling into
 * `?view=groups&group={id}` for that group's collections with add/remove.
 *
 * Everything is URL state — no client data fetching; the toolbar is the only
 * client component and it just rewrites the querystring.
 *
 * DB-down (Postgres container still starting) renders a setup notice rather
 * than a 500 — same grace as the homepage.
 */
import Link from "next/link";

import { AddCollectionToGroup } from "@/components/collections/AddCollectionToGroup";
import { CollectionsSidebar } from "@/components/collections/CollectionsSidebar";
import { CollectionsToolbar } from "@/components/collections/CollectionsToolbar";
import { NewCollectionDialog } from "@/components/collections/NewCollectionDialog";
import { NewGroupDialog } from "@/components/collections/NewGroupDialog";
import { Badge } from "@/components/ui/Badge";
import { canManageGroup } from "@/lib/collections/authz";
import {
  deleteCollectionGroup,
  removeCollectionFromGroup,
} from "@/lib/collections/group-actions";
import {
  getCollectionGroup,
  getCollectionSidebarCounts,
  listCollectionGroups,
  listCollections,
  listCollectionsNotInGroup,
  type CollectionCard,
  type CollectionGroupRow,
  type CollectionSidebarCounts,
} from "@/lib/collections/queries";
import {
  COLLECTION_VIEW_LABELS,
  collectionsHref,
  parseCollectionSearchParams,
  type RawSearchParams,
} from "@/lib/collections/search-params";
import { getIdentity, type Identity } from "@/lib/collections/session";

import "@/components/collections/collections.css";

/** "10 Aug 2026" — matches the date style used in the asset lightbox. */
function formatCollectionDate(date: Date): string {
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export const metadata = { title: "Collections — KPS World Brand Portal" };

/** Empty-state copy per bucket — says what the bucket *means*, not "no data". */
function emptyCopy(view: string, searching: boolean): string {
  if (searching) return "Nothing here matches that search.";
  switch (view) {
    case "mine":
      return "You don't own any collections yet — create one with “New collection”.";
    case "shared":
      return "No colleague has shared a collection with you yet.";
    case "received":
      return "Nothing has been sent to you for reference yet.";
    case "published":
      return "No collection has a live public link right now.";
    default:
      return "No collections yet.";
  }
}

export default async function CollectionsPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const params = parseCollectionSearchParams(sp);

  let identity: Identity | null = null;
  let counts: CollectionSidebarCounts | null = null;
  let cards: CollectionCard[] = [];
  let groups: CollectionGroupRow[] = [];
  let group: CollectionGroupRow | null = null;
  let addOptions: Array<{ id: string; name: string }> = [];
  let dbDown = false;

  try {
    identity = await getIdentity();
    const viewerId = identity?.user.id ?? null;
    counts = await getCollectionSidebarCounts(viewerId);

    if (params.view === "groups" && !params.groupId) {
      groups = await listCollectionGroups(params.q);
    } else {
      if (params.groupId) {
        group = await getCollectionGroup(params.groupId);
        if (group && canManageGroup(identity, group.ownerId)) {
          addOptions = await listCollectionsNotInGroup(group.id);
        }
      }
      cards =
        params.view === "groups" && !group
          ? []
          : await listCollections({
              scope: params.view,
              viewerId,
              q: params.q,
              sort: params.sort,
              dir: params.dir,
              groupId: params.groupId ?? null,
              sortExplicit: params.sortExplicit,
            });
    }
  } catch {
    dbDown = true;
  }

  if (dbDown || counts === null) {
    return (
      <main className="container">
        <div className="col-layout">
          <div />
          <div className="col-empty">
            Database not reachable — start it with <code>npm run db:up</code>, then{" "}
            <code>npm run db:migrate</code> and <code>npm run seed</code>.
          </div>
        </div>
      </main>
    );
  }

  const isEditor = identity !== null && identity.role !== "viewer";
  const inGroup = params.view === "groups" && params.groupId !== undefined;
  const heading = inGroup
    ? (group?.name ?? "Group")
    : COLLECTION_VIEW_LABELS[params.view];

  return (
    <main className="container col-layout">
      <CollectionsSidebar active={params.view} counts={counts} searchParams={sp} />

      <section aria-labelledby="collections-heading">
        <div className="col-toolbar">
          <div>
            {inGroup && (
              <p className="col-breadcrumb col-breadcrumb--tight">
                <Link href={collectionsHref(sp, { view: "groups", group: null })}>
                  ← Groups
                </Link>
              </p>
            )}
            <h1 id="collections-heading" className="col-title col-title--page">
              {heading}
            </h1>
            {inGroup && group && (
              <p className="col-meta">
                {group.collectionCount}{" "}
                {group.collectionCount === 1 ? "collection" : "collections"}
                {group.ownerName ? ` · ${group.ownerName}` : ""}
              </p>
            )}
          </div>
          {isEditor &&
            (params.view === "groups" && !inGroup ? (
              <NewGroupDialog />
            ) : (
              <NewCollectionDialog />
            ))}
        </div>

        <CollectionsToolbar
          q={params.q}
          sort={params.sort}
          dir={params.dir}
          placeholder={
            params.view === "groups" && !inGroup
              ? "Search groups"
              : "Search collections"
          }
        />

        {/* ---- Groups list (hairline rows, no boxed cards) ---- */}
        {params.view === "groups" && !inGroup ? (
          groups.length === 0 ? (
            <div className="col-empty">
              {params.q
                ? "No group matches that search."
                : "No groups yet. A group is a folder of collections — create one with “New group”."}
            </div>
          ) : (
            <ul className="col-rows">
              {groups.map((row) => (
                <li key={row.id} className="col-row">
                  <span className="col-row__main">
                    <Link
                      className="col-row__link"
                      href={collectionsHref(sp, { view: "groups", group: row.id })}
                    >
                      {row.name}
                    </Link>
                    <span className="col-row__sub">
                      {row.ownerName ? `${row.ownerName}` : "No owner"}
                    </span>
                  </span>
                  <span className="col-row__meta">
                    <span className="col-row__count">
                      {row.collectionCount}{" "}
                      {row.collectionCount === 1 ? "collection" : "collections"}
                    </span>
                    {canManageGroup(identity, row.ownerId) && (
                      <form action={deleteCollectionGroup.bind(null, row.id)}>
                        <button
                          type="submit"
                          className="col-linkbtn"
                          title="Delete the group (its collections are untouched)"
                        >
                          Delete
                        </button>
                      </form>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : inGroup && !group ? (
          <div className="col-empty">That group no longer exists.</div>
        ) : cards.length === 0 ? (
          <div className="col-empty">
            {inGroup
              ? "This group is empty — add a collection below."
              : emptyCopy(params.view, params.q !== undefined)}
          </div>
        ) : (
          // col-card-grid overrides the global .card-grid tracks with the
          // measured Bynder tile geometry (224px / 32px) so this surface
          // matches the asset bank and the collection-detail grid.
          <div className="card-grid col-card-grid">
            {cards.map((collection) => (
              <div key={collection.id} className="col-card">
                <Link href={`/collections/${collection.id}`} className="link-card">
                  <span className="link-card__media col-card__media">
                    {collection.coverThumbUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        className="col-card__img"
                        src={collection.coverThumbUrl}
                        alt=""
                        loading="lazy"
                      />
                    )}
                    <span className="col-card__scrim" aria-hidden="true" />
                    <span className="link-card__title col-card__title">
                      {collection.name}
                    </span>
                  </span>
                  <span className="link-card__meta">
                    <span>
                      {collection.assetCount}{" "}
                      {collection.assetCount === 1 ? "file" : "files"}
                      {collection.memberCount > 0 && ` · ${collection.memberCount} shared`}
                    </span>
                    {collection.isPublished && <Badge>Published</Badge>}
                  </span>
                  {/* Date added, shown because the toolbar can sort by it —
                      without it on the card, "Date added" looks like it does
                      nothing (Viktor, 2026-08-11). */}
                  <span className="col-card__date">
                    Added {formatCollectionDate(collection.createdAt)}
                  </span>
                </Link>
                {inGroup && group && canManageGroup(identity, group.ownerId) && (
                  <form
                    className="col-card__action"
                    action={removeCollectionFromGroup.bind(null, group.id, collection.id)}
                  >
                    <button type="submit" className="col-linkbtn">
                      Remove from group
                    </button>
                  </form>
                )}
              </div>
            ))}
          </div>
        )}

        {/* ---- Add-to-group row (owner/admin only; the action re-checks) ---- */}
        {inGroup && group && canManageGroup(identity, group.ownerId) && (
          <AddCollectionToGroup groupId={group.id} options={addOptions} />
        )}
      </section>
    </main>
  );
}

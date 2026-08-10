/**
 * /collections — collections index (zone B2).
 *
 * Sidebar: All collections / My collections with live counts (?view=mine
 * filters — plain links, no client JS). Grid: Bynder-style cards (cover =
 * first asset thumb via the explicit cover or first member, serif title
 * overlay, file count). "New Collection" dialog for contributors/admins.
 *
 * DB-down (Postgres container still starting) renders a setup notice rather
 * than a 500 — same grace as the homepage.
 */
import Link from "next/link";

import { NewCollectionDialog } from "@/components/collections/NewCollectionDialog";
import { Badge } from "@/components/ui/Badge";
import { cx } from "@/lib/design";
import { listCollections, type CollectionCard } from "@/lib/collections/queries";
import { getIdentity, type Identity } from "@/lib/collections/session";

import "@/components/collections/collections.css";

export const metadata = { title: "Collections — KPS World Brand Portal" };

export default async function CollectionsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const { view } = await searchParams;
  const mine = view === "mine";

  let identity: Identity | null = null;
  let cards: CollectionCard[] | null = null;
  try {
    identity = await getIdentity();
    cards = await listCollections();
  } catch {
    cards = null;
  }

  if (cards === null) {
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

  const myCount = identity
    ? cards.filter((c) => c.ownerId === identity.user.id).length
    : 0;
  const visible =
    mine && identity ? cards.filter((c) => c.ownerId === identity.user.id) : cards;
  const isEditor = identity !== null && identity.role !== "viewer";

  return (
    <main className="container col-layout">
      <aside className="col-sidebar" aria-label="Collection views">
        <h2 className="col-sidebar__title">Collections</h2>
        <Link
          href="/collections"
          className={cx("col-sidebar__link", !mine && "col-sidebar__link--active")}
          aria-current={!mine ? "page" : undefined}
        >
          <span>All collections</span>
          <Badge>{cards.length}</Badge>
        </Link>
        <Link
          href="/collections?view=mine"
          className={cx("col-sidebar__link", mine && "col-sidebar__link--active")}
          aria-current={mine ? "page" : undefined}
        >
          <span>My collections</span>
          <Badge>{myCount}</Badge>
        </Link>
      </aside>

      <section aria-labelledby="collections-heading">
        <div className="col-toolbar">
          <h1 id="collections-heading" className="col-title col-title--page">
            {mine ? "My collections" : "All collections"}
          </h1>
          {isEditor && <NewCollectionDialog />}
        </div>

        {visible.length === 0 ? (
          <div className="col-empty">
            {mine
              ? "You don't own any collections yet — create one with “New collection”."
              : "No collections yet."}
          </div>
        ) : (
          <div className="card-grid">
            {visible.map((collection) => (
              <Link
                key={collection.id}
                href={`/collections/${collection.id}`}
                className="link-card"
              >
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
                    {collection.assetCount} {collection.assetCount === 1 ? "file" : "files"}
                  </span>
                  {collection.isPublished && <Badge>Published</Badge>}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

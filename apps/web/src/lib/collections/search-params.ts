/**
 * /collections searchParams contract — parse + href helpers (Task C, GAP 4).
 *
 * Contract (all optional):
 *   view   — all | mine | shared | received | published | groups
 *   group  — uuid; only meaningful with view=groups (drills into one group)
 *   q      — search WITHIN the current list (collection/group name + description)
 *   sort   — added | name        (Bynder's "Date added" / "Name")
 *   dir    — asc | desc          (defaults per sort: added→desc, name→asc)
 *
 * Client-safe on purpose (no drizzle, no node:crypto): the toolbar is a client
 * component that mutates live URLSearchParams, while server components build
 * hrefs from the raw searchParams record via `collectionsHref`. Mirrors the
 * asset bank's lib/assets/search-params.ts conventions so the two filter bars
 * behave identically (invalid values are DROPPED here, so queries.ts can trust
 * its input — uuids are shape-checked before any Postgres uuid cast).
 *
 * `?view=mine` from the previous collections page keeps working unchanged.
 */

/** The shape Next 15 resolves `await searchParams` to. */
export type RawSearchParams = Record<string, string | string[] | undefined>;

/**
 * Deliberate duplicate of the regex in ./share.ts — that module imports
 * node:crypto and can never be pulled into a client bundle, and this one must
 * be.
 */
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* -------------------------------------------------------------------------- */
/*  Vocabularies                                                              */
/* -------------------------------------------------------------------------- */

export const COLLECTION_VIEWS = [
  "all",
  "mine",
  "shared",
  "received",
  "published",
  "groups",
] as const;
export type CollectionView = (typeof COLLECTION_VIEWS)[number];

export const COLLECTION_VIEW_LABELS: Record<CollectionView, string> = {
  all: "All collections",
  mine: "My collections",
  shared: "Shared with me",
  received: "Received",
  published: "Published online",
  groups: "Groups",
};

/**
 * The "Shared with me" vs "Received" distinction (documented here because the
 * schema cannot express Bynder's original one).
 *
 * Bynder separates collections a colleague gave you access to ("Shared with
 * me") from collections that were *sent* to you as a hand-off ("Received").
 * `collection_members` has no "who added this row" column, so "sent by
 * someone else" is not recoverable — inventing a number would be a lie.
 *
 * The distinction we ship instead is a real, computable subset:
 *   Shared with me — every collection_members row for me where I am NOT the
 *                    owner (role viewer OR editor).
 *   Received       — the read-only subset of those (role = 'viewer'): someone
 *                    sent it to me to look at, not to curate.
 * So Received ⊆ Shared with me, and both counts come straight from the data.
 * The UI says exactly this (see COLLECTION_VIEW_NOTES) rather than implying a
 * separate inbox exists.
 */
export const COLLECTION_VIEW_NOTES: Partial<Record<CollectionView, string>> = {
  shared: "Collections a colleague gave you access to. You are not the owner.",
  received:
    "The view-only slice of “Shared with me” — collections sent to you for reference (role: viewer). Collections you may also curate stay under “Shared with me”.",
  published: "Collections with a live public link. Anyone with the link can open them.",
  groups: "Your folders of collections. A collection can sit in several groups.",
};

export const COLLECTION_SORT_KEYS = ["added", "name"] as const;
export type CollectionSortKey = (typeof COLLECTION_SORT_KEYS)[number];

export const COLLECTION_SORT_LABELS: Record<CollectionSortKey, string> = {
  added: "Date added",
  name: "Name",
};

export const COLLECTION_SORT_DIRS = ["asc", "desc"] as const;
export type CollectionSortDir = (typeof COLLECTION_SORT_DIRS)[number];

/* -------------------------------------------------------------------------- */
/*  Parse                                                                     */
/* -------------------------------------------------------------------------- */

export interface CollectionListParams {
  view: CollectionView;
  /** Only set when view === "groups" and the param is a well-formed uuid. */
  groupId?: string;
  /** Trimmed search text; undefined when absent/blank. */
  q?: string;
  sort: CollectionSortKey;
  /** True when ?sort= was actually present (group views fall back to the
   *  curator's manual order when it was not). */
  sortExplicit: boolean;
  dir: CollectionSortDir;
}

function first(raw: string | string[] | undefined): string | undefined {
  const v = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = v?.trim();
  return trimmed === "" ? undefined : trimmed;
}

function oneOf<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
): T | undefined {
  if (raw === undefined) return undefined;
  const lower = raw.toLowerCase();
  return allowed.find((a) => a === lower);
}

export function parseCollectionSearchParams(sp: RawSearchParams): CollectionListParams {
  const view = oneOf<CollectionView>(first(sp.view), COLLECTION_VIEWS) ?? "all";
  const sortParam = oneOf<CollectionSortKey>(first(sp.sort), COLLECTION_SORT_KEYS);
  const sort: CollectionSortKey = sortParam ?? "added";
  const dir: CollectionSortDir =
    oneOf<CollectionSortDir>(first(sp.dir), COLLECTION_SORT_DIRS) ??
    (sort === "name" ? "asc" : "desc");

  const rawGroup = first(sp.group);
  const groupId =
    view === "groups" && rawGroup !== undefined && UUID_RE.test(rawGroup)
      ? rawGroup
      : undefined;

  return { view, groupId, q: first(sp.q), sort, sortExplicit: sortParam !== undefined, dir };
}

/* -------------------------------------------------------------------------- */
/*  Href building (server components: sidebar links, group drill-in)          */
/* -------------------------------------------------------------------------- */

/**
 * Rebuild the /collections URL from the raw searchParams record with
 * overrides applied. `null`/`undefined` override values DELETE the param, so
 * switching bucket keeps the user's search text and sort (shareable links —
 * PLAN.md: filter state lives in the URL).
 */
export function collectionsHref(
  sp: RawSearchParams,
  overrides: Record<string, string | string[] | null | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, raw] of Object.entries(sp)) {
    if (raw === undefined) continue;
    for (const item of Array.isArray(raw) ? raw : [raw]) params.append(key, item);
  }
  for (const [key, value] of Object.entries(overrides)) {
    params.delete(key);
    if (value === null || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) params.append(key, item);
  }
  const qs = params.toString();
  return qs === "" ? "/collections" : `/collections?${qs}`;
}

/** Sidebar link target: switch bucket, keep q/sort/dir, drop the group drill-in. */
export function viewHref(sp: RawSearchParams, view: CollectionView): string {
  return collectionsHref(sp, {
    view: view === "all" ? null : view,
    group: null,
  });
}

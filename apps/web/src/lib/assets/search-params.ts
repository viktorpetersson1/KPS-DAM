/**
 * /media searchParams contract — parse + href helpers (Task B1).
 *
 * Contract (all optional): q, company, type, subtype, project, campaign,
 * location, year (multi-select facets; repeated params AND comma-separated
 * both accepted), sort (added|name), dir (asc|desc), view (grid|list),
 * mediaId (lightbox deep link), page (1-based — pagination addition).
 *
 * Client-safe (no drizzle): FilterBar/Toolbar mutate live URLSearchParams,
 * server components build hrefs from the raw searchParams record via
 * `hrefWith`. Invalid values are DROPPED here so queries.ts can trust its
 * input (uuids are shape-checked before they reach a Postgres uuid cast).
 */

import {
  ASSET_TYPES,
  ASSET_TYPE_LABELS,
  COMPANIES,
  COMPANY_LABELS,
  SORT_DIRS,
  SORT_KEYS,
  VIEW_MODES,
  type AssetFilters,
  type AssetType,
  type Company,
  type SortDir,
  type SortKey,
  type ViewMode,
} from "./types";

/** The shape Next 15 resolves `await searchParams` to. */
export type RawSearchParams = Record<string, string | string[] | undefined>;

export const PAGE_SIZE = 60;

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Enum facets (company, type) accept the enum literal ("kps", "photography")
 * OR the display label ("KPS", "Photography"), case-insensitively — shareable
 * URLs are written by humans and by Bynder-era links that used labels.
 */
function normalizeEnumValue<T extends string>(
  raw: string,
  allowed: readonly T[],
  labels: Record<T, string>,
): T | undefined {
  const lower = raw.trim().toLowerCase();
  return allowed.find((v) => v.toLowerCase() === lower || labels[v].toLowerCase() === lower);
}

/** Normalize string|string[] into a deduped list, splitting on commas. */
function values(raw: string | string[] | undefined): string[] {
  if (raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out = new Set<string>();
  for (const item of list) {
    for (const part of item.split(",")) {
      const v = part.trim();
      if (v !== "") out.add(v);
    }
  }
  return [...out];
}

function first(raw: string | string[] | undefined): string | undefined {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v?.trim() === "" ? undefined : v?.trim();
}

function oneOf<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
): T | undefined {
  return allowed.find((a) => a === raw);
}

export function parseAssetSearchParams(sp: RawSearchParams): AssetFilters {
  const sortParam = oneOf<SortKey>(first(sp.sort), SORT_KEYS);
  const sort: SortKey = sortParam ?? "added";
  const dir: SortDir =
    oneOf<SortDir>(first(sp.dir), SORT_DIRS) ??
    (sort === "name" ? "asc" : "desc");

  const rawPage = Number.parseInt(first(sp.page) ?? "1", 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

  const rawMediaId = first(sp.mediaId);

  // Lookup-table facets (subtype/project/campaign/location) accept the row
  // uuid OR the display label ("Project Photography"). Labels survive parsing
  // as-is; resolveAssetFilters (lib/assets/queries.ts) maps them to uuids
  // server-side before any query runs — parse stays client-safe (no DB).
  const uuidOrLabel = (raw: string | string[] | undefined): string[] => values(raw);

  return {
    q: first(sp.q),
    company: [
      ...new Set(
        values(sp.company)
          .map((v) => normalizeEnumValue<Company>(v, COMPANIES, COMPANY_LABELS))
          .filter((v): v is Company => v !== undefined),
      ),
    ],
    type: [
      ...new Set(
        values(sp.type)
          .map((v) => normalizeEnumValue<AssetType>(v, ASSET_TYPES, ASSET_TYPE_LABELS))
          .filter((v): v is AssetType => v !== undefined),
      ),
    ],
    subtype: uuidOrLabel(sp.subtype),
    project: uuidOrLabel(sp.project),
    campaign: uuidOrLabel(sp.campaign),
    location: uuidOrLabel(sp.location),
    year: values(sp.year)
      .map((v) => Number.parseInt(v, 10))
      .filter((y) => Number.isInteger(y) && y >= 1990 && y <= 2100),
    sort,
    sortExplicit: sortParam !== undefined,
    dir,
    view: oneOf<ViewMode>(first(sp.view), VIEW_MODES) ?? "grid",
    page,
    mediaId: rawMediaId !== undefined && UUID_RE.test(rawMediaId) ? rawMediaId : undefined,
  };
}

/* ------------------------------------------------------------------------- */
/*  Href building (server components: grid links, lightbox nav, pagination)  */
/* ------------------------------------------------------------------------- */

/**
 * Rebuild the /media URL from the raw searchParams record with overrides
 * applied. `null`/`undefined` override values DELETE the param, preserving
 * everything else the user had in the address bar (shareable filtered links —
 * PLAN.md: filter state lives in the URL).
 */
export function hrefWith(
  sp: RawSearchParams,
  overrides: Record<string, string | string[] | null | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, raw] of Object.entries(sp)) {
    if (raw === undefined) continue;
    for (const item of Array.isArray(raw) ? raw : [raw]) {
      params.append(key, item);
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    params.delete(key);
    if (value === null || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      params.append(key, item);
    }
  }
  const qs = params.toString();
  return qs === "" ? "/media" : `/media?${qs}`;
}

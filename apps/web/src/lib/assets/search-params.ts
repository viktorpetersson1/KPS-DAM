/**
 * /media searchParams contract — parse + href helpers (Tasks B1 + A1).
 *
 * Contract (all optional): q, company, type, subtype, project, campaign,
 * location, year (multi-select facets; repeated params AND comma-separated
 * both accepted), plus the Task A1 additions — orientation
 * (landscape|portrait|square, derived from width/height), added (7d|30d|90d|
 * 365d recency window, single-select), filetype (short format labels derived
 * from mime: JPG PNG …), sizeband (s|m|l over assets.bytes), color (12 fixed
 * bucket keys — see color-buckets.ts), tags (repeatable tag labels) — plus
 * the Task F additions — sector + valueband (the other two thirds of
 * Bynder's "Project Profile" dropdown, filtered through the projects join)
 * and terms (assets.terms_of_use) — then sort (added|name), dir (asc|desc),
 * view (grid|list), zoom (s|m|l|xl grid tile size), mediaId (lightbox deep
 * link), page (1-based). Every filter accepts its display label as well as
 * the canonical value, like company/type always have.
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
  FACET_PARAM_KEYS,
  SORT_DIRS,
  SORT_KEYS,
  TERMS_OF_USE_LABELS,
  VIEW_MODES,
  type AssetFilters,
  type AssetType,
  type Company,
  type FacetCounts,
  type FacetParamKey,
  type FacetValue,
  type SortDir,
  type SortKey,
  type ViewMode,
} from "./types";
import { COLOR_BUCKETS, type ColorBucketKey } from "./color-buckets";

/** The shape Next 15 resolves `await searchParams` to. */
export type RawSearchParams = Record<string, string | string[] | undefined>;

export const PAGE_SIZE = 60;

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ------------------------------------------------------------------------- */
/*  Task A1 vocabularies (advanced filters — derived, no schema changes)     */
/* ------------------------------------------------------------------------- */

/** Orientation, derived from assets.width/height (null dims never match). */
export const ORIENTATIONS = ["landscape", "portrait", "square"] as const;
export type Orientation = (typeof ORIENTATIONS)[number];

export const ORIENTATION_LABELS: Record<Orientation, string> = {
  landscape: "Landscape",
  portrait: "Portrait",
  square: "Square",
};

/** Recency windows over assets.uploaded_at (single-select, Bynder-style). */
export const ADDED_WINDOWS = ["7d", "30d", "90d", "365d"] as const;
export type AddedWindow = (typeof ADDED_WINDOWS)[number];

export const ADDED_WINDOW_LABELS: Record<AddedWindow, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  "365d": "Last 12 months",
};

export const ADDED_WINDOW_DAYS: Record<AddedWindow, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "365d": 365,
};

/**
 * Short format labels (the audit's By-format vocabulary) derived from
 * assets.mime. MIME_TO_FILETYPE is the source of truth; FILETYPE_TO_MIMES is
 * its inversion for the query side. Mimes outside this map simply do not
 * participate in the File type facet.
 */
export const FILETYPES = [
  "JPG",
  "PNG",
  "WEBP",
  "PDF",
  "PPTX",
  "MP4",
  "MOV",
  "AI",
  "INDD",
  "DOCX",
  "ZIP",
] as const;
export type FiletypeLabel = (typeof FILETYPES)[number];

export const MIME_TO_FILETYPE: Record<string, FiletypeLabel> = {
  "image/jpeg": "JPG",
  "image/pjpeg": "JPG",
  "image/png": "PNG",
  "image/webp": "WEBP",
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
  "application/vnd.ms-powerpoint": "PPTX",
  "video/mp4": "MP4",
  "video/quicktime": "MOV",
  "application/postscript": "AI",
  "application/illustrator": "AI",
  "application/x-indesign": "INDD",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/msword": "DOCX",
  "application/zip": "ZIP",
  "application/x-zip-compressed": "ZIP",
};

export const FILETYPE_TO_MIMES: Record<FiletypeLabel, string[]> = (() => {
  const out = Object.fromEntries(FILETYPES.map((t) => [t, [] as string[]])) as Record<
    FiletypeLabel,
    string[]
  >;
  for (const [mime, label] of Object.entries(MIME_TO_FILETYPE)) out[label].push(mime);
  return out;
})();

/** URL-friendly aliases people actually type (jpeg, ppt, doc …). */
const FILETYPE_ALIASES: Record<string, FiletypeLabel> = {
  jpeg: "JPG",
  ppt: "PPTX",
  doc: "DOCX",
};

/** Size bands over assets.bytes (decimal MB: 1 MB = 1,000,000 bytes). */
export const SIZE_BANDS = ["s", "m", "l"] as const;
export type SizeBand = (typeof SIZE_BANDS)[number];

export const SIZE_BAND_LABELS: Record<SizeBand, string> = {
  s: "Small (under 1 MB)",
  m: "Medium (1–10 MB)",
  l: "Large (over 10 MB)",
};

export const SIZE_BAND_S_MAX_BYTES = 1_000_000;
export const SIZE_BAND_M_MAX_BYTES = 10_000_000;

const SIZE_BAND_ALIASES: Record<string, SizeBand> = {
  small: "s",
  medium: "m",
  large: "l",
};

const COLOR_ALIASES: Record<string, ColorBucketKey> = {
  black: "gray",
  grey: "gray",
  "black/gray": "gray",
};

/* ------------------------------------------------------------------------- */
/*  Task F vocabularies (Project profile sub-facets · Terms · grid zoom)     */
/* ------------------------------------------------------------------------- */

/**
 * Terms of Use — mirrors `termsOfUseEnum` in @kps-dam/core/db/schema.ts.
 * Bynder only ever surfaces "Seek permission" in its dropdown; "unrestricted"
 * stays parseable so a hand-written URL still works and its chip resolves.
 */
export const TERMS_OF_USE = ["unrestricted", "seek_permission"] as const;
export type TermsOfUse = (typeof TERMS_OF_USE)[number];

/** The value Bynder's dropdown actually lists (parity — see FilterBar). */
export const TERMS_PRIMARY_VALUE: TermsOfUse = "seek_permission";

/** Narrowed view of types.ts TERMS_OF_USE_LABELS (that file owns the copy). */
export const TERMS_LABELS: Record<TermsOfUse, string> = Object.fromEntries(
  TERMS_OF_USE.map((t) => [t, TERMS_OF_USE_LABELS[t] ?? t]),
) as Record<TermsOfUse, string>;

/**
 * Client Sector + Project Value US$ live as free text on `projects`
 * (client_sector · value_band — 35 sectors and 5 bands in the audit), so
 * unlike the enum facets they have NO fixed vocabulary here: the URL carries
 * the value itself and queries.ts matches it case-insensitively. Nothing to
 * validate at parse time; values pass through trimmed and deduped.
 */

/**
 * Sort key for Project Value bands — the vocabulary is data-driven, so order
 * by magnitude rather than alphabetically. Reads the first number + unit in
 * the label ("$250k-1M" → 250 000, "$10M–$50M" → 10 000 000) and nudges
 * open-ended bands past their neighbour ("<$1M" before "$1M–$5M", ">$50M"
 * after "$10M–$50M"). Unparseable labels sort last, alphabetically.
 */
export function valueBandRank(label: string): number {
  const match = /(\d[\d.,]*)\s*([km])?/i.exec(label);
  if (match === null) return Number.POSITIVE_INFINITY;
  const n = Number.parseFloat(match[1].replace(/,/g, ""));
  if (!Number.isFinite(n)) return Number.POSITIVE_INFINITY;
  const unit = match[2]?.toLowerCase();
  const scale = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1;
  const base = n * scale;
  const head = label.trim().charAt(0);
  if (head === "<") return base - 0.5; // "<$1M" sits below the $1M band
  if (head === ">") return base + 0.5; // ">$50M" sits above the $50M band
  if (/^(over|above|more)\b/i.test(label.trim())) return base + 0.5;
  if (/^(under|below|up to|less)\b/i.test(label.trim())) return base - 0.5;
  return base;
}

/** Grid tile size (Bynder's zoom control) — a view preference, not a filter. */
export const ZOOM_LEVELS = ["s", "m", "l", "xl"] as const;
export type ZoomLevel = (typeof ZOOM_LEVELS)[number];

export const ZOOM_LABELS: Record<ZoomLevel, string> = {
  s: "Small",
  m: "Medium",
  l: "Large",
  xl: "Extra large",
};

export const DEFAULT_ZOOM: ZoomLevel = "m";

/* ------------------------------------------------------------------------- */
/*  Extended contracts (Task A1) — superset of the types.ts B1 contract      */
/* ------------------------------------------------------------------------- */

/** The Task A1 + Task F filter param keys, on top of FACET_PARAM_KEYS. */
export const EXTRA_FILTER_PARAM_KEYS = [
  "orientation",
  "added",
  "filetype",
  "sizeband",
  "color",
  "tags",
  // Task F — the other two thirds of Bynder's "Project Profile" dropdown …
  "sector",
  "valueband",
  // … and the Terms of Use facet.
  "terms",
] as const;
export type ExtraFilterParamKey = (typeof EXTRA_FILTER_PARAM_KEYS)[number];

export type FilterParamKey = FacetParamKey | ExtraFilterParamKey;

/** Every filter param key — what "Clear all" clears (q handled separately). */
export const ALL_FILTER_PARAM_KEYS: readonly FilterParamKey[] = [
  ...FACET_PARAM_KEYS,
  ...EXTRA_FILTER_PARAM_KEYS,
];

/**
 * What a saved filter may persist: q + every filter + sort/dir + zoom.
 * `zoom` rides along (a saved filter should restore the tile size it was
 * saved at) but is deliberately NOT in ALL_FILTER_PARAM_KEYS — it is a view
 * preference, so "Clear all" leaves it alone and it never grows a chip.
 */
export const SAVEABLE_PARAM_KEYS: readonly string[] = [
  "q",
  ...ALL_FILTER_PARAM_KEYS,
  "sort",
  "dir",
  "zoom",
];

/**
 * AssetFilters + the Task A1 dimensions. parseAssetSearchParams returns this
 * superset; code written against the plain B1 AssetFilters keeps compiling.
 */
export interface ExtendedAssetFilters extends AssetFilters {
  orientation: Orientation[];
  /** Single-select recency window (undefined = any time). */
  added?: AddedWindow;
  filetype: FiletypeLabel[];
  sizeband: SizeBand[];
  color: ColorBucketKey[];
  /** Tag labels, lower-cased (tags.name is stored lower-case). */
  tags: string[];
  /** projects.client_sector values, verbatim (matched case-insensitively). */
  sector: string[];
  /** projects.value_band values, verbatim (matched case-insensitively). */
  valueband: string[];
  terms: TermsOfUse[];
  /** Grid tile size — view preference, never narrows the result set. */
  zoom: ZoomLevel;
}

/** FacetCounts + counts for the Task A1 + Task F dimensions. */
export interface ExtendedFacetCounts extends FacetCounts {
  orientation: FacetValue[];
  added: FacetValue[];
  filetype: FacetValue[];
  sizeband: FacetValue[];
  color: FacetValue[];
  tags: FacetValue[];
  sector: FacetValue[];
  valueband: FacetValue[];
  terms: FacetValue[];
}

/** One saved filter as the UI consumes it (querystring precomputed). */
export interface SavedFilterItem {
  id: string;
  name: string;
  /** Ready-to-push querystring (no leading "?"; may be ""). */
  qs: string;
}

/** Server-action result shape for saved-filter mutations. */
export type SavedFilterActionResult = { ok: true } | { ok: false; error: string };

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

function matchFiletype(raw: string): FiletypeLabel | undefined {
  const lower = raw.trim().toLowerCase();
  return (
    FILETYPES.find((t) => t.toLowerCase() === lower) ?? FILETYPE_ALIASES[lower]
  );
}

function matchSizeBand(raw: string): SizeBand | undefined {
  const lower = raw.trim().toLowerCase();
  return (
    SIZE_BANDS.find(
      (b) => b === lower || SIZE_BAND_LABELS[b].toLowerCase() === lower,
    ) ?? SIZE_BAND_ALIASES[lower]
  );
}

function matchColor(raw: string): ColorBucketKey | undefined {
  const lower = raw.trim().toLowerCase();
  return (
    COLOR_BUCKETS.find((b) => b.key === lower || b.label.toLowerCase() === lower)
      ?.key ?? COLOR_ALIASES[lower]
  );
}

/** Dedupe free-text values case-insensitively, keeping the first spelling. */
function dedupeCaseInsensitive(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

/** Map + drop-undefined + dedupe, preserving first-seen order. */
function normalizeList<T>(raw: string[], match: (v: string) => T | undefined): T[] {
  return [
    ...new Set(raw.map(match).filter((v): v is T => v !== undefined)),
  ];
}

export function parseAssetSearchParams(sp: RawSearchParams): ExtendedAssetFilters {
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
    orientation: normalizeList(values(sp.orientation), (v) =>
      normalizeEnumValue<Orientation>(v, ORIENTATIONS, ORIENTATION_LABELS),
    ),
    added: ((): AddedWindow | undefined => {
      const raw = first(sp.added);
      return raw === undefined
        ? undefined
        : normalizeEnumValue<AddedWindow>(raw, ADDED_WINDOWS, ADDED_WINDOW_LABELS);
    })(),
    filetype: normalizeList(values(sp.filetype), matchFiletype),
    sizeband: normalizeList(values(sp.sizeband), matchSizeBand),
    color: normalizeList(values(sp.color), matchColor),
    // Tag labels are stored lower-case (schema contract) — canonicalize here
    // so toggling/chips compare apples to apples.
    tags: [...new Set(values(sp.tags).map((v) => v.toLowerCase()))],
    // Free-text project-profile facets: no vocabulary to validate against on
    // the client. Case is preserved for display; queries.ts lower()s both
    // sides, and the FilterBar canonicalizes against the live facet list.
    sector: dedupeCaseInsensitive(values(sp.sector)),
    valueband: dedupeCaseInsensitive(values(sp.valueband)),
    terms: normalizeList(values(sp.terms), (v) =>
      normalizeEnumValue<TermsOfUse>(v, TERMS_OF_USE, TERMS_LABELS),
    ),
    zoom:
      normalizeEnumValue<ZoomLevel>(first(sp.zoom) ?? "", ZOOM_LEVELS, ZOOM_LABELS) ??
      DEFAULT_ZOOM,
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

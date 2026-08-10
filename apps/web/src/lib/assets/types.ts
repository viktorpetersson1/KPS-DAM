/**
 * Asset-bank shared types + fixed vocabularies (Task B1).
 *
 * Deliberately dependency-free: imported by BOTH server code (queries.ts,
 * page.tsx) and client components (FilterBar, Lightbox), so nothing here may
 * pull in drizzle/pg. The enum value lists mirror the pgEnums in
 * @kps-dam/core/db/schema.ts — keep in sync (the schema is the contract).
 */

/* ------------------------------------------------------------------------- */
/*  Facet vocabularies (mirror schema enums — do not invent values)          */
/* ------------------------------------------------------------------------- */

/** Mirrors `companyEnum` in @kps-dam/core/db/schema.ts. */
export const COMPANIES = ["kps", "mart"] as const;
export type Company = (typeof COMPANIES)[number];

export const COMPANY_LABELS: Record<Company, string> = {
  kps: "KPS",
  mart: "Mart",
};

/** Mirrors `assetTypeEnum` in @kps-dam/core/db/schema.ts. */
export const ASSET_TYPES = [
  "photography",
  "presentation",
  "document",
  "video",
  "graphic",
  "audio",
] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

export const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  photography: "Photography",
  presentation: "Presentation",
  document: "Document",
  video: "Video",
  graphic: "Graphic",
  audio: "Audio",
};

/** Mirrors `termsOfUseEnum` in @kps-dam/core/db/schema.ts. */
export const TERMS_OF_USE_LABELS: Record<string, string> = {
  unrestricted: "Unrestricted",
  seek_permission: "Seek permission",
};

/* ------------------------------------------------------------------------- */
/*  URL-state contract (/media?…)                                            */
/* ------------------------------------------------------------------------- */

export const SORT_KEYS = ["added", "name"] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export const SORT_DIRS = ["asc", "desc"] as const;
export type SortDir = (typeof SORT_DIRS)[number];

export const VIEW_MODES = ["grid", "list"] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

/** The multi-select facet query-param keys (searchParams contract). */
export const FACET_PARAM_KEYS = [
  "company",
  "type",
  "subtype",
  "project",
  "campaign",
  "location",
  "year",
] as const;
export type FacetParamKey = (typeof FACET_PARAM_KEYS)[number];

/**
 * Parsed + validated /media search params. Invalid values are dropped at
 * parse time (search-params.ts), so query code can trust every field.
 */
export interface AssetFilters {
  /** Free-text search (websearch_to_tsquery over assets.search_tsv). */
  q?: string;
  company: Company[];
  type: AssetType[];
  /**
   * asset_subtypes.id uuids — straight from parsing these may still be
   * display labels ("Project Photography"); resolveAssetFilters
   * (lib/assets/queries.ts) maps labels → uuids before any query runs.
   * The same applies to project / campaign / location below.
   */
  subtype: string[];
  /** projects.id uuids (labels until resolved — see subtype). */
  project: string[];
  /** campaigns.id uuids (labels until resolved — see subtype). */
  campaign: string[];
  /** locations.id uuids (labels until resolved — see subtype). */
  location: string[];
  year: number[];
  /** Resolved sort (default "added"). */
  sort: SortKey;
  /**
   * Whether ?sort= was explicitly present. Matters for search ordering:
   * q present + NO explicit sort → order by ts_rank first (Bynder behavior);
   * an explicit sort always wins over rank.
   */
  sortExplicit: boolean;
  /** Resolved direction (default: added→desc, name→asc). */
  dir: SortDir;
  view: ViewMode;
  /** 1-based page (offset pagination, page size 60). */
  page: number;
  /** Lightbox deep link (?mediaId= — Bynder parity): assets.id uuid. */
  mediaId?: string;
}

/* ------------------------------------------------------------------------- */
/*  Query results (server → components; everything JSON-serializable)        */
/* ------------------------------------------------------------------------- */

export interface FacetValue {
  /** The query-param value to toggle (enum literal, uuid, or year string). */
  value: string;
  label: string;
  count: number;
  /** Subtype facet only: parent asset type (drives the cascading UI). */
  group?: AssetType;
}

export interface FacetCounts {
  company: FacetValue[];
  type: FacetValue[];
  subtype: FacetValue[];
  project: FacetValue[];
  campaign: FacetValue[];
  location: FacetValue[];
  year: FacetValue[];
}

/** One grid card / list row. */
export interface AssetRow {
  id: string;
  title: string;
  originalFilename: string;
  assetType: AssetType;
  /** Uppercase format badge, e.g. "JPG". */
  ext: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  year: number | null;
  projectName: string | null;
  subtypeLabel: string | null;
  /** ISO timestamp (display formatting happens where it is rendered). */
  uploadedAt: string;
}

export interface AssetPage {
  items: AssetRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
}

/** One row of the lightbox "Available files" list. */
export interface RenditionInfo {
  kind: string;
  label: string;
  /** Inline URL (no attachment disposition) — previews. */
  url: string;
  /** Same object with ?download=1 (Content-Disposition: attachment). */
  downloadUrl: string;
  mime: string;
  bytes: number;
  bytesLabel: string;
  width: number | null;
  height: number | null;
}

/** Everything the lightbox needs, precomputed server-side. */
export interface AssetDetail {
  id: string;
  title: string;
  description: string | null;
  originalFilename: string;
  ext: string;
  mime: string;
  isVideo: boolean;
  isAudio: boolean;
  bytes: number;
  bytesLabel: string;
  dimensionsLabel: string | null;
  durationLabel: string | null;
  pages: number | null;
  companyLabel: string;
  typeLabel: string;
  subtypeLabel: string | null;
  projectName: string | null;
  campaignName: string | null;
  locationName: string | null;
  year: number | null;
  termsLabel: string | null;
  uploadedAtLabel: string;
  updatedAtLabel: string;
  uploaderName: string | null;
  tags: string[];
  renditions: RenditionInfo[];
  /** Best inline still preview (preview → large → poster → thumb). */
  previewImageUrl: string | null;
  /** 720p H.264 rendition, when the worker produced one. */
  videoUrl: string | null;
  posterUrl: string | null;
  audioUrl: string | null;
  waveformUrl: string | null;
}

/* ------------------------------------------------------------------------- */
/*  Download-reason audit (original downloads — Bynder parity)               */
/* ------------------------------------------------------------------------- */

export const DOWNLOAD_REASON_VALUES = ["tender", "marketing", "client", "other"] as const;
export type DownloadReasonCategory = (typeof DOWNLOAD_REASON_VALUES)[number];

export const DOWNLOAD_REASON_LABELS: Record<DownloadReasonCategory, string> = {
  tender: "Tender / bid submission",
  marketing: "Marketing / social media",
  client: "Client request",
  other: "Other",
};

/** Server-action result for the gated original download. */
export type DownloadGrant =
  | { ok: true; url: string }
  | { ok: false; error: string };

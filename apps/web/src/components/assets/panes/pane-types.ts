/**
 * Shared vocabulary for the lightbox working pane (Info · Edit · Versions).
 *
 * Dependency-free on purpose — the same shapes cross the server-action
 * boundary in BOTH directions:
 *   server → lib/assets/taxonomy-options.ts, lib/assets/asset-edit-actions.ts
 *   client → panes/InfoPane.tsx, panes/EditPane.tsx, panes/VersionsPane.tsx
 * (the batch-shared.ts pattern, kept inside this zone).
 *
 * NOTHING here may import react, drizzle or node builtins.
 */

/** The three tabs of the working pane (spec §1). */
export const PANE_TABS = ["info", "edit", "versions"] as const;
export type PaneTab = (typeof PANE_TABS)[number];

export const PANE_TAB_LABELS: Record<PaneTab, string> = {
  info: "Info",
  edit: "Edit",
  versions: "Versions",
};

/* -------------------------------------------------------------------------- */
/*  Taxonomy option lists (Edit tab controls)                                 */
/* -------------------------------------------------------------------------- */

export interface TaxonomyOption {
  /** The value written to the asset row (enum literal or lookup-row uuid). */
  value: string;
  label: string;
}

export interface SubtypeOption extends TaxonomyOption {
  /** Parent asset_type — drives the cascading Type → Sub-Type selects. */
  assetType: string;
}

export interface TaxonomyOptions {
  companies: TaxonomyOption[];
  types: TaxonomyOption[];
  subtypes: SubtypeOption[];
  projects: TaxonomyOption[];
  campaigns: TaxonomyOption[];
  locations: TaxonomyOption[];
  /** Years already in use, newest first — the Year control is a datalist. */
  years: number[];
  terms: TaxonomyOption[];
  /** Existing tag names (suggestion datalist for the chip input). */
  knownTags: string[];
}

/* -------------------------------------------------------------------------- */
/*  Editable asset values                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Every editable field as a STRING (or string[]), i.e. exactly what the form
 * controls hold. "" means "not set" and maps back to SQL NULL on save — no
 * null/undefined/"" three-way muddle inside the components.
 */
export interface AssetEditValues {
  title: string;
  description: string;
  company: string;
  assetType: string;
  subtypeId: string;
  projectId: string;
  campaignId: string;
  locationId: string;
  year: string;
  termsOfUse: string;
  tags: string[];
}

/** Extra Info-tab rows that AssetDetail (another zone's contract) lacks. */
export interface AssetPaneData {
  /** Server-rechecked: admin/contributor true, viewer false. */
  canEdit: boolean;
  role: "admin" | "contributor" | "viewer" | "anonymous";
  values: AssetEditValues;
  /** EXIF Artist/Creator/By-line, when the pipeline captured one. */
  author: string | null;
  /** EXIF capture date ("Date published" in Bynder's row list). */
  datePublishedLabel: string | null;
  currentVersionNo: number;
}

export interface AssetVersionItem {
  id: string;
  versionNo: number;
  isCurrent: boolean;
  filename: string;
  bytesLabel: string | null;
  dimensionsLabel: string | null;
  uploadedByName: string | null;
  note: string | null;
  createdAtLabel: string;
  /** /api/files URL with ?download=1 for this version's stored original. */
  downloadUrl: string;
}

/* -------------------------------------------------------------------------- */
/*  Server-action results                                                     */
/* -------------------------------------------------------------------------- */

export type PaneLoad =
  | { ok: true; data: AssetPaneData }
  | { ok: false; error: string };

export type OptionsLoad =
  | { ok: true; options: TaxonomyOptions }
  | { ok: false; error: string };

/** Mutations echo the persisted values back so the UI can settle on truth. */
export type SaveResult =
  | { ok: true; values: AssetEditValues }
  | { ok: false; error: string };

/* -------------------------------------------------------------------------- */
/*  Client-side helpers (pure)                                                */
/* -------------------------------------------------------------------------- */

/** Tag normalisation — mirrors the server (trim, collapse, lower-case). */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 48);
}

export const MAX_TAGS = 24;
export const MAX_TITLE = 300;
export const MAX_DESCRIPTION = 4000;

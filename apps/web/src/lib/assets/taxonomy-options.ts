/**
 * Option lists for the lightbox EDIT tab (spec §3).
 *
 * SERVER ONLY (drizzle) — reached from the client through
 * `loadEditOptions()` in ./asset-edit-actions.ts, never imported directly by
 * a client component.
 *
 * These are the SAME tables the filter bar reads (asset_subtypes, projects,
 * campaigns, locations, tags + the schema enums mirrored in ./types.ts) — but
 * read as full vocabularies rather than as facet counts: an editor must be
 * able to file an asset under a project that currently has zero assets, which
 * queryFacetCounts() by construction cannot offer.
 */

import { asc, desc, isNotNull, sql } from "drizzle-orm";

import {
  assetSubtypes,
  assets,
  campaigns,
  getDb,
  locations,
  projects,
  tags,
} from "@kps-dam/core/db";

import type { TaxonomyOptions } from "@/components/assets/panes/pane-types";
import { withDbRetry } from "@/lib/db";

import {
  ASSET_TYPES,
  ASSET_TYPE_LABELS,
  COMPANIES,
  COMPANY_LABELS,
  TERMS_OF_USE_LABELS,
} from "./types";

/** Suggestion list only — the tag input accepts free text beyond this. */
const TAG_SUGGESTION_LIMIT = 400;

export async function loadTaxonomyOptions(): Promise<TaxonomyOptions> {
  const db = getDb();

  const [subtypeRows, projectRows, campaignRows, locationRows, yearRows, tagRows] =
    await Promise.all([
      withDbRetry(() =>
        db
          .select({
            value: assetSubtypes.id,
            label: assetSubtypes.label,
            assetType: assetSubtypes.assetType,
          })
          .from(assetSubtypes)
          .orderBy(asc(assetSubtypes.assetType), asc(assetSubtypes.sortOrder), asc(assetSubtypes.label)),
      ),
      withDbRetry(() =>
        db
          .select({ value: projects.id, label: projects.name })
          .from(projects)
          .orderBy(asc(projects.name)),
      ),
      withDbRetry(() =>
        db
          .select({ value: campaigns.id, label: campaigns.name })
          .from(campaigns)
          .orderBy(asc(campaigns.name)),
      ),
      withDbRetry(() =>
        db
          .select({ value: locations.id, label: locations.name })
          .from(locations)
          .orderBy(asc(locations.name)),
      ),
      withDbRetry(() =>
        db
          .selectDistinct({ year: assets.year })
          .from(assets)
          .where(isNotNull(assets.year))
          .orderBy(desc(assets.year)),
      ),
      withDbRetry(() =>
        db
          .select({ name: tags.name })
          .from(tags)
          .orderBy(asc(tags.name))
          .limit(TAG_SUGGESTION_LIMIT),
      ),
    ]);

  return {
    companies: COMPANIES.map((value) => ({ value, label: COMPANY_LABELS[value] })),
    types: ASSET_TYPES.map((value) => ({ value, label: ASSET_TYPE_LABELS[value] })),
    subtypes: subtypeRows.map((r) => ({
      value: r.value,
      label: r.label,
      assetType: r.assetType,
    })),
    projects: projectRows,
    campaigns: campaignRows,
    locations: locationRows,
    years: yearRows
      .map((r) => r.year)
      .filter((y): y is number => y !== null),
    terms: Object.entries(TERMS_OF_USE_LABELS).map(([value, label]) => ({ value, label })),
    knownTags: tagRows.map((r) => r.name),
  };
}

/**
 * `search_meta` is the denormalised weight-B string feeding assets.search_tsv
 * (a generated column cannot join other tables — see the schema comment). The
 * ETL and scripts/ai-tag.mjs build it as "project name" + tag names, so the
 * edit path must produce the byte-identical shape or search silently drifts.
 */
export function buildSearchMeta(
  projectName: string | null,
  tagNames: string[],
): string | null {
  const meta = [projectName, ...tagNames].filter((v): v is string => !!v).join(" ");
  return meta === "" ? null : meta;
}

/** Small helper for the actions: "does this subtype belong to that type?" */
export async function subtypeBelongsTo(
  subtypeId: string,
  assetType: string,
): Promise<boolean> {
  const [row] = await getDb()
    .select({ assetType: assetSubtypes.assetType })
    .from(assetSubtypes)
    .where(sql`${assetSubtypes.id} = ${subtypeId}`)
    .limit(1);
  return row !== undefined && row.assetType === assetType;
}

/**
 * Asset-bank Drizzle queries (Task B1) — server-only (imports pg via
 * @kps-dam/core/db; client components must import ./types, never this file).
 *
 * Three entry points, all driven by the parsed AssetFilters:
 *   queryAssetPage   — one page of the filtered grid (LIMIT 60, offset)
 *   queryFacetCounts — {value,count} per facet dimension, Bynder-style:
 *                      each dimension is counted over the selection
 *                      EXCLUDING its own filter, zeros included
 *   queryAssetDetail — everything the lightbox shows for one asset
 *
 * Search: websearch_to_tsquery('english', q) over assets.search_tsv (the
 * weighted generated column — schema.ts). With q present and no explicit
 * sort, ordering is rank first, then upload date (PLAN Part 3).
 */

import { and, asc, count, desc, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";

import {
  assetSubtypes,
  assets,
  campaigns,
  getDb,
  locations,
  projects,
} from "@kps-dam/core/db";

import { withDbRetry } from "../db";
import { extBadge, fileUrl, formatBytes, formatDate, formatDuration } from "./format";
import { PAGE_SIZE, UUID_RE } from "./search-params";
import {
  ASSET_TYPES,
  ASSET_TYPE_LABELS,
  COMPANIES,
  COMPANY_LABELS,
  TERMS_OF_USE_LABELS,
  type AssetDetail,
  type AssetFilters,
  type AssetPage,
  type FacetCounts,
  type FacetValue,
  type RenditionInfo,
} from "./types";

/* ------------------------------------------------------------------------- */
/*  Label → uuid resolution (URL contract: values are display labels)        */
/* ------------------------------------------------------------------------- */

/**
 * Filters that match NOTHING must stay filters — a label that resolves to no
 * row maps to the nil uuid (guaranteed absent) instead of being dropped, so
 * /media?subtype=Nonsense shows 0 assets rather than all of them.
 */
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

async function resolveDimValues(
  raw: string[],
  lookup: (labels: string[]) => Promise<Array<{ id: string; label: string }>>,
): Promise<string[]> {
  const labels = raw.filter((v) => !UUID_RE.test(v));
  if (labels.length === 0) return raw;

  const rows = await lookup([...new Set(labels.map((l) => l.toLowerCase()))]);
  const idsByLabel = new Map<string, string[]>();
  for (const row of rows) {
    const key = row.label.toLowerCase();
    idsByLabel.set(key, [...(idsByLabel.get(key) ?? []), row.id]);
  }

  const out = new Set<string>(raw.filter((v) => UUID_RE.test(v)));
  for (const label of labels) {
    const ids = idsByLabel.get(label.toLowerCase());
    if (ids === undefined) {
      out.add(NIL_UUID);
    } else {
      for (const id of ids) out.add(id);
    }
  }
  return [...out];
}

/**
 * Resolve display-label facet values (subtype/project/campaign/location) to
 * row uuids — the searchParams contract accepts BOTH (labels for shareable
 * human-written URLs, uuids from the FilterBar checkboxes). Must run before
 * queryAssetPage / queryFacetCounts / dimCondition ever see the filters:
 * those cast into Postgres uuid columns. No-op (zero queries) when every
 * value is already a uuid. Case-insensitive on the label.
 */
export async function resolveAssetFilters(f: AssetFilters): Promise<AssetFilters> {
  const needsDb = [f.subtype, f.project, f.campaign, f.location].some((list) =>
    list.some((v) => !UUID_RE.test(v)),
  );
  if (!needsDb) return f;

  return withDbRetry(async () => {
    const db = getDb();
    const lower = (col: unknown) => sql<string>`lower(${col})`;
    const [subtype, project, campaign, location] = await Promise.all([
      resolveDimValues(f.subtype, (labels) =>
        db
          .select({ id: assetSubtypes.id, label: assetSubtypes.label })
          .from(assetSubtypes)
          .where(inArray(lower(assetSubtypes.label), labels)),
      ),
      resolveDimValues(f.project, (labels) =>
        db
          .select({ id: projects.id, label: projects.name })
          .from(projects)
          .where(inArray(lower(projects.name), labels)),
      ),
      resolveDimValues(f.campaign, (labels) =>
        db
          .select({ id: campaigns.id, label: campaigns.name })
          .from(campaigns)
          .where(inArray(lower(campaigns.name), labels)),
      ),
      resolveDimValues(f.location, (labels) =>
        db
          .select({ id: locations.id, label: locations.name })
          .from(locations)
          .where(inArray(lower(locations.name), labels)),
      ),
    ]);
    return { ...f, subtype, project, campaign, location };
  });
}

/* ------------------------------------------------------------------------- */
/*  WHERE builder                                                            */
/* ------------------------------------------------------------------------- */

/** The facet dimensions — each can be excluded for its own facet count. */
type FacetDim = "company" | "type" | "subtype" | "project" | "campaign" | "location" | "year";

const DIMS: FacetDim[] = [
  "company",
  "type",
  "subtype",
  "project",
  "campaign",
  "location",
  "year",
];

function searchCondition(q: string): SQL {
  return sql`${assets.searchTsv} @@ websearch_to_tsquery('english', ${q})`;
}

function dimCondition(f: AssetFilters, dim: FacetDim): SQL | undefined {
  switch (dim) {
    case "company":
      return f.company.length > 0 ? inArray(assets.company, f.company) : undefined;
    case "type":
      return f.type.length > 0 ? inArray(assets.assetType, f.type) : undefined;
    case "subtype":
      return f.subtype.length > 0 ? inArray(assets.subtypeId, f.subtype) : undefined;
    case "project":
      return f.project.length > 0 ? inArray(assets.projectId, f.project) : undefined;
    case "campaign":
      return f.campaign.length > 0 ? inArray(assets.campaignId, f.campaign) : undefined;
    case "location":
      return f.location.length > 0 ? inArray(assets.locationId, f.location) : undefined;
    case "year":
      return f.year.length > 0 ? inArray(assets.year, f.year) : undefined;
  }
}

/**
 * Full selection WHERE: active status + search + every facet filter except
 * `exclude` (Bynder facet counting: a dimension's own filter never narrows
 * its own option counts, so unticked siblings stay visible).
 */
function whereFor(f: AssetFilters, exclude?: FacetDim): SQL {
  const conds: SQL[] = [eq(assets.status, "active")];
  if (f.q !== undefined) conds.push(searchCondition(f.q));
  for (const dim of DIMS) {
    if (dim === exclude) continue;
    const cond = dimCondition(f, dim);
    if (cond !== undefined) conds.push(cond);
  }
  // `and` with ≥1 condition never returns undefined.
  return and(...conds) as SQL;
}

/* ------------------------------------------------------------------------- */
/*  Page query                                                               */
/* ------------------------------------------------------------------------- */

export async function queryAssetPage(f: AssetFilters): Promise<AssetPage> {
  const where = whereFor(f);

  const orderBy: SQL[] = [];
  if (f.q !== undefined && !f.sortExplicit) {
    // Relevance first while searching; explicit sort overrides (see types.ts).
    orderBy.push(
      sql`ts_rank_cd(${assets.searchTsv}, websearch_to_tsquery('english', ${f.q})) DESC`,
    );
  }
  if (f.sort === "name") {
    orderBy.push(f.dir === "desc" ? desc(assets.title) : asc(assets.title));
  } else {
    orderBy.push(f.dir === "asc" ? asc(assets.uploadedAt) : desc(assets.uploadedAt));
  }
  // Stable tiebreak so offset pagination never duplicates/skips rows.
  orderBy.push(desc(assets.id));

  const [rows, totals] = await withDbRetry(() => {
    const db = getDb();
    return Promise.all([
      db
        .select({
          id: assets.id,
          title: assets.title,
          originalFilename: assets.originalFilename,
          assetType: assets.assetType,
          mime: assets.mime,
          bytes: assets.bytes,
          width: assets.width,
          height: assets.height,
          year: assets.year,
          uploadedAt: assets.uploadedAt,
          projectName: projects.name,
          subtypeLabel: assetSubtypes.label,
        })
        .from(assets)
        .leftJoin(projects, eq(assets.projectId, projects.id))
        .leftJoin(assetSubtypes, eq(assets.subtypeId, assetSubtypes.id))
        .where(where)
        .orderBy(...orderBy)
        .limit(PAGE_SIZE)
        .offset((f.page - 1) * PAGE_SIZE),
      db.select({ total: count() }).from(assets).where(where),
    ]);
  });

  const total = totals[0]?.total ?? 0;
  return {
    items: rows.map((r) => ({
      id: r.id,
      title: r.title,
      originalFilename: r.originalFilename,
      assetType: r.assetType,
      ext: extBadge(r.originalFilename, r.mime),
      mime: r.mime,
      bytes: r.bytes,
      width: r.width,
      height: r.height,
      year: r.year,
      projectName: r.projectName,
      subtypeLabel: r.subtypeLabel,
      uploadedAt: r.uploadedAt.toISOString(),
    })),
    total,
    page: f.page,
    pageCount: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    pageSize: PAGE_SIZE,
  };
}

/* ------------------------------------------------------------------------- */
/*  Facet counts                                                             */
/* ------------------------------------------------------------------------- */

/**
 * All seven dimensions, dispatched concurrently (one wall-clock round trip;
 * each is a GROUP BY over ≤12k indexed rows — instant per PLAN Part 3).
 * Zero-count values ARE returned (lookup-table dimensions LEFT JOIN the
 * filtered assets; enum dimensions are merged against the full value list)
 * so the UI owns the hide-zeros decision and chips can always resolve labels.
 */
export async function queryFacetCounts(f: AssetFilters): Promise<FacetCounts> {
  const [companyRows, typeRows, subtypeRows, projectRows, campaignRows, locationRows, yearRows] =
    await withDbRetry(() => {
      const db = getDb();

      const companyP = db
        .select({ value: assets.company, n: count() })
        .from(assets)
        .where(whereFor(f, "company"))
        .groupBy(assets.company);

      const typeP = db
        .select({ value: assets.assetType, n: count() })
        .from(assets)
        .where(whereFor(f, "type"))
        .groupBy(assets.assetType);

      // count(assets.id) counts only matched rows → unmatched vocabulary rows
      // survive the LEFT JOIN with count 0. The selection condition lives in the
      // JOIN (not WHERE) for the same reason.
      const subtypeP = db
        .select({
          value: assetSubtypes.id,
          label: assetSubtypes.label,
          group: assetSubtypes.assetType,
          n: count(assets.id),
        })
        .from(assetSubtypes)
        .leftJoin(assets, and(eq(assets.subtypeId, assetSubtypes.id), whereFor(f, "subtype")))
        .groupBy(assetSubtypes.id, assetSubtypes.label, assetSubtypes.assetType, assetSubtypes.sortOrder)
        .orderBy(asc(assetSubtypes.assetType), asc(assetSubtypes.sortOrder), asc(assetSubtypes.label));

      const projectP = db
        .select({ value: projects.id, label: projects.name, n: count(assets.id) })
        .from(projects)
        .leftJoin(assets, and(eq(assets.projectId, projects.id), whereFor(f, "project")))
        .groupBy(projects.id, projects.name)
        .orderBy(asc(projects.name));

      const campaignP = db
        .select({ value: campaigns.id, label: campaigns.name, n: count(assets.id) })
        .from(campaigns)
        .leftJoin(assets, and(eq(assets.campaignId, campaigns.id), whereFor(f, "campaign")))
        .groupBy(campaigns.id, campaigns.name)
        .orderBy(asc(campaigns.name));

      const locationP = db
        .select({ value: locations.id, label: locations.name, n: count(assets.id) })
        .from(locations)
        .leftJoin(assets, and(eq(assets.locationId, locations.id), whereFor(f, "location")))
        .groupBy(locations.id, locations.name)
        .orderBy(asc(locations.name));

      const yearP = db
        .select({ value: assets.year, n: count() })
        .from(assets)
        .where(and(whereFor(f, "year"), isNotNull(assets.year)) as SQL)
        .groupBy(assets.year)
        .orderBy(desc(assets.year));

      return Promise.all([companyP, typeP, subtypeP, projectP, campaignP, locationP, yearP]);
    });

  const company: FacetValue[] = COMPANIES.map((c) => ({
    value: c,
    label: COMPANY_LABELS[c],
    count: companyRows.find((r) => r.value === c)?.n ?? 0,
  }));

  const type: FacetValue[] = ASSET_TYPES.map((t) => ({
    value: t,
    label: ASSET_TYPE_LABELS[t],
    count: typeRows.find((r) => r.value === t)?.n ?? 0,
  }));

  const subtype: FacetValue[] = subtypeRows.map((r) => ({
    value: r.value,
    label: r.label,
    group: r.group,
    count: r.n,
  }));

  const mapLookup = (rows: { value: string; label: string; n: number }[]): FacetValue[] =>
    rows.map((r) => ({ value: r.value, label: r.label, count: r.n }));

  // Selected years always appear (even at count 0) so their chips/checkboxes
  // stay removable; the data-driven list only has years that exist.
  const year: FacetValue[] = yearRows
    .filter((r): r is { value: number; n: number } => r.value !== null)
    .map((r) => ({ value: String(r.value), label: String(r.value), count: r.n }));
  for (const selected of f.year) {
    if (!year.some((y) => y.value === String(selected))) {
      year.push({ value: String(selected), label: String(selected), count: 0 });
    }
  }
  year.sort((a, b) => Number(b.value) - Number(a.value));

  return {
    company,
    type,
    subtype,
    project: mapLookup(projectRows),
    campaign: mapLookup(campaignRows),
    location: mapLookup(locationRows),
    year,
  };
}

/* ------------------------------------------------------------------------- */
/*  Lightbox detail                                                          */
/* ------------------------------------------------------------------------- */

/** Bynder-ish ordering for the "Available files" list. */
const RENDITION_ORDER: Record<string, number> = {
  large: 1,
  preview: 2,
  thumb: 3,
  pdf_preview: 4,
  video_preview: 5,
  poster: 6,
  audio_preview: 7,
  waveform: 8,
};

const RENDITION_LABELS: Record<string, string> = {
  thumb: "Thumbnail (480px WebP)",
  preview: "Preview (1200px WebP)",
  large: "Large (2048px JPEG)",
  pdf_preview: "PDF preview",
  poster: "Poster frame",
  video_preview: "Video preview (720p MP4)",
  waveform: "Waveform (PNG)",
  audio_preview: "Audio preview (MP3)",
};

export async function queryAssetDetail(assetId: string): Promise<AssetDetail | null> {
  const row = await withDbRetry(() =>
    getDb().query.assets.findFirst({
      where: (a, { and: andOp, eq: eqOp }) =>
        andOp(eqOp(a.id, assetId), eqOp(a.status, "active")),
      with: {
        subtype: true,
        project: true,
        campaign: true,
        location: true,
        uploader: true,
        renditions: true,
        assetTags: { with: { tag: true } },
      },
    }),
  );
  if (!row) return null;

  const renditions: RenditionInfo[] = row.renditions
    .slice()
    .sort((a, b) => (RENDITION_ORDER[a.kind] ?? 99) - (RENDITION_ORDER[b.kind] ?? 99))
    .map((r) => ({
      kind: r.kind,
      label: RENDITION_LABELS[r.kind] ?? r.kind,
      url: fileUrl(r.s3Key),
      downloadUrl: fileUrl(r.s3Key, true),
      mime: r.mime,
      bytes: r.bytes,
      bytesLabel: formatBytes(r.bytes),
      width: r.width,
      height: r.height,
    }));

  const byKind = new Map(renditions.map((r) => [r.kind, r]));
  const previewImage =
    byKind.get("preview") ?? byKind.get("large") ?? byKind.get("poster") ?? byKind.get("thumb");

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    originalFilename: row.originalFilename,
    ext: extBadge(row.originalFilename, row.mime),
    mime: row.mime,
    isVideo: row.mime.startsWith("video/"),
    isAudio: row.mime.startsWith("audio/"),
    bytes: row.bytes,
    bytesLabel: formatBytes(row.bytes),
    dimensionsLabel:
      row.width !== null && row.height !== null ? `${row.width} × ${row.height}px` : null,
    durationLabel: row.durationSeconds !== null ? formatDuration(row.durationSeconds) : null,
    pages: row.pages,
    companyLabel: COMPANY_LABELS[row.company],
    typeLabel: ASSET_TYPE_LABELS[row.assetType],
    subtypeLabel: row.subtype?.label ?? null,
    projectName: row.project?.name ?? null,
    campaignName: row.campaign?.name ?? null,
    locationName: row.location?.name ?? null,
    year: row.year,
    termsLabel: row.termsOfUse !== null ? (TERMS_OF_USE_LABELS[row.termsOfUse] ?? null) : null,
    uploadedAtLabel: formatDate(row.uploadedAt),
    updatedAtLabel: formatDate(row.updatedAt),
    uploaderName: row.uploader?.displayName ?? null,
    tags: row.assetTags.map((at) => at.tag.name).sort(),
    renditions,
    previewImageUrl: previewImage?.url ?? null,
    videoUrl: byKind.get("video_preview")?.url ?? null,
    posterUrl: byKind.get("poster")?.url ?? null,
    audioUrl: byKind.get("audio_preview")?.url ?? null,
    waveformUrl: byKind.get("waveform")?.url ?? null,
  };
}

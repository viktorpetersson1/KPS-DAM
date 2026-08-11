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

import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import {
  assetSubtypes,
  assetTags,
  assets,
  campaigns,
  getDb,
  locations,
  projects,
  tags,
} from "@kps-dam/core/db";

import { withDbRetry } from "../db";
import { COLOR_BUCKETS, type ColorBucketKey } from "./color-buckets";
import { extBadge, fileUrl, formatBytes, formatDate, formatDuration } from "./format";
import {
  ADDED_WINDOWS,
  ADDED_WINDOW_DAYS,
  ADDED_WINDOW_LABELS,
  FILETYPES,
  FILETYPE_TO_MIMES,
  MIME_TO_FILETYPE,
  ORIENTATIONS,
  ORIENTATION_LABELS,
  PAGE_SIZE,
  SIZE_BANDS,
  SIZE_BAND_LABELS,
  SIZE_BAND_M_MAX_BYTES,
  SIZE_BAND_S_MAX_BYTES,
  TERMS_LABELS,
  TERMS_OF_USE,
  UUID_RE,
  valueBandRank,
  type ExtendedAssetFilters,
  type ExtendedFacetCounts,
} from "./search-params";
import {
  ASSET_TYPES,
  ASSET_TYPE_LABELS,
  COMPANIES,
  COMPANY_LABELS,
  TERMS_OF_USE_LABELS,
  type AssetDetail,
  type AssetPage,
  type FacetValue,
  type RenditionInfo,
} from "./types";

/** All query entry points take the A1 superset of the B1 AssetFilters. */
type AssetFilters = ExtendedAssetFilters;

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
type FacetDim =
  | "company"
  | "type"
  | "subtype"
  | "project"
  | "campaign"
  | "location"
  | "year"
  | "orientation"
  | "added"
  | "filetype"
  | "sizeband"
  | "color"
  | "tags"
  | "sector"
  | "valueband"
  | "terms";

const DIMS: FacetDim[] = [
  "company",
  "type",
  "subtype",
  "project",
  "campaign",
  "location",
  "year",
  "orientation",
  "added",
  "filetype",
  "sizeband",
  "color",
  "tags",
  "sector",
  "valueband",
  "terms",
];

function searchCondition(q: string): SQL {
  return sql`${assets.searchTsv} @@ websearch_to_tsquery('english', ${q})`;
}

/** width/height comparisons — NULL dimensions (docs, audio) never match. */
function orientationCondition(o: "landscape" | "portrait" | "square"): SQL {
  if (o === "landscape") return sql`${assets.width} > ${assets.height}`;
  if (o === "portrait") return sql`${assets.width} < ${assets.height}`;
  return sql`${assets.width} = ${assets.height}`;
}

/** uploaded_at cutoff for an added-window, computed at query time. */
function addedSince(days: number): Date {
  return new Date(Date.now() - days * 86_400_000);
}

function sizeBandCondition(b: "s" | "m" | "l"): SQL {
  if (b === "s") return lt(assets.bytes, SIZE_BAND_S_MAX_BYTES);
  if (b === "l") return gte(assets.bytes, SIZE_BAND_M_MAX_BYTES);
  return and(
    gte(assets.bytes, SIZE_BAND_S_MAX_BYTES),
    lt(assets.bytes, SIZE_BAND_M_MAX_BYTES),
  ) as SQL;
}

/**
 * Colour filter contract (see color-buckets.ts): the backfill persists the
 * bucket keys of assets.dominant_colors into assets.custom->'colorBuckets'
 * (jsonb string array), and this predicate is a plain jsonb `?` existence
 * test — an asset matches when ANY of its dominant colours falls in a
 * selected bucket. No hue math in SQL by design.
 */
function colorCondition(bucket: ColorBucketKey): SQL {
  return sql`(${assets.custom} -> 'colorBuckets') ? ${bucket}`;
}

/** Asset has ANY of the selected tags (matched on lower(tags.name)). */
function tagsCondition(tagNames: string[]): SQL {
  const list = sql.join(
    tagNames.map((t) => sql`${t}`),
    sql`, `,
  );
  return sql`exists (select 1 from asset_tags filter_at join tags filter_t on filter_t.id = filter_at.tag_id where filter_at.asset_id = ${assets.id} and lower(filter_t.name) in (${list}))`;
}

/** Lower-cased bind-parameter list for a case-insensitive `in (…)`. */
function lowerList(raw: string[]): SQL {
  return sql.join(
    raw.map((v) => sql`${v.trim().toLowerCase()}`),
    sql`, `,
  );
}

/**
 * Project-profile sub-facets (Bynder's "Project Profile" dropdown, thirds two
 * and three): the value lives on the asset's project row, not the asset, and
 * both columns are free text — so these are correlated EXISTS probes against
 * `projects` matched on lower(). Written as EXISTS rather than a join so
 * every existing query shape (page, count, all thirteen facet aggregates)
 * keeps working unchanged. Assets with no project never match.
 */
function sectorCondition(vals: string[]): SQL {
  return sql`exists (select 1 from projects filter_ps where filter_ps.id = ${assets.projectId} and lower(filter_ps.client_sector) in (${lowerList(vals)}))`;
}

function valueBandCondition(vals: string[]): SQL {
  return sql`exists (select 1 from projects filter_pv where filter_pv.id = ${assets.projectId} and lower(filter_pv.value_band) in (${lowerList(vals)}))`;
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
    case "orientation":
      return f.orientation.length > 0
        ? (or(...f.orientation.map(orientationCondition)) as SQL)
        : undefined;
    case "added":
      return f.added !== undefined
        ? gte(assets.uploadedAt, addedSince(ADDED_WINDOW_DAYS[f.added]))
        : undefined;
    case "filetype":
      return f.filetype.length > 0
        ? inArray(
            assets.mime,
            f.filetype.flatMap((t) => FILETYPE_TO_MIMES[t]),
          )
        : undefined;
    case "sizeband":
      return f.sizeband.length > 0
        ? (or(...f.sizeband.map(sizeBandCondition)) as SQL)
        : undefined;
    case "color":
      return f.color.length > 0
        ? (or(...f.color.map(colorCondition)) as SQL)
        : undefined;
    case "tags":
      return f.tags.length > 0 ? tagsCondition(f.tags) : undefined;
    case "sector":
      return f.sector.length > 0 ? sectorCondition(f.sector) : undefined;
    case "valueband":
      return f.valueband.length > 0 ? valueBandCondition(f.valueband) : undefined;
    case "terms":
      return f.terms.length > 0 ? inArray(assets.termsOfUse, f.terms) : undefined;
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

/**
 * Keyword-matching asset ids in relevance order, unpaginated (capped).
 * Exists for hybrid search (lib/assets/semantic.ts): the union of keyword and
 * semantic hits must be built from the FULL keyword id list, not one page, or
 * pagination of the merged list is wrong. Reuses whereFor so keyword matching
 * and facet filtering can never drift between the two paths.
 */
export async function queryMatchingIds(f: AssetFilters, cap = 500): Promise<string[]> {
  const orderBy: SQL[] =
    f.q !== undefined
      ? [
          sql`ts_rank_cd(${assets.searchTsv}, websearch_to_tsquery('english', ${f.q})) DESC`,
          desc(assets.uploadedAt),
        ]
      : [desc(assets.uploadedAt)];

  const rows = await withDbRetry(() =>
    getDb()
      .select({ id: assets.id })
      .from(assets)
      .where(whereFor(f))
      .orderBy(...orderBy)
      .limit(cap),
  );
  return rows.map((r) => r.id);
}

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

/** `count(*) FILTER (WHERE cond)` as a numeric select field. */
function countIf(cond: SQL): SQL<number> {
  return sql<number>`count(*) filter (where ${cond})`.mapWith(Number);
}

/**
 * All sixteen dimensions, dispatched concurrently (one wall-clock round
 * trip; each is a GROUP BY / FILTER aggregate over ≤12k indexed rows —
 * instant per PLAN Part 3). Zero-count values ARE returned (lookup-table
 * dimensions LEFT JOIN the filtered assets; fixed-vocabulary dimensions are
 * merged against the full value list) so the UI owns the hide-zeros decision
 * and chips can always resolve labels.
 */
export async function queryFacetCounts(f: AssetFilters): Promise<ExtendedFacetCounts> {
  const [
    companyRows,
    typeRows,
    subtypeRows,
    projectRows,
    campaignRows,
    locationRows,
    yearRows,
    orientationRows,
    addedRows,
    filetypeRows,
    sizebandRows,
    colorRows,
    tagRows,
    sectorRows,
    valuebandRows,
    termsRows,
  ] =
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

      /* Fixed-vocabulary A1 dimensions: one FILTER-aggregate scan each. */
      const orientationP = db
        .select({
          landscape: countIf(orientationCondition("landscape")),
          portrait: countIf(orientationCondition("portrait")),
          square: countIf(orientationCondition("square")),
        })
        .from(assets)
        .where(whereFor(f, "orientation"));

      const addedP = db
        .select({
          "7d": countIf(gte(assets.uploadedAt, addedSince(7))),
          "30d": countIf(gte(assets.uploadedAt, addedSince(30))),
          "90d": countIf(gte(assets.uploadedAt, addedSince(90))),
          "365d": countIf(gte(assets.uploadedAt, addedSince(365))),
        })
        .from(assets)
        .where(whereFor(f, "added"));

      // GROUP BY raw mime; mimes merge into their short labels in JS below.
      const filetypeP = db
        .select({ value: assets.mime, n: count() })
        .from(assets)
        .where(whereFor(f, "filetype"))
        .groupBy(assets.mime);

      const sizebandP = db
        .select({
          s: countIf(sizeBandCondition("s")),
          m: countIf(sizeBandCondition("m")),
          l: countIf(sizeBandCondition("l")),
        })
        .from(assets)
        .where(whereFor(f, "sizeband"));

      const colorP = db
        .select(
          Object.fromEntries(
            COLOR_BUCKETS.map((b) => [b.key, countIf(colorCondition(b.key))]),
          ) as Record<ColorBucketKey, SQL<number>>,
        )
        .from(assets)
        .where(whereFor(f, "color"));

      const tagP = db
        .select({ value: tags.name, n: count(assets.id) })
        .from(tags)
        .leftJoin(assetTags, eq(assetTags.tagId, tags.id))
        .leftJoin(assets, and(eq(assets.id, assetTags.assetId), whereFor(f, "tags")))
        .groupBy(tags.id, tags.name)
        .orderBy(asc(tags.name));

      /* Project-profile sub-facets: GROUP BY the projects column (several
         projects share a sector/band, so this rolls their assets up), LEFT
         JOIN so sectors/bands with no matching asset still report 0. */
      const sectorP = db
        .select({ value: projects.clientSector, n: count(assets.id) })
        .from(projects)
        .leftJoin(assets, and(eq(assets.projectId, projects.id), whereFor(f, "sector")))
        .where(isNotNull(projects.clientSector))
        .groupBy(projects.clientSector)
        .orderBy(asc(projects.clientSector));

      const valuebandP = db
        .select({ value: projects.valueBand, n: count(assets.id) })
        .from(projects)
        .leftJoin(assets, and(eq(assets.projectId, projects.id), whereFor(f, "valueband")))
        .where(isNotNull(projects.valueBand))
        .groupBy(projects.valueBand);

      const termsP = db
        .select({
          unrestricted: countIf(eq(assets.termsOfUse, "unrestricted")),
          seek_permission: countIf(eq(assets.termsOfUse, "seek_permission")),
        })
        .from(assets)
        .where(whereFor(f, "terms"));

      return Promise.all([
        companyP,
        typeP,
        subtypeP,
        projectP,
        campaignP,
        locationP,
        yearP,
        orientationP,
        addedP,
        filetypeP,
        sizebandP,
        colorP,
        tagP,
        sectorP,
        valuebandP,
        termsP,
      ]);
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

  /* ---- Task A1 dimensions ------------------------------------------------ */

  const orientationRow = orientationRows[0];
  const orientation: FacetValue[] = ORIENTATIONS.map((o) => ({
    value: o,
    label: ORIENTATION_LABELS[o],
    count: orientationRow?.[o] ?? 0,
  }));

  const addedRow = addedRows[0];
  const added: FacetValue[] = ADDED_WINDOWS.map((w) => ({
    value: w,
    label: ADDED_WINDOW_LABELS[w],
    count: addedRow?.[w] ?? 0,
  }));

  const countByFiletype = new Map<string, number>();
  for (const r of filetypeRows) {
    const label = MIME_TO_FILETYPE[r.value];
    if (label === undefined) continue; // unmapped mimes sit out of this facet
    countByFiletype.set(label, (countByFiletype.get(label) ?? 0) + r.n);
  }
  const filetype: FacetValue[] = FILETYPES.map((t) => ({
    value: t,
    label: t,
    count: countByFiletype.get(t) ?? 0,
  }));

  const sizebandRow = sizebandRows[0];
  const sizeband: FacetValue[] = SIZE_BANDS.map((b) => ({
    value: b,
    label: SIZE_BAND_LABELS[b],
    count: sizebandRow?.[b] ?? 0,
  }));

  const colorRow = colorRows[0];
  const color: FacetValue[] = COLOR_BUCKETS.map((b) => ({
    value: b.key,
    label: b.label,
    count: colorRow?.[b.key] ?? 0,
  }));

  // Like year: selected-but-unknown tags stay visible at count 0 so their
  // chips remain removable.
  const tagFacet: FacetValue[] = tagRows.map((r) => ({
    value: r.value,
    label: r.value,
    count: r.n,
  }));
  for (const selected of f.tags) {
    if (!tagFacet.some((t) => t.value === selected)) {
      tagFacet.push({ value: selected, label: selected, count: 0 });
    }
  }

  /* ---- Task F dimensions ------------------------------------------------- */

  /**
   * Free-text vocabularies: the value IS the label. Like year/tags, a
   * selected value that no longer exists in `projects` is merged back at
   * count 0 (case-insensitively — the URL may carry any spelling) so its chip
   * and checkbox stay removable.
   */
  const freeTextFacet = (
    rows: { value: string | null; n: number }[],
    selected: string[],
  ): FacetValue[] => {
    const out: FacetValue[] = rows
      .filter((r): r is { value: string; n: number } => r.value !== null)
      .map((r) => ({ value: r.value, label: r.value, count: r.n }));
    for (const v of selected) {
      if (!out.some((o) => o.value.toLowerCase() === v.toLowerCase())) {
        out.push({ value: v, label: v, count: 0 });
      }
    }
    return out;
  };

  const sector = freeTextFacet(sectorRows, f.sector).sort((a, b) =>
    a.label.localeCompare(b.label),
  );

  // Bands sort by magnitude, not alphabetically ("<$1M" before "$10M–$50M").
  const valueband = freeTextFacet(valuebandRows, f.valueband).sort((a, b) => {
    const ra = valueBandRank(a.label);
    const rb = valueBandRank(b.label);
    // Unparseable labels rank Infinity → they tie and fall through to A–Z.
    if (ra !== rb) return ra < rb ? -1 : 1;
    return a.label.localeCompare(b.label);
  });

  const termsRow = termsRows[0];
  const terms: FacetValue[] = TERMS_OF_USE.map((t) => ({
    value: t,
    label: TERMS_LABELS[t],
    count: termsRow?.[t] ?? 0,
  }));

  return {
    company,
    type,
    subtype,
    project: mapLookup(projectRows),
    campaign: mapLookup(campaignRows),
    location: mapLookup(locationRows),
    year,
    orientation,
    added,
    filetype,
    sizeband,
    color,
    tags: tagFacet,
    sector,
    valueband,
    terms,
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

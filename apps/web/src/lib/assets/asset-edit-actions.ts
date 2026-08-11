"use server";

/**
 * Server actions behind the lightbox working pane (spec §§2–4).
 *
 *   loadAssetPane      — role + current editable values + the two EXIF-derived
 *                        Info rows (Author, Date published) that AssetDetail
 *                        (zone B1's contract) does not carry. Cheap: no
 *                        option lists, so opening the lightbox costs one read.
 *   loadEditOptions    — the taxonomy vocabularies, fetched the first time the
 *                        Edit tab is opened (lib/assets/taxonomy-options.ts).
 *   saveAssetText      — Info-tab inline title / description save.
 *   saveAssetMetadata  — Edit-tab full taxonomy save.
 *   listAssetVersions  — Versions-tab history (read-only here; uploading a new
 *                        version is a separate surface).
 *
 * AUTHORIZATION IS RE-CHECKED SERVER-SIDE IN EVERY MUTATION — `canEdit` from
 * loadAssetPane is a UI hint only. requireEditor() (lib/collections/session)
 * is the same gate the collections/public-link actions use: viewers are
 * read-only, full stop.
 *
 * Both mutations rewrite `assets.search_meta` (the denormalised weight-B text
 * feeding the generated search_tsv column — see the schema comment) and call
 * revalidatePath("/media") so the grid behind the overlay reflects the edit.
 */

import { and, asc, desc, eq, inArray, notInArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  assetTags,
  assetVersions,
  assets,
  getDb,
  projects,
  tags,
  users,
} from "@kps-dam/core/db";

import type {
  AssetEditValues,
  AssetPaneData,
  AssetVersionItem,
  OptionsLoad,
  PaneLoad,
  SaveResult,
} from "@/components/assets/panes/pane-types";
import { getIdentity, requireEditor } from "@/lib/collections/session";
import { UUID_RE } from "@/lib/collections/share";
import { withDbRetry } from "@/lib/db";

import { formatBytes, formatDate, fileUrl } from "./format";
import { buildSearchMeta, loadTaxonomyOptions } from "./taxonomy-options";
import { ASSET_TYPES, COMPANIES } from "./types";

/* -------------------------------------------------------------------------- */
/*  Validation                                                                */
/* -------------------------------------------------------------------------- */

const MAX_TAGS = 24;

const uuid = z.string().regex(UUID_RE, "Invalid id.");
/** "" is the wire form of "clear this field" for every optional lookup. */
const optionalUuid = z.union([z.literal(""), uuid]);

const textSchema = z.object({
  assetId: uuid,
  title: z.string().trim().min(1, "A title is required.").max(300).optional(),
  description: z.string().max(4000).optional(),
});

const metadataSchema = z.object({
  assetId: uuid,
  company: z.enum(COMPANIES),
  assetType: z.enum(ASSET_TYPES),
  subtypeId: optionalUuid,
  projectId: optionalUuid,
  campaignId: optionalUuid,
  locationId: optionalUuid,
  year: z.union([z.literal(""), z.string().regex(/^\d{4}$/, "Year must be 4 digits.")]),
  termsOfUse: z.enum(["", "unrestricted", "seek_permission"]),
  description: z.string().max(4000),
  tags: z.array(z.string()).max(MAX_TAGS * 4),
});

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Trim → collapse whitespace → lower-case → dedupe (matches seed-tags.mjs). */
function normalizeTags(raw: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const name = value.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 48);
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/*  EXIF helpers (Info tab: Author · Date published)                          */
/* -------------------------------------------------------------------------- */

/** exiftool -json field names, most specific first. */
const AUTHOR_KEYS = ["Artist", "Creator", "By-line", "Byline", "Author", "XPAuthor", "Credit"];
const PUBLISHED_KEYS = ["DateTimeOriginal", "CreateDate", "DateCreated", "ModifyDate"];

function exifString(exif: Record<string, unknown> | null, keys: string[]): string | null {
  if (exif === null) return null;
  for (const key of keys) {
    const value = exif[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    if (Array.isArray(value)) {
      const first = value.find((v) => typeof v === "string" && v.trim() !== "");
      if (typeof first === "string") return first.trim();
    }
  }
  return null;
}

/** exiftool dates read "2019:05:14 10:22:31" — Date() cannot parse that. */
function exifDateLabel(exif: Record<string, unknown> | null): string | null {
  const raw = exifString(exif, PUBLISHED_KEYS);
  if (raw === null) return null;
  const iso = raw.replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3").replace(" ", "T");
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : formatDate(parsed);
}

/* -------------------------------------------------------------------------- */
/*  Read: current values + role                                               */
/* -------------------------------------------------------------------------- */

type AssetRowForPane = {
  title: string;
  description: string | null;
  company: string;
  assetType: string;
  subtypeId: string | null;
  projectId: string | null;
  campaignId: string | null;
  locationId: string | null;
  year: number | null;
  termsOfUse: string | null;
  currentVersionNo: number;
};

function toValues(row: AssetRowForPane, tagNames: string[]): AssetEditValues {
  return {
    title: row.title,
    description: row.description ?? "",
    company: row.company,
    assetType: row.assetType,
    subtypeId: row.subtypeId ?? "",
    projectId: row.projectId ?? "",
    campaignId: row.campaignId ?? "",
    locationId: row.locationId ?? "",
    year: row.year === null ? "" : String(row.year),
    termsOfUse: row.termsOfUse ?? "",
    tags: tagNames,
  };
}

async function readTagNames(assetId: string): Promise<string[]> {
  const rows = await withDbRetry(() =>
    getDb()
      .select({ name: tags.name })
      .from(assetTags)
      .innerJoin(tags, eq(assetTags.tagId, tags.id))
      .where(eq(assetTags.assetId, assetId))
      .orderBy(asc(tags.name)),
  );
  return rows.map((r) => r.name);
}

export async function loadAssetPane(assetId: string): Promise<PaneLoad> {
  if (!UUID_RE.test(assetId)) return { ok: false, error: "Invalid asset id." };

  const identity = await getIdentity().catch(() => null);
  const role: AssetPaneData["role"] = identity === null ? "anonymous" : identity.role;

  try {
    const row = await withDbRetry(() =>
      getDb().query.assets.findFirst({
        where: eq(assets.id, assetId),
        columns: {
          title: true,
          description: true,
          company: true,
          assetType: true,
          subtypeId: true,
          projectId: true,
          campaignId: true,
          locationId: true,
          year: true,
          termsOfUse: true,
          currentVersionNo: true,
          exif: true,
        },
      }),
    );
    if (row === undefined) return { ok: false, error: "Asset not found." };

    const exif = (row.exif ?? null) as Record<string, unknown> | null;
    const tagNames = await readTagNames(assetId);

    return {
      ok: true,
      data: {
        canEdit: role === "admin" || role === "contributor",
        role,
        values: toValues(row, tagNames),
        author: exifString(exif, AUTHOR_KEYS),
        datePublishedLabel: exifDateLabel(exif),
        currentVersionNo: row.currentVersionNo,
      },
    };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

export async function loadEditOptions(): Promise<OptionsLoad> {
  try {
    // Reading the vocabularies is harmless for viewers, but the Edit tab is
    // editor-only anyway — keep the gate consistent with the mutations.
    await requireEditor();
    return { ok: true, options: await loadTaxonomyOptions() };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

/* -------------------------------------------------------------------------- */
/*  Write: inline title / description (Info tab)                              */
/* -------------------------------------------------------------------------- */

export async function saveAssetText(input: {
  assetId: string;
  title?: string;
  description?: string;
}): Promise<SaveResult> {
  try {
    await requireEditor();
  } catch (err) {
    return { ok: false, error: message(err) };
  }

  const parsed = textSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid value." };
  }
  const { assetId, title, description } = parsed.data;
  if (title === undefined && description === undefined) {
    return { ok: false, error: "Nothing to save." };
  }

  const db = getDb();
  const row = await db.query.assets.findFirst({
    where: eq(assets.id, assetId),
    columns: { id: true, status: true },
  });
  if (row === undefined || row.status === "archived") {
    return { ok: false, error: "Asset not found." };
  }

  try {
    await db
      .update(assets)
      .set({
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined
          ? { description: description.trim() === "" ? null : description }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(assets.id, assetId));
  } catch (err) {
    return { ok: false, error: `Could not save: ${message(err)}` };
  }

  revalidatePath("/media");
  return { ok: true, values: await currentValues(assetId) };
}

/* -------------------------------------------------------------------------- */
/*  Write: full taxonomy (Edit tab)                                           */
/* -------------------------------------------------------------------------- */

export async function saveAssetMetadata(input: {
  assetId: string;
  company: string;
  assetType: string;
  subtypeId: string;
  projectId: string;
  campaignId: string;
  locationId: string;
  year: string;
  termsOfUse: string;
  description: string;
  tags: string[];
}): Promise<SaveResult> {
  try {
    await requireEditor();
  } catch (err) {
    return { ok: false, error: message(err) };
  }

  const parsed = metadataSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid value." };
  }
  const v = parsed.data;
  const db = getDb();

  const row = await db.query.assets.findFirst({
    where: eq(assets.id, v.assetId),
    columns: { id: true, status: true },
  });
  if (row === undefined || row.status === "archived") {
    return { ok: false, error: "Asset not found." };
  }

  /* A sub-type belongs to exactly one asset type; a mismatched pair would
     make the cascading filter lie about this asset forever. */
  if (v.subtypeId !== "") {
    const subtype = await db.query.assetSubtypes.findFirst({
      where: (t, { eq: eqOp }) => eqOp(t.id, v.subtypeId),
      columns: { assetType: true },
    });
    if (subtype === undefined) return { ok: false, error: "Unknown sub-type." };
    if (subtype.assetType !== v.assetType) {
      return { ok: false, error: "That sub-type belongs to a different asset type." };
    }
  }

  const tagNames = normalizeTags(v.tags);

  try {
    /* ---- tags: upsert vocabulary, then reconcile the junction ---------- */
    if (tagNames.length > 0) {
      await db
        .insert(tags)
        .values(tagNames.map((name) => ({ name })))
        .onConflictDoNothing({ target: tags.name });
    }
    const tagRows =
      tagNames.length > 0
        ? await db
            .select({ id: tags.id, name: tags.name })
            .from(tags)
            .where(inArray(tags.name, tagNames))
        : [];
    const keepIds = tagRows.map((t) => t.id);

    await db
      .delete(assetTags)
      .where(
        keepIds.length > 0
          ? and(eq(assetTags.assetId, v.assetId), notInArray(assetTags.tagId, keepIds))
          : eq(assetTags.assetId, v.assetId),
      );
    if (keepIds.length > 0) {
      await db
        .insert(assetTags)
        .values(keepIds.map((tagId) => ({ assetId: v.assetId, tagId })))
        .onConflictDoNothing();
    }

    /* ---- search_meta: project name + tag names (ETL-identical shape) --- */
    let projectName: string | null = null;
    if (v.projectId !== "") {
      const project = await db.query.projects.findFirst({
        where: eq(projects.id, v.projectId),
        columns: { name: true },
      });
      if (project === undefined) return { ok: false, error: "Unknown project." };
      projectName = project.name;
    }

    await db
      .update(assets)
      .set({
        company: v.company,
        assetType: v.assetType,
        subtypeId: v.subtypeId === "" ? null : v.subtypeId,
        projectId: v.projectId === "" ? null : v.projectId,
        campaignId: v.campaignId === "" ? null : v.campaignId,
        locationId: v.locationId === "" ? null : v.locationId,
        year: v.year === "" ? null : Number(v.year),
        termsOfUse: v.termsOfUse === "" ? null : v.termsOfUse,
        description: v.description.trim() === "" ? null : v.description,
        searchMeta: buildSearchMeta(projectName, tagNames),
        updatedAt: new Date(),
      })
      .where(eq(assets.id, v.assetId));
  } catch (err) {
    return { ok: false, error: `Could not save: ${message(err)}` };
  }

  revalidatePath("/media");
  return { ok: true, values: await currentValues(v.assetId) };
}

/** Re-read after a write so the client settles on persisted truth. */
async function currentValues(assetId: string): Promise<AssetEditValues> {
  const row = await getDb().query.assets.findFirst({
    where: eq(assets.id, assetId),
    columns: {
      title: true,
      description: true,
      company: true,
      assetType: true,
      subtypeId: true,
      projectId: true,
      campaignId: true,
      locationId: true,
      year: true,
      termsOfUse: true,
      currentVersionNo: true,
    },
  });
  if (row === undefined) {
    throw new Error("Asset disappeared mid-save.");
  }
  return toValues(row, await readTagNames(assetId));
}

/* -------------------------------------------------------------------------- */
/*  Read: version history (Versions tab)                                      */
/* -------------------------------------------------------------------------- */

export async function listAssetVersions(assetId: string): Promise<AssetVersionItem[]> {
  if (!UUID_RE.test(assetId)) return [];

  // Signed-in only: the whole lightbox is behind middleware, but a server
  // action is its own entry point and must say so itself.
  const identity = await getIdentity().catch(() => null);
  if (identity === null) return [];

  const db = getDb();
  const asset = await withDbRetry(() =>
    db.query.assets.findFirst({
      where: eq(assets.id, assetId),
      columns: {
        currentVersionNo: true,
        originalFilename: true,
        originalKey: true,
        bytes: true,
        width: true,
        height: true,
        uploadedAt: true,
        uploadedBy: true,
      },
    }),
  );
  if (asset === undefined) return [];

  const rows = await withDbRetry(() =>
    db
      .select({
        id: assetVersions.id,
        versionNo: assetVersions.versionNo,
        originalKey: assetVersions.originalKey,
        originalFilename: assetVersions.originalFilename,
        bytes: assetVersions.bytes,
        width: assetVersions.width,
        height: assetVersions.height,
        note: assetVersions.note,
        createdAt: assetVersions.createdAt,
        uploadedByName: users.displayName,
      })
      .from(assetVersions)
      .leftJoin(users, eq(assetVersions.uploadedBy, users.id))
      .where(eq(assetVersions.assetId, assetId))
      .orderBy(desc(assetVersions.versionNo)),
  );

  if (rows.length > 0) {
    return rows.map((r) => ({
      id: r.id,
      versionNo: r.versionNo,
      isCurrent: r.versionNo === asset.currentVersionNo,
      filename: r.originalFilename ?? asset.originalFilename,
      bytesLabel: r.bytes === null ? null : formatBytes(r.bytes),
      dimensionsLabel:
        r.width !== null && r.height !== null ? `${r.width} × ${r.height}px` : null,
      uploadedByName: r.uploadedByName,
      note: r.note,
      createdAtLabel: formatDate(r.createdAt),
      downloadUrl: fileUrl(r.originalKey, true),
    }));
  }

  /* No history rows yet (pre-versioning assets — the ETL and the local
     ingest predate asset_versions): synthesise the live file as version 1 so
     the tab shows the truth instead of an empty state. */
  const uploaderId = asset.uploadedBy;
  let uploader: string | null = null;
  if (uploaderId !== null) {
    const userRow = await withDbRetry(() =>
      db.query.users.findFirst({
        where: eq(users.id, uploaderId),
        columns: { displayName: true },
      }),
    );
    uploader = userRow?.displayName ?? null;
  }

  return [
    {
      id: `${assetId}-v${asset.currentVersionNo}`,
      versionNo: asset.currentVersionNo,
      isCurrent: true,
      filename: asset.originalFilename,
      bytesLabel: formatBytes(asset.bytes),
      dimensionsLabel:
        asset.width !== null && asset.height !== null
          ? `${asset.width} × ${asset.height}px`
          : null,
      uploadedByName: uploader,
      note: null,
      createdAtLabel: formatDate(asset.uploadedAt),
      downloadUrl: fileUrl(asset.originalKey, true),
    },
  ];
}

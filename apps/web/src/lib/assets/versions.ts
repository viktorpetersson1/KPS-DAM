/**
 * Version history + document-viewer source — the READ side of lightbox spec
 * §4 (Versions tab) and §5 (Preview document).
 *
 * server-only: this module pulls drizzle/pg in through @kps-dam/core, exactly
 * like lib/assets/queries.ts. Client components must import **types only**
 * from here (`import type { … } from "@/lib/assets/versions"`, erased at
 * compile time) and get their data through the server actions in
 * lib/assets/version-actions.ts.
 *
 * Contract notes
 * - Everything a row needs is precomputed and JSON-serializable (labels,
 *   URLs); the pane renders strings, it never formats.
 * - `asset_versions` holds one row per version INCLUDING the live one
 *   (packages/core schema), so the list is never empty for a real asset and
 *   `version_no = assets.current_version_no` marks "current".
 * - Per-version bytes are served by GET /api/assets/{id}/versions/{n} — the
 *   only route that knows a superseded original's storage key.
 */

import { and, desc, eq, inArray } from "drizzle-orm";

import { assetRenditions, assetVersions, assets, getDb, users } from "@kps-dam/core/db";

import { withDbRetry } from "@/lib/db";

import { extBadge, fileUrl, formatBytes, formatDate, thumbUrl } from "./format";
import { UUID_RE } from "./search-params";

/* -------------------------------------------------------------------------- */
/*  Types (imported as types by the client components)                        */
/* -------------------------------------------------------------------------- */

/** One row of the Versions tab, fully formatted. */
export interface AssetVersionRow {
  id: string;
  assetId: string;
  versionNo: number;
  /** `version_no === assets.current_version_no` — the file live on the asset. */
  isCurrent: boolean;
  /** Filename as uploaded for this version (falls back to the asset's). */
  filename: string;
  /** Uppercase format badge, e.g. "PDF". */
  ext: string;
  mime: string | null;
  bytes: number | null;
  bytesLabel: string;
  dimensionsLabel: string | null;
  /** users.display_name of the uploader; null for ETL/departed users. */
  uploaderName: string | null;
  note: string | null;
  /** ISO timestamp (sorting/debug); `createdAtLabel` is what the UI shows. */
  createdAt: string;
  createdAtLabel: string;
  /** GET /api/assets/{id}/versions/{n} — streams THIS version's original. */
  downloadUrl: string;
  /**
   * Rendition thumbnail. Only the CURRENT version has one (derivatives always
   * mirror the live file); superseded versions render a neutral file glyph.
   * Carries a ?v= cache-buster because the thumb key never changes.
   */
  thumbUrl: string | null;
}

/** What VersionsPane loads in one round trip: rows + this user's powers. */
export type VersionsView =
  | {
      ok: true;
      assetId: string;
      currentVersionNo: number;
      /** admin | contributor — may upload a replacement file. */
      canUpload: boolean;
      /** admin only — may roll an older version forward. */
      canRestore: boolean;
      versions: AssetVersionRow[];
    }
  | { ok: false; error: string };

/** Result of uploadNewVersion / restoreVersion. */
export type VersionMutation =
  | { ok: true; versionNo: number; message: string }
  | { ok: false; error: string };

/** Everything DocumentViewer needs to render a document (spec §5). */
export interface DocumentSourceOk {
  ok: true;
  assetId: string;
  title: string;
  filename: string;
  ext: string;
  /**
   * 'pdf'   — a real PDF stream the browser can page through;
   * 'image' — no PDF exists (e.g. a PPTX with only Office's own thumbnail),
   *           so page 1 is shown as a raster and page nav is disabled.
   */
  kind: "pdf" | "image";
  /** Inline URL of the PDF (pdf_preview rendition, else the original). */
  pdfUrl: string | null;
  /** Best raster (large → preview → thumb): the 'image' kind, and the poster. */
  imageUrl: string | null;
  /** Attachment URL for the viewer's Download button. */
  downloadUrl: string;
  /** assets.pages — 93 for the brand guidelines PDF. Null when unknown. */
  pageCount: number | null;
  /**
   * True when `pdfUrl` is the ORIGINAL rather than a derivative: that route is
   * session-gated and writes a download_events row per fetch, which is why the
   * viewer buffers it once into a blob instead of re-requesting per page.
   */
  pdfIsOriginal: boolean;
  bytes: number | null;
}

export type DocumentSource = DocumentSourceOk | { ok: false; reason: string };

/* -------------------------------------------------------------------------- */
/*  Version list                                                              */
/* -------------------------------------------------------------------------- */

/** `originals/{assetId}/v{n}/{filename}` — a superseded original is never
 *  overwritten by a same-named replacement (the whole point of history).
 *  v1 keeps whatever key ingest gave it. Exported for version-actions.ts. */
export function versionOriginalKey(
  assetId: string,
  versionNo: number,
  filename: string,
): string {
  const base = filename.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  const safe = base === "" || base === "." || base === ".." ? "original" : base;
  return `originals/${assetId}/v${versionNo}/${safe}`;
}

function dimensions(width: number | null, height: number | null): string | null {
  return width !== null && height !== null ? `${width} × ${height}px` : null;
}

/**
 * Every version of an asset, NEWEST FIRST, joined to the uploader's display
 * name. Returns [] for an unknown id (never throws for the UI's sake — the
 * caller renders an error state from the action wrapper instead).
 */
export async function listVersions(assetId: string): Promise<AssetVersionRow[]> {
  if (!UUID_RE.test(assetId)) return [];
  const db = getDb();

  const asset = await withDbRetry(() =>
    db.query.assets.findFirst({
      where: eq(assets.id, assetId),
      columns: { id: true, currentVersionNo: true, originalFilename: true, mime: true },
    }),
  );
  if (!asset) return [];

  const rows = await withDbRetry(() =>
    db
      .select({
        id: assetVersions.id,
        versionNo: assetVersions.versionNo,
        originalFilename: assetVersions.originalFilename,
        bytes: assetVersions.bytes,
        mime: assetVersions.mime,
        width: assetVersions.width,
        height: assetVersions.height,
        note: assetVersions.note,
        createdAt: assetVersions.createdAt,
        uploaderName: users.displayName,
      })
      .from(assetVersions)
      .leftJoin(users, eq(assetVersions.uploadedBy, users.id))
      .where(eq(assetVersions.assetId, assetId))
      .orderBy(desc(assetVersions.versionNo)),
  );

  return rows.map((row) => {
    const isCurrent = row.versionNo === asset.currentVersionNo;
    const filename = row.originalFilename ?? asset.originalFilename;
    const mime = row.mime ?? asset.mime;
    return {
      id: row.id,
      assetId,
      versionNo: row.versionNo,
      isCurrent,
      filename,
      ext: extBadge(filename, mime),
      mime: row.mime,
      bytes: row.bytes,
      bytesLabel: row.bytes === null ? "—" : formatBytes(row.bytes),
      dimensionsLabel: dimensions(row.width, row.height),
      uploaderName: row.uploaderName,
      note: row.note,
      createdAt: row.createdAt.toISOString(),
      createdAtLabel: formatDate(row.createdAt),
      downloadUrl: `/api/assets/${assetId}/versions/${row.versionNo}`,
      thumbUrl: isCurrent ? `${thumbUrl(assetId)}?v=${asset.currentVersionNo}` : null,
    } satisfies AssetVersionRow;
  });
}

/* -------------------------------------------------------------------------- */
/*  Document viewer source                                                    */
/* -------------------------------------------------------------------------- */

/** MIME types the "Preview document" pill is offered for. */
const DOCUMENT_MIMES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "application/vnd.ms-powerpoint",
]);

/** Extensions that mean "document" whatever the stored MIME claims. */
const DOCUMENT_EXTENSIONS = ["pdf", "pptx", "ppsx", "potx", "docx", "doc", "ppt"];

/**
 * Is this a PDF/PPTX/DOCX-family asset? Mirrored (deliberately, for the
 * client bundle) by isDocumentAsset() in components/assets/DocumentViewer.tsx
 * — keep the two in step.
 */
export function isDocumentMime(mime: string, filename: string): boolean {
  if (DOCUMENT_MIMES.has(mime.trim().toLowerCase())) return true;
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
  return DOCUMENT_EXTENSIONS.includes(ext);
}

/** Raster fallbacks, best first. */
const RASTER_KINDS = ["large", "preview", "thumb"] as const;

/**
 * Resolve what the document viewer should display.
 *
 * Preference order for the paged view:
 *   1. the `pdf_preview` rendition (a converted PDF — public derivative URL,
 *      no audit row, no session gate), then
 *   2. the ORIGINAL when it is itself a PDF (session-gated + audited).
 * Anything else falls back to the single rendered page we do have.
 */
export async function getDocumentSource(assetId: string): Promise<DocumentSource> {
  if (!UUID_RE.test(assetId)) return { ok: false, reason: "Invalid asset id." };
  const db = getDb();

  const asset = await withDbRetry(() =>
    db.query.assets.findFirst({
      where: eq(assets.id, assetId),
      columns: {
        id: true,
        status: true,
        title: true,
        mime: true,
        bytes: true,
        pages: true,
        originalKey: true,
        originalFilename: true,
      },
    }),
  );
  if (!asset || asset.status === "archived") return { ok: false, reason: "Asset not found." };
  if (!isDocumentMime(asset.mime, asset.originalFilename)) {
    return { ok: false, reason: "This asset is not a document." };
  }

  const renditionRows = await withDbRetry(() =>
    db
      .select({ kind: assetRenditions.kind, s3Key: assetRenditions.s3Key })
      .from(assetRenditions)
      .where(
        and(
          eq(assetRenditions.assetId, asset.id),
          inArray(assetRenditions.kind, ["pdf_preview", ...RASTER_KINDS]),
        ),
      ),
  );
  const byKind = new Map(renditionRows.map((r) => [r.kind, r.s3Key]));

  const pdfRenditionKey = byKind.get("pdf_preview");
  const originalIsPdf =
    asset.mime.trim().toLowerCase() === "application/pdf" ||
    asset.originalFilename.toLowerCase().endsWith(".pdf");

  const pdfUrl =
    pdfRenditionKey !== undefined
      ? fileUrl(pdfRenditionKey)
      : originalIsPdf
        ? fileUrl(asset.originalKey)
        : null;

  const rasterKey = RASTER_KINDS.map((k) => byKind.get(k)).find(
    (k): k is string => k !== undefined,
  );

  if (pdfUrl === null && rasterKey === undefined) {
    return {
      ok: false,
      reason: "No preview has been generated for this document yet.",
    };
  }

  return {
    ok: true,
    assetId: asset.id,
    title: asset.title,
    filename: asset.originalFilename,
    ext: extBadge(asset.originalFilename, asset.mime),
    kind: pdfUrl !== null ? "pdf" : "image",
    pdfUrl,
    imageUrl: rasterKey === undefined ? null : fileUrl(rasterKey),
    // Download the exact document being viewed: the converted PDF when that is
    // what is on screen, otherwise the original.
    downloadUrl:
      pdfRenditionKey !== undefined
        ? fileUrl(pdfRenditionKey, true)
        : fileUrl(asset.originalKey, true),
    pageCount: asset.pages,
    pdfIsOriginal: pdfRenditionKey === undefined && pdfUrl !== null,
    bytes: asset.bytes,
  };
}

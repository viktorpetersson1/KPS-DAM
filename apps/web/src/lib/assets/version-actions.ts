"use server";

/**
 * Version server actions — lightbox spec §4 ("Upload new version" / "Restore")
 * plus the two client-callable reads the Versions tab and the document viewer
 * need. Every export here is an async server action; the types live in
 * lib/assets/versions.ts (imported as types by the client components).
 *
 * ── The versioning contract (why this exists at all) ──────────────────────
 * Replacing a file MUST NOT create a new asset. `assets.id`, `assets.public_id`
 * and therefore every /f/{publicId} link-to-file URL, every `shares` row, every
 * collection membership and every embed keeps working across a version bump —
 * that is the whole point, and it is why the update below never touches
 * `public_id` and never inserts an asset row.
 *
 * A version bump is: store the new original under a version-scoped key →
 * INSERT asset_versions(max+1) → UPDATE the asset's storage facts +
 * current_version_no → REPLACE asset_renditions from freshly generated
 * derivatives. The DB half runs in ONE transaction; the storage half is
 * write-then-commit (an orphaned object is harmless, a committed row pointing
 * at missing bytes is not).
 *
 * Derivatives are regenerated through processUpload() in lib/upload/process.ts
 * — the /upload flow's wrapper around generatePreviews() from lib/previews
 * (mupdf · yauzl · ag-psd · ffmpeg-static · sharp). Same engine, same
 * extension-aware MIME map, so a replaced file is indistinguishable from a
 * fresh upload of the same bytes.
 *
 * Roles (re-checked here, never trusted from the client):
 *   uploadNewVersion — admin | contributor (requireEditor)
 *   restoreVersion   — admin only (spec: "Restore (admin)")
 *   loadVersions / loadDocumentSource — any signed-in user (read)
 */

import { Buffer } from "node:buffer";

import { and, desc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import { assetRenditions, assetVersions, assets, getDb } from "@kps-dam/core/db";
import { getStorage, renditionKey } from "@kps-dam/core/storage";

import { getIdentity, requireEditor, type Identity } from "@/lib/collections/session";
import { processUpload, type ProcessedUpload } from "@/lib/upload/process";

import { UUID_RE } from "./search-params";
import {
  getDocumentSource,
  listVersions,
  versionOriginalKey,
  type DocumentSource,
  type VersionMutation,
  type VersionsView,
} from "./versions";

/** Hard ceiling on one version's bytes — matches next.config bodySizeLimit. */
const MAX_VERSION_BYTES = 512 * 1024 * 1024;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/* -------------------------------------------------------------------------- */
/*  Reads                                                                     */
/* -------------------------------------------------------------------------- */

/** Versions tab payload: the rows plus what this user is allowed to do. */
export async function loadVersions(assetId: string): Promise<VersionsView> {
  const identity = await getIdentity().catch(() => null);
  if (!identity) return { ok: false, error: "Sign in to see version history." };
  if (!UUID_RE.test(assetId)) return { ok: false, error: "Invalid asset id." };

  try {
    const versions = await listVersions(assetId);
    if (versions.length === 0) {
      return { ok: false, error: "No version history for this asset." };
    }
    const current = versions.find((v) => v.isCurrent) ?? versions[0];
    return {
      ok: true,
      assetId,
      currentVersionNo: current.versionNo,
      canUpload: identity.role !== "viewer",
      canRestore: identity.role === "admin",
      versions,
    };
  } catch (error) {
    console.error("[versions] list failed:", error);
    return { ok: false, error: "Could not load version history — try again shortly." };
  }
}

/** Document-viewer source (spec §5). Any signed-in user may preview. */
export async function loadDocumentSource(assetId: string): Promise<DocumentSource> {
  const identity = await getIdentity().catch(() => null);
  if (!identity) return { ok: false, reason: "Sign in to preview this document." };
  try {
    return await getDocumentSource(assetId);
  } catch (error) {
    console.error("[document-viewer] source lookup failed:", error);
    return { ok: false, reason: "Could not open this document — try again shortly." };
  }
}

/* -------------------------------------------------------------------------- */
/*  Shared commit path                                                        */
/* -------------------------------------------------------------------------- */

interface CommitInput {
  assetId: string;
  /** The new current file's bytes (already read into memory). */
  buffer: Buffer;
  filename: string;
  /** Browser-reported type, a hint only — the extension map wins. */
  mimeHint?: string;
  /**
   * Restore only: reuse the version's EXISTING storage key instead of writing
   * the bytes again. The schema prescribes this ("rollback = insert a new
   * version pointing at an older key, never a mutate-in-place") and it is safe
   * because superseded originals are never deleted.
   */
  reuseKey?: string;
  note: string | null;
  uploadedBy: string | null;
}

/** Derivation failure must not block a legitimate file replacement. */
function failedDerivation(mimeHint: string | undefined, reason: string): ProcessedUpload {
  return {
    width: null,
    height: null,
    mime: mimeHint && mimeHint !== "application/octet-stream" ? mimeHint : "application/octet-stream",
    dominantColors: [],
    renditions: [],
    deriveStatus: "none",
    deriveReason: reason,
    pages: null,
    durationSeconds: null,
    handler: "unsupported",
  };
}

/**
 * Write version N+1 and make it current. Returns the new version number.
 * Throws on any failure the caller should surface verbatim.
 */
async function commitVersion(input: CommitInput): Promise<number> {
  const db = getDb();
  const storage = getStorage();

  const asset = await db.query.assets.findFirst({
    where: eq(assets.id, input.assetId),
    columns: { id: true, status: true, currentVersionNo: true },
  });
  if (!asset) throw new Error("Asset not found.");
  if (asset.status === "archived") {
    throw new Error("This asset is archived — restore it before uploading a new version.");
  }

  /* ---- derivatives (never fatal: a broken file still versions) ---- */
  let processed: ProcessedUpload;
  let derivationThrew = false;
  try {
    processed = await processUpload(input.buffer, input.filename, input.mimeHint);
  } catch (error) {
    console.error("[versions] derivative generation failed:", error);
    derivationThrew = true;
    processed = failedDerivation(input.mimeHint, message(error));
  }
  const mime =
    processed.mime ??
    (input.mimeHint && input.mimeHint !== "" ? input.mimeHint : "application/octet-stream");

  /* ---- next version number (max over history AND the asset row) ---- */
  const [latest] = await db
    .select({ versionNo: assetVersions.versionNo })
    .from(assetVersions)
    .where(eq(assetVersions.assetId, input.assetId))
    .orderBy(desc(assetVersions.versionNo))
    .limit(1);
  const nextNo = Math.max(latest?.versionNo ?? 0, asset.currentVersionNo) + 1;

  /* ---- storage writes BEFORE the transaction ---- */
  const originalKeyForVersion =
    input.reuseKey ?? versionOriginalKey(input.assetId, nextNo, input.filename);
  if (input.reuseKey === undefined) {
    await storage.put(originalKeyForVersion, input.buffer, { contentType: mime });
  }

  const renditionRows: Array<typeof assetRenditions.$inferInsert> = [];
  for (const rendition of processed.renditions) {
    const key = renditionKey(input.assetId, rendition.kind, rendition.ext);
    await storage.put(key, rendition.data, { contentType: rendition.mime });
    renditionRows.push({
      assetId: input.assetId,
      kind: rendition.kind,
      s3Key: key,
      mime: rendition.mime,
      bytes: rendition.bytes,
      width: rendition.width,
      height: rendition.height,
    });
  }

  // Renditions that the previous file had and this one does not (e.g. a video
  // replaced by a PDF leaves poster/video_preview behind).
  const previousRenditions = await db
    .select({ s3Key: assetRenditions.s3Key })
    .from(assetRenditions)
    .where(eq(assetRenditions.assetId, input.assetId));
  const freshKeys = new Set(renditionRows.map((r) => r.s3Key));

  /* ---- one transaction: history row + asset facts + renditions ---- */
  await db.transaction(async (tx) => {
    await tx.insert(assetVersions).values({
      assetId: input.assetId,
      versionNo: nextNo,
      originalKey: originalKeyForVersion,
      originalFilename: input.filename,
      bytes: input.buffer.byteLength,
      mime,
      width: processed.width,
      height: processed.height,
      uploadedBy: input.uploadedBy,
      note: input.note,
    });

    await tx
      .update(assets)
      .set({
        // NOTE: id and public_id are deliberately absent — share links,
        // /f/{publicId} URLs and embeds must survive a version bump.
        originalKey: originalKeyForVersion,
        originalFilename: input.filename,
        mime,
        bytes: input.buffer.byteLength,
        width: processed.width,
        height: processed.height,
        pages: processed.pages,
        durationSeconds: processed.durationSeconds,
        ...(processed.dominantColors.length > 0
          ? { dominantColors: processed.dominantColors }
          : {}),
        currentVersionNo: nextNo,
        // 'none' = this format genuinely has no preview; 'failed' = the
        // pipeline threw (schema semantics, packages/core deriveStatusEnum).
        deriveStatus: derivationThrew
          ? "failed"
          : processed.renditions.length > 0
            ? "done"
            : "none",
        deriveError: processed.deriveReason,
        updatedAt: new Date(),
      })
      .where(eq(assets.id, input.assetId));

    // Replace, never merge: the renditions must describe the CURRENT file.
    await tx.delete(assetRenditions).where(eq(assetRenditions.assetId, input.assetId));
    if (renditionRows.length > 0) {
      await tx.insert(assetRenditions).values(renditionRows);
    }
  });

  // Best effort, post-commit: drop derivative objects nothing points at now.
  for (const old of previousRenditions) {
    if (!freshKeys.has(old.s3Key)) {
      await storage.delete(old.s3Key).catch(() => {});
    }
  }

  return nextNo;
}

function revalidateAsset(assetId: string): void {
  revalidatePath("/media");
  revalidatePath(`/media/${assetId}`);
  revalidatePath("/collections");
}

/* -------------------------------------------------------------------------- */
/*  Mutations                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Replace the asset's file with `file`, as version N+1. The asset id, its
 * public_id and every share link survive unchanged.
 */
export async function uploadNewVersion(
  assetId: string,
  file: File,
  note?: string,
): Promise<VersionMutation> {
  let identity: Identity;
  try {
    identity = await requireEditor();
  } catch (err) {
    return { ok: false, error: message(err) };
  }

  if (!UUID_RE.test(assetId)) return { ok: false, error: "Invalid asset id." };
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, error: "Choose a file to upload as the new version." };
  }
  if (file.size > MAX_VERSION_BYTES) {
    return { ok: false, error: "That file is too large (512 MB maximum)." };
  }

  const trimmedNote = (note ?? "").trim();
  if (trimmedNote.length > 500) {
    return { ok: false, error: "Keep the version note under 500 characters." };
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const versionNo = await commitVersion({
      assetId,
      buffer,
      filename: file.name,
      mimeHint: file.type === "" ? undefined : file.type,
      note: trimmedNote === "" ? null : trimmedNote,
      uploadedBy: identity.user.id,
    });
    revalidateAsset(assetId);
    return {
      ok: true,
      versionNo,
      message: `Uploaded as v${versionNo}. The asset id and every share link are unchanged.`,
    };
  } catch (error) {
    console.error("[versions] upload failed:", error);
    return { ok: false, error: message(error) };
  }
}

/**
 * Roll an older version forward: writes a NEW version row pointing at the old
 * file and regenerates derivatives from it. History is never deleted, so
 * "restore v1" on a v3 asset produces v4 (a copy of v1), not a rewind.
 */
export async function restoreVersion(
  assetId: string,
  versionNo: number,
): Promise<VersionMutation> {
  let identity: Identity;
  try {
    identity = await requireEditor();
  } catch (err) {
    return { ok: false, error: message(err) };
  }
  if (identity.role !== "admin") {
    return { ok: false, error: "Only admins can restore an older version." };
  }
  if (!UUID_RE.test(assetId)) return { ok: false, error: "Invalid asset id." };
  if (!Number.isInteger(versionNo) || versionNo < 1) {
    return { ok: false, error: "Invalid version number." };
  }

  try {
    const db = getDb();
    const asset = await db.query.assets.findFirst({
      where: eq(assets.id, assetId),
      columns: { id: true, currentVersionNo: true },
    });
    if (!asset) return { ok: false, error: "Asset not found." };
    if (asset.currentVersionNo === versionNo) {
      return { ok: false, error: `v${versionNo} is already the current version.` };
    }

    const [source] = await db
      .select({
        originalKey: assetVersions.originalKey,
        originalFilename: assetVersions.originalFilename,
        mime: assetVersions.mime,
      })
      .from(assetVersions)
      .where(and(eq(assetVersions.assetId, assetId), eq(assetVersions.versionNo, versionNo)))
      .limit(1);
    if (!source) return { ok: false, error: `v${versionNo} is not in this asset's history.` };

    // Read the archived bytes back so derivatives can be regenerated from the
    // file that is about to become current.
    const object = await getStorage().getStream(source.originalKey);
    if (object.bytes !== undefined && object.bytes > MAX_VERSION_BYTES) {
      return { ok: false, error: "That version's file is too large to restore in one request." };
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of object.stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      total += buf.length;
      if (total > MAX_VERSION_BYTES) {
        (object.stream as unknown as { destroy?: () => void }).destroy?.();
        return { ok: false, error: "That version's file is too large to restore in one request." };
      }
      chunks.push(buf);
    }

    const filename = source.originalFilename ?? `v${versionNo}`;
    const newVersionNo = await commitVersion({
      assetId,
      buffer: Buffer.concat(chunks),
      filename,
      mimeHint: source.mime ?? undefined,
      // Point at the archived object rather than duplicating the bytes.
      reuseKey: source.originalKey,
      note: `Restored from v${versionNo}`,
      uploadedBy: identity.user.id,
    });
    revalidateAsset(assetId);
    return {
      ok: true,
      versionNo: newVersionNo,
      message: `v${versionNo} is current again, saved as v${newVersionNo}.`,
    };
  } catch (error) {
    console.error("[versions] restore failed:", error);
    return { ok: false, error: message(error) };
  }
}

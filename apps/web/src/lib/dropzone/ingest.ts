/**
 * Dropzone ingest — the storage + DB half of /api/public/dropzone (Task A3).
 * Server-only (drizzle + sharp via lib/upload/process).
 *
 * One submission = one upload_batches row (source 'dropzone', submitter
 * fields) + one assets row per file with status 'inbox' (invisible to the
 * asset bank until an admin approves it in /inbox — schema.ts lifecycle).
 *
 * Derivatives: images are processed INLINE with sharp via the B2 zone's
 * processImage (imported, never copied — specs must stay identical to
 * lib/upload/process.ts / the worker pipeline). Non-images (PDF/PPTX/DOCX)
 * and images sharp cannot decode locally (HEIC on prebuilt binaries) stay
 * derive_status 'pending' for the future worker.
 *
 * NOTE on scan_status: PLAN.md quarantines dropzone uploads behind a
 * GuardDuty malware scan at AWS time. upload_batches has no scan column in
 * the schema contract, so the local build records the skip per asset in the
 * `custom` jsonb escape hatch: { scan_status: "skipped-local" }.
 */
import { randomUUID } from "node:crypto";

import { assetRenditions, assets, getDb, uploadBatches } from "@kps-dam/core/db";
import { getStorage, originalKey, renditionKey } from "@kps-dam/core/storage";

import { processImage } from "@/lib/upload/process";
import { makeAssetPublicId } from "@/lib/collections/share";

import {
  DOCUMENT_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MIME_BY_EXTENSION,
  fileExtension,
} from "./constants";

export interface DropzoneSubmission {
  guestName: string;
  guestEmail: string;
  note: string | null;
  files: File[];
}

export interface DropzoneResult {
  batchId: string;
  saved: Array<{ assetId: string; filename: string }>;
  errors: Array<{ filename: string; error: string }>;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Filename stem → asset title (Bynder parity, mirrors lib/upload/actions). */
function titleFromFilename(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? name;
  const stem = base.replace(/\.[^.]+$/, "").trim();
  return stem === "" ? base : stem;
}

const IMAGE_EXT_SET = new Set<string>(IMAGE_EXTENSIONS);

/**
 * Persist one dropzone submission. Files are assumed pre-validated
 * (extension + size caps — the route handler owns request-shape rejection);
 * per-file processing failures are collected, never thrown.
 */
export async function ingestDropzoneSubmission(
  submission: DropzoneSubmission,
): Promise<DropzoneResult> {
  const db = getDb();
  const storage = getStorage();

  const [batch] = await db
    .insert(uploadBatches)
    .values({
      source: "dropzone",
      guestName: submission.guestName,
      guestEmail: submission.guestEmail,
      note: submission.note,
    })
    .returning({ id: uploadBatches.id });

  const saved: DropzoneResult["saved"] = [];
  const errors: DropzoneResult["errors"] = [];
  const year = new Date().getFullYear();

  for (const file of submission.files) {
    try {
      const buffer = Buffer.from(await file.arrayBuffer());
      const ext = fileExtension(file.name);
      const isImage = IMAGE_EXT_SET.has(ext);

      let mime = file.type || MIME_BY_EXTENSION[ext] || "application/octet-stream";
      let width: number | null = null;
      let height: number | null = null;
      let dominantColors: string[] | undefined;
      let deriveStatus: "done" | "pending" = "pending";
      let processedRenditions: Awaited<ReturnType<typeof processImage>>["renditions"] = [];

      if (isImage) {
        try {
          const processed = await processImage(buffer);
          mime = processed.mime ?? mime;
          width = processed.width;
          height = processed.height;
          dominantColors = processed.dominantColors;
          processedRenditions = processed.renditions;
          deriveStatus = "done";
        } catch {
          // sharp can't decode it locally (e.g. HEIC on prebuilt binaries):
          // keep the original, let the future worker derive previews.
          deriveStatus = "pending";
        }
      }

      const assetId = randomUUID();
      const origKey = originalKey(assetId, file.name);
      await storage.put(origKey, buffer, { contentType: mime });

      const renditionRows: Array<typeof assetRenditions.$inferInsert> = [];
      for (const rendition of processedRenditions) {
        const key = renditionKey(assetId, rendition.kind, rendition.ext);
        await storage.put(key, rendition.data, { contentType: rendition.mime });
        renditionRows.push({
          assetId,
          kind: rendition.kind,
          s3Key: key,
          mime: rendition.mime,
          bytes: rendition.bytes,
          width: rendition.width,
          height: rendition.height,
        });
      }

      // Taxonomy defaults: submitter picks nothing — admins classify in the
      // Inbox. PNG/SVG → graphic (mirrors upload/ingest); docs per extension.
      const assetType = isImage
        ? mime === "image/png" || mime === "image/svg+xml"
          ? "graphic"
          : "photography"
        : (DOCUMENT_EXTENSIONS[ext] ?? "document");

      await db.transaction(async (tx) => {
        await tx.insert(assets).values({
          id: assetId,
          publicId: makeAssetPublicId(),
          company: "kps", // null-safe default; admin can flip to Mart on approve
          assetType,
          year,
          status: "inbox",
          title: titleFromFilename(file.name),
          originalFilename: file.name,
          originalKey: origKey,
          mime,
          bytes: buffer.byteLength,
          width,
          height,
          dominantColors,
          deriveStatus,
          custom: { scan_status: "skipped-local" },
          uploadBatchId: batch.id,
        });
        if (renditionRows.length > 0) {
          await tx.insert(assetRenditions).values(renditionRows);
        }
      });

      saved.push({ assetId, filename: file.name });
    } catch (err) {
      errors.push({ filename: file.name, error: message(err) });
    }
  }

  return { batchId: batch.id, saved, errors };
}

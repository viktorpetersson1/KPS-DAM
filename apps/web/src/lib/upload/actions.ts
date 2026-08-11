"use server";

/**
 * /upload server action (zone B2): multi-file image upload, derivatives
 * processed INLINE with sharp (local-first stand-in for the SQS worker —
 * PLAN.md Part 4 REVISED), storage via @kps-dam/core/storage helpers.
 *
 * Per file: save original → thumb/preview/large renditions → assets row
 * (derive_status 'done', title from filename, company from the form select,
 * year = current, uploaded_by = session user resolved/created by email) +
 * asset_renditions rows (+ optional collection_assets append). Then redirect
 * to /media (the asset bank).
 *
 * NOTE: requires next.config.ts experimental.serverActions.bodySizeLimit —
 * the 1 MB default rejects any real photograph.
 */
import { randomUUID } from "node:crypto";

import { eq, max } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  assetRenditions,
  assets,
  collectionAssets,
  collections,
  getDb,
  uploadBatches,
} from "@kps-dam/core/db";
import { getStorage, originalKey, renditionKey } from "@kps-dam/core/storage";

import { requireEditor, type Identity } from "@/lib/collections/session";
import { UUID_RE, makeAssetPublicId } from "@/lib/collections/share";
import { notifyUploadComplete } from "@/lib/notifications/create";

import { processImage } from "./process";

export interface UploadState {
  /** Per-file failure messages (empty on full success — which redirects). */
  error?: string;
  /** How many files made it in (also set alongside partial failures). */
  uploaded?: number;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Filename stem → asset title (Bynder parity: title from filename). */
function titleFromFilename(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? name;
  const stem = base.replace(/\.[^.]+$/, "").trim();
  return stem === "" ? base : stem;
}

export async function uploadAssets(
  _prev: UploadState,
  formData: FormData,
): Promise<UploadState> {
  let identity: Identity;
  try {
    identity = await requireEditor();
  } catch (err) {
    return { error: message(err) };
  }

  const company = formData.get("company");
  if (company !== "kps" && company !== "mart") {
    return { error: "Pick a company (KPS or Mart)." };
  }

  const collectionIdRaw = String(formData.get("collectionId") ?? "").trim();
  const collectionId = collectionIdRaw === "" ? null : collectionIdRaw;
  if (collectionId && !UUID_RE.test(collectionId)) {
    return { error: "Invalid collection selection." };
  }

  const files = formData
    .getAll("files")
    .filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) {
    return { error: "Choose at least one image file." };
  }

  const db = getDb();
  const storage = getStorage();

  if (collectionId) {
    const [collection] = await db
      .select({ id: collections.id })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .limit(1);
    if (!collection) return { error: "The selected collection no longer exists." };
  }

  // One batch row for the whole submission (provenance, PLAN schema).
  const [batch] = await db
    .insert(uploadBatches)
    .values({ source: "portal", uploaderId: identity.user.id })
    .returning({ id: uploadBatches.id });

  // Append new collection members after the current curator order.
  let nextPosition = 0;
  if (collectionId) {
    const [{ maxPosition }] = await db
      .select({ maxPosition: max(collectionAssets.position) })
      .from(collectionAssets)
      .where(eq(collectionAssets.collectionId, collectionId));
    nextPosition = (maxPosition ?? 0) + 1;
  }

  const year = new Date().getFullYear();
  const errors: string[] = [];
  let uploaded = 0;

  for (const file of files) {
    try {
      const buffer = Buffer.from(await file.arrayBuffer());

      // Trust the bytes, not the browser: sharp throws on non-images.
      const processed = await processImage(buffer);
      const mime = processed.mime ?? (file.type || "application/octet-stream");
      if (!mime.startsWith("image/")) {
        throw new Error("only image files are supported in the MVP");
      }

      const assetId = randomUUID();
      const origKey = originalKey(assetId, file.name);
      await storage.put(origKey, buffer, { contentType: mime });

      const renditionRows: Array<typeof assetRenditions.$inferInsert> = [];
      for (const rendition of processed.renditions) {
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

      // PNG/SVG uploads are brand artwork, not photography (mirrors ingest).
      const assetType =
        mime === "image/png" || mime === "image/svg+xml" ? "graphic" : "photography";

      const position = nextPosition;
      await db.transaction(async (tx) => {
        await tx.insert(assets).values({
          id: assetId,
          publicId: makeAssetPublicId(),
          company,
          assetType,
          year,
          status: "active",
          title: titleFromFilename(file.name),
          originalFilename: file.name,
          originalKey: origKey,
          mime,
          bytes: buffer.byteLength,
          width: processed.width,
          height: processed.height,
          dominantColors: processed.dominantColors,
          deriveStatus: "done",
          uploadBatchId: batch.id,
          uploadedBy: identity.user.id,
        });
        await tx.insert(assetRenditions).values(renditionRows);
        if (collectionId) {
          await tx
            .insert(collectionAssets)
            .values({ collectionId, assetId, position })
            .onConflictDoNothing();
        }
      });

      if (collectionId) nextPosition++;
      uploaded++;
    } catch (err) {
      errors.push(`${file.name}: ${message(err)}`);
    }
  }

  if (collectionId && uploaded > 0) {
    await db
      .update(collections)
      .set({ updatedAt: new Date() })
      .where(eq(collections.id, collectionId));
    revalidatePath(`/collections/${collectionId}`);
  }
  revalidatePath("/media");
  revalidatePath("/collections");

  // GAP 9: ring the uploader's bell. Never let this fail the upload.
  try {
    if (uploaded > 0)
      await notifyUploadComplete({ uploaderId: identity.user.id, count: uploaded, collectionId });
  } catch (err) {
    console.warn("[upload] notification failed:", err);
  }

  if (errors.length > 0) {
    return { uploaded, error: errors.join(" · ") };
  }
  redirect("/media");
}

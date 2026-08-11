/**
 * /inbox read-side (Task A3) — server-only (drizzle via @kps-dam/core).
 *
 * The Inbox is the moderation queue for the public dropzone: every asset
 * with status='inbox', grouped by its upload batch (submitter, date,
 * message) newest-first. Thumbs come from the standard derivatives route
 * (/api/files/…) where the inline sharp pass produced one; documents and
 * undecodable images show the format badge instead.
 */
import { asc, desc, eq } from "drizzle-orm";

import { assetSubtypes, assets, getDb } from "@kps-dam/core/db";

import { withDbRetry } from "../db";
import { extBadge, fileUrl, formatBytes, formatDate } from "../assets/format";

export interface InboxAsset {
  id: string;
  title: string;
  originalFilename: string;
  format: string;
  bytesLabel: string;
  assetType: string;
  company: string;
  deriveStatus: string;
  thumbUrl: string | null;
  uploadedAtLabel: string;
}

export interface InboxBatch {
  /** Null for legacy inbox rows without a batch (defensive; shouldn't happen). */
  id: string | null;
  source: string;
  submitterName: string | null;
  submitterEmail: string | null;
  note: string | null;
  createdAtLabel: string;
  assets: InboxAsset[];
}

export interface SubtypeOption {
  id: string;
  label: string;
  assetType: string;
}

/** All inbox assets grouped by batch, newest batch first. */
export function listInboxBatches(): Promise<InboxBatch[]> {
  return withDbRetry(listInboxBatchesInner);
}

async function listInboxBatchesInner(): Promise<InboxBatch[]> {
  const db = getDb();
  const rows = await db.query.assets.findMany({
    where: eq(assets.status, "inbox"),
    orderBy: [desc(assets.uploadedAt)],
    with: {
      uploadBatch: true,
      renditions: true,
    },
  });

  const batches = new Map<string, InboxBatch>();
  for (const row of rows) {
    const batch = row.uploadBatch;
    const key = batch?.id ?? "no-batch";
    let group = batches.get(key);
    if (!group) {
      group = {
        id: batch?.id ?? null,
        source: batch?.source ?? "unknown",
        submitterName: batch?.guestName ?? null,
        submitterEmail: batch?.guestEmail ?? null,
        note: batch?.note ?? null,
        createdAtLabel: formatDate(batch?.createdAt ?? row.uploadedAt),
        assets: [],
      };
      batches.set(key, group);
    }

    const thumb =
      row.renditions.find((r) => r.kind === "thumb") ??
      row.renditions.find((r) => r.kind === "preview");

    group.assets.push({
      id: row.id,
      title: row.title,
      originalFilename: row.originalFilename,
      format: extBadge(row.originalFilename, row.mime),
      bytesLabel: formatBytes(row.bytes),
      assetType: row.assetType,
      company: row.company,
      deriveStatus: row.deriveStatus,
      thumbUrl: thumb ? fileUrl(thumb.s3Key) : null,
      uploadedAtLabel: formatDate(row.uploadedAt),
    });
  }

  // Rows arrive newest-asset-first, so insertion order ≈ newest batch first.
  return [...batches.values()];
}

/** Sub-type vocabulary for the approve quick-select (grouped by parent type). */
export function listSubtypeOptions(): Promise<SubtypeOption[]> {
  return withDbRetry(() =>
    getDb()
      .select({
        id: assetSubtypes.id,
        label: assetSubtypes.label,
        assetType: assetSubtypes.assetType,
      })
      .from(assetSubtypes)
      .orderBy(asc(assetSubtypes.assetType), asc(assetSubtypes.sortOrder), asc(assetSubtypes.label)),
  );
}

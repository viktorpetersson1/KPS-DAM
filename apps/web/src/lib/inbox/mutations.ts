/**
 * Inbox moderation mutations (Task A3) — the DB/storage half, kept free of
 * Next.js/auth imports so a plain node harness can exercise the exact
 * mutation paths (mirrors createCollectionRecord in lib/collections/queries).
 * Authorization lives in lib/inbox/actions.ts (admin-only server actions) —
 * NEVER export these from a "use server" file.
 *
 * Invariants:
 *  - Only status='inbox' rows are touched: approve flips exactly inbox →
 *    active; reject hard-deletes ONLY inbox rows (they never entered the
 *    bank, have no audit trail, and the submitter is untrusted — this is
 *    the one sanctioned hard-delete in the lifecycle; everything else
 *    archives per schema.ts).
 *  - Reject removes storage objects (original + renditions) BEFORE the row,
 *    so a crash leaves an orphan row (visible, retryable) rather than
 *    orphan bytes on disk.
 */
import { and, eq } from "drizzle-orm";

import { assets, assetSubtypes, getDb } from "@kps-dam/core/db";
import { getStorage } from "@kps-dam/core/storage";

export interface ApproveOptions {
  /** Optional quick-select overrides applied at approval time. */
  company?: "kps" | "mart";
  subtypeId?: string;
}

/**
 * Approve one inbox asset → status 'active' (+ optional company/sub-type).
 * Picking a sub-type also aligns asset_type with the sub-type's parent so
 * the Type → Sub-Type cascade stays consistent (schema: cascading facet).
 * Throws when the asset is not in the inbox (already moderated / unknown).
 */
export async function approveInboxAsset(
  assetId: string,
  options: ApproveOptions = {},
): Promise<void> {
  const db = getDb();

  const updates: Partial<typeof assets.$inferInsert> = {
    status: "active",
    updatedAt: new Date(),
  };
  if (options.company) updates.company = options.company;
  if (options.subtypeId) {
    const [subtype] = await db
      .select({ id: assetSubtypes.id, assetType: assetSubtypes.assetType })
      .from(assetSubtypes)
      .where(eq(assetSubtypes.id, options.subtypeId))
      .limit(1);
    if (!subtype) throw new Error("The selected sub-type no longer exists.");
    updates.subtypeId = subtype.id;
    updates.assetType = subtype.assetType;
  }

  const updated = await db
    .update(assets)
    .set(updates)
    .where(and(eq(assets.id, assetId), eq(assets.status, "inbox")))
    .returning({ id: assets.id });
  if (updated.length === 0) {
    throw new Error("Asset is not in the inbox (already approved or rejected?).");
  }
}

/**
 * Reject one inbox asset: delete its storage objects, then the row
 * (renditions cascade). Idempotent-ish: an unknown/already-moderated id
 * throws so the UI can say so.
 */
export async function rejectInboxAsset(assetId: string): Promise<void> {
  const db = getDb();
  const storage = getStorage();

  const row = await db.query.assets.findFirst({
    where: and(eq(assets.id, assetId), eq(assets.status, "inbox")),
    with: { renditions: true },
  });
  if (!row) {
    throw new Error("Asset is not in the inbox (already approved or rejected?).");
  }

  // Storage first (see module header). delete() is idempotent per driver.
  for (const rendition of row.renditions) {
    await storage.delete(rendition.s3Key);
  }
  await storage.delete(row.originalKey);

  await db.delete(assets).where(eq(assets.id, row.id));
}

/** Approve every inbox asset in a batch. Returns how many flipped. */
export async function approveInboxBatch(
  batchId: string,
  options: Pick<ApproveOptions, "company"> = {},
): Promise<number> {
  const db = getDb();
  const updates: Partial<typeof assets.$inferInsert> = {
    status: "active",
    updatedAt: new Date(),
  };
  if (options.company) updates.company = options.company;

  const updated = await db
    .update(assets)
    .set(updates)
    .where(and(eq(assets.uploadBatchId, batchId), eq(assets.status, "inbox")))
    .returning({ id: assets.id });
  return updated.length;
}

/** Reject every inbox asset in a batch (files + rows). Returns the count. */
export async function rejectInboxBatch(batchId: string): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.uploadBatchId, batchId), eq(assets.status, "inbox")));

  for (const row of rows) {
    await rejectInboxAsset(row.id);
  }
  return rows.length;
}

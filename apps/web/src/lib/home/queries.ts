/**
 * Homepage data — "What's new?" rail (Viktor, 2026-08-10): the most recently
 * added active assets, straight from upload activity. On the live portal this
 * is a genuinely busy feed (1,823 uploads in 2025); Bynder's own homepage
 * never surfaced it.
 */
import { desc, eq } from "drizzle-orm";
import { getDb, assets, assetSubtypes } from "@kps-dam/core/db";

import { withDbRetry } from "@/lib/db";

export interface WhatsNewItem {
  id: string;
  title: string;
  subtype: string | null;
  assetType: string;
  mime: string;
  uploadedAt: Date;
  /** True when added in the last 30 days — gets the NEW pill. */
  isFresh: boolean;
}

const FRESH_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export async function queryWhatsNew(limit = 12): Promise<WhatsNewItem[]> {
  const db = getDb();
  const rows = await withDbRetry(() =>
    db
      .select({
        id: assets.id,
        title: assets.title,
        assetType: assets.assetType,
        mime: assets.mime,
        uploadedAt: assets.uploadedAt,
        subtype: assetSubtypes.label,
      })
      .from(assets)
      .leftJoin(assetSubtypes, eq(assets.subtypeId, assetSubtypes.id))
      .where(eq(assets.status, "active"))
      .orderBy(desc(assets.uploadedAt), desc(assets.id))
      .limit(limit),
  );
  const now = Date.now();
  return rows.map((row) => ({
    ...row,
    isFresh: now - row.uploadedAt.getTime() < FRESH_WINDOW_MS,
  }));
}

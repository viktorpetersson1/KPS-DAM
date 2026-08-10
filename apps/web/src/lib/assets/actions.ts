"use server";

/**
 * Server actions for the asset bank (Task B1).
 *
 * requestOriginalDownload — the download-reason gate (Bynder audit-trail
 * parity, PLAN.md Part 1): the lightbox dialog collects a reason
 * (category + free text), this action writes a `download_events` row and
 * only then hands back the /api/files/originals/... URL. The client
 * navigates to that URL and the (session-gated) route streams the file.
 *
 * A server action cannot itself stream a file response, so "insert then
 * stream" is split: audit insert here, byte streaming in
 * src/app/api/files/[...key]/route.ts — which independently re-checks the
 * session, so the URL leaking does not bypass auth.
 */

import { eq } from "drizzle-orm";
import { z } from "zod";

import { assets, downloadEvents, getDb, users } from "@kps-dam/core/db";

import { auth } from "@/auth";

import { fileUrl } from "./format";
import { DOWNLOAD_REASON_VALUES, type DownloadGrant } from "./types";

const requestSchema = z.object({
  assetId: z.string().uuid(),
  reasonCategory: z.enum(DOWNLOAD_REASON_VALUES),
  reasonText: z.string().trim().max(2000).optional(),
});

export async function requestOriginalDownload(input: {
  assetId: string;
  reasonCategory: string;
  reasonText?: string;
}): Promise<DownloadGrant> {
  const session = await auth();
  if (!session?.user) {
    return { ok: false, error: "You must be signed in to download originals." };
  }

  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "Please choose a download reason." };
  }
  const { assetId, reasonCategory, reasonText } = parsed.data;

  const db = getDb();
  const asset = await db.query.assets.findFirst({
    where: eq(assets.id, assetId),
    columns: { id: true, status: true, originalKey: true },
  });
  if (!asset || asset.status !== "active") {
    return { ok: false, error: "Asset not found." };
  }

  // Dev sign-ins are not provisioned in `users`; the audit row keeps
  // user_id null in that case (the session email is still worth keeping
  // once user sync lands — Phase 1 hardening).
  const email = session.user.email?.trim().toLowerCase();
  const userRow = email
    ? await db.query.users.findFirst({
        where: eq(users.email, email),
        columns: { id: true },
      })
    : undefined;

  const [event] = await db
    .insert(downloadEvents)
    .values({
      assetId: asset.id,
      userId: userRow?.id ?? null,
      variant: "original",
      reasonCategory,
      reasonText: reasonText === undefined || reasonText === "" ? null : reasonText,
    })
    .returning({ id: downloadEvents.id });

  // `e` ties the streaming request back to this audit row so the file route
  // can tell "granted via the reason dialog" apart from a bare URL fetch
  // (which it logs itself as reason_category 'direct_url').
  return { ok: true, url: `${fileUrl(asset.originalKey, true)}&e=${event.id}` };
}

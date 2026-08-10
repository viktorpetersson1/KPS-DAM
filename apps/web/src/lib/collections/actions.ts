"use server";

/**
 * Server actions for collections + public shares (zone B2).
 *
 * Auth model (task rule): viewer role is READ-ONLY — every action calls
 * requireEditor() (contributor/admin) before touching the DB. MVP keeps
 * edit rights collection-wide for any editor (no per-owner lockout); tighten
 * to owner-or-admin when the Entra roles land if marketing wants it.
 *
 * addAssetsToCollection is the cross-zone contract: B1's asset-bank batch
 * bar imports exactly `addAssetsToCollection(collectionId, assetIds)`.
 */
import { and, eq, inArray, isNull, max } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { assets, collectionAssets, collections, getDb, shares } from "@kps-dam/core/db";

import { createCollectionRecord } from "./queries";
import { requireEditor } from "./session";
import { UUID_RE, mintShareToken } from "./share";

export interface CreateCollectionState {
  error?: string;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/* -------------------------------------------------------------------------- */
/*  Create (New Collection dialog)                                            */
/* -------------------------------------------------------------------------- */

/**
 * Thin wrapper over createCollectionRecord (lib/collections/queries.ts) so
 * the insert path stays testable from a plain node harness — the action only
 * adds auth, FormData unpacking, revalidate + redirect.
 */
export async function createCollection(
  _prev: CreateCollectionState,
  formData: FormData,
): Promise<CreateCollectionState> {
  let ownerId: string;
  try {
    ownerId = (await requireEditor()).user.id;
  } catch (err) {
    return { error: message(err) };
  }

  let id: string;
  try {
    ({ id } = await createCollectionRecord(String(formData.get("title") ?? ""), ownerId));
  } catch (err) {
    return { error: message(err) };
  }

  revalidatePath("/collections");
  redirect(`/collections/${id}`);
}

/* -------------------------------------------------------------------------- */
/*  Membership                                                                */
/* -------------------------------------------------------------------------- */

export async function removeAssetFromCollection(
  collectionId: string,
  assetId: string,
  _formData?: FormData,
): Promise<void> {
  await requireEditor();
  if (!UUID_RE.test(collectionId) || !UUID_RE.test(assetId)) {
    throw new Error("Invalid collection or asset id.");
  }

  const db = getDb();
  await db
    .delete(collectionAssets)
    .where(
      and(
        eq(collectionAssets.collectionId, collectionId),
        eq(collectionAssets.assetId, assetId),
      ),
    );
  await db
    .update(collections)
    .set({ updatedAt: new Date() })
    .where(eq(collections.id, collectionId));

  revalidatePath(`/collections/${collectionId}`);
  revalidatePath("/collections");
}

/**
 * Cross-zone contract (B1 batch bar wires this later): add many assets to a
 * collection. Idempotent — assets already in the collection are skipped;
 * returns how many were actually added. New members are appended after the
 * current curator order.
 */
export async function addAssetsToCollection(
  collectionId: string,
  assetIds: string[],
): Promise<{ added: number }> {
  await requireEditor();
  if (!UUID_RE.test(collectionId)) throw new Error("Invalid collection id.");

  const wanted = [...new Set(assetIds)].filter((id) => UUID_RE.test(id));
  if (wanted.length === 0) return { added: 0 };

  const db = getDb();
  const [collection] = await db
    .select({ id: collections.id })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .limit(1);
  if (!collection) throw new Error("Collection not found.");

  // Only real, non-archived-away asset rows may be added.
  const existing = await db
    .select({ id: assets.id })
    .from(assets)
    .where(inArray(assets.id, wanted));
  if (existing.length === 0) return { added: 0 };

  const [{ maxPosition }] = await db
    .select({ maxPosition: max(collectionAssets.position) })
    .from(collectionAssets)
    .where(eq(collectionAssets.collectionId, collectionId));
  const base = (maxPosition ?? 0) + 1;

  const inserted = await db
    .insert(collectionAssets)
    .values(existing.map((row, i) => ({ collectionId, assetId: row.id, position: base + i })))
    .onConflictDoNothing()
    .returning({ assetId: collectionAssets.assetId });

  if (inserted.length > 0) {
    await db
      .update(collections)
      .set({ updatedAt: new Date() })
      .where(eq(collections.id, collectionId));
  }

  revalidatePath(`/collections/${collectionId}`);
  revalidatePath("/collections");
  return { added: inserted.length };
}

/* -------------------------------------------------------------------------- */
/*  Publish online (public share toggle)                                      */
/* -------------------------------------------------------------------------- */

/**
 * ON: mint a shares row (kind collection, 32-char base62 token) unless a
 * live one exists, and flag the collection published. Re-publishing after an
 * unpublish mints a NEW token — old links stay dead (revocation semantics).
 */
export async function publishCollection(
  collectionId: string,
  _formData?: FormData,
): Promise<void> {
  const { user } = await requireEditor();
  if (!UUID_RE.test(collectionId)) throw new Error("Invalid collection id.");

  const db = getDb();
  const [collection] = await db
    .select({ id: collections.id })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .limit(1);
  if (!collection) throw new Error("Collection not found.");

  const [active] = await db
    .select({ id: shares.id })
    .from(shares)
    .where(
      and(
        eq(shares.collectionId, collectionId),
        eq(shares.kind, "collection"),
        isNull(shares.revokedAt),
      ),
    )
    .limit(1);

  if (!active) {
    // Token column is UNIQUE; collisions at 190 bits are astronomically
    // unlikely, but retry a couple of times rather than 500 on cosmic rays.
    let lastError: unknown;
    let minted = false;
    for (let attempt = 0; attempt < 3 && !minted; attempt++) {
      try {
        await db.insert(shares).values({
          token: mintShareToken(),
          kind: "collection",
          collectionId,
          createdBy: user.id,
          // Defaults per schema: allowDownload true, allowOriginal false —
          // public downloads serve renditions, never originals (MVP).
        });
        minted = true;
      } catch (err) {
        lastError = err;
      }
    }
    if (!minted) throw new Error(`Could not mint a share token: ${message(lastError)}`);
  }

  await db
    .update(collections)
    .set({ isPublished: true, updatedAt: new Date() })
    .where(eq(collections.id, collectionId));

  revalidatePath(`/collections/${collectionId}`);
  revalidatePath("/collections");
}

/** OFF: revoke every live share for the collection (sets revoked_at). */
export async function unpublishCollection(
  collectionId: string,
  _formData?: FormData,
): Promise<void> {
  await requireEditor();
  if (!UUID_RE.test(collectionId)) throw new Error("Invalid collection id.");

  const db = getDb();
  await db
    .update(shares)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(shares.collectionId, collectionId),
        eq(shares.kind, "collection"),
        isNull(shares.revokedAt),
      ),
    );
  await db
    .update(collections)
    .set({ isPublished: false, updatedAt: new Date() })
    .where(eq(collections.id, collectionId));

  revalidatePath(`/collections/${collectionId}`);
  revalidatePath("/collections");
}

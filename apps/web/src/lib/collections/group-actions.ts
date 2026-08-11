"use server";

/**
 * Collection groups — Bynder's "Groups" sidebar bucket (Task C, GAP 4).
 * A group is a named folder of collections; a collection may sit in several
 * groups (composite PK on collection_group_members, not a column on
 * collections).
 *
 * Authorization, re-checked server-side on every call:
 *   create — any contributor/admin (requireEditor); the creator owns the group
 *   mutate — requireGroupManager(): the group's owner or a portal admin only
 *   viewer portal role — never mutates anything (requireEditor throws first)
 */
import { and, eq, max } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import {
  collectionGroupMembers,
  collectionGroups,
  collections,
  getDb,
} from "@kps-dam/core/db";

import { requireGroupManager } from "./authz";
import { requireEditor } from "./session";
import { UUID_RE } from "./share";

export interface GroupActionState {
  error?: string;
  ok?: string;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function cleanName(raw: unknown): string {
  const name = String(raw ?? "").trim();
  if (!name) throw new Error("Give the group a name.");
  if (name.length > 120) throw new Error("Name is too long (max 120 characters).");
  return name;
}

/* -------------------------------------------------------------------------- */
/*  Create / rename / delete                                                  */
/* -------------------------------------------------------------------------- */

export async function createCollectionGroup(
  _prev: GroupActionState,
  formData: FormData,
): Promise<GroupActionState> {
  try {
    const { user } = await requireEditor();
    const name = cleanName(formData.get("name"));

    const [group] = await getDb()
      .insert(collectionGroups)
      .values({ name, ownerId: user.id })
      .returning({ id: collectionGroups.id, name: collectionGroups.name });

    revalidatePath("/collections");
    return { ok: `Created “${group.name}”.` };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function renameCollectionGroup(
  _prev: GroupActionState,
  formData: FormData,
): Promise<GroupActionState> {
  try {
    const groupId = String(formData.get("groupId") ?? "");
    await requireGroupManager(groupId);
    const name = cleanName(formData.get("name"));

    await getDb()
      .update(collectionGroups)
      .set({ name })
      .where(eq(collectionGroups.id, groupId));

    revalidatePath("/collections");
    return { ok: "Renamed." };
  } catch (err) {
    return { error: message(err) };
  }
}

/**
 * Delete a group. Only the folder disappears — its collections are untouched
 * (collection_group_members cascades, collections do not).
 */
export async function deleteCollectionGroup(
  groupId: string,
  _formData?: FormData,
): Promise<void> {
  await requireGroupManager(groupId);
  await getDb().delete(collectionGroups).where(eq(collectionGroups.id, groupId));
  revalidatePath("/collections");
}

/* -------------------------------------------------------------------------- */
/*  Membership                                                                */
/* -------------------------------------------------------------------------- */

/** Add one collection to a group; appended after the current manual order. */
export async function addCollectionToGroup(
  _prev: GroupActionState,
  formData: FormData,
): Promise<GroupActionState> {
  try {
    const groupId = String(formData.get("groupId") ?? "");
    const collectionId = String(formData.get("collectionId") ?? "");
    await requireGroupManager(groupId);
    if (!UUID_RE.test(collectionId)) throw new Error("Pick a collection to add.");

    const db = getDb();
    const [collection] = await db
      .select({ id: collections.id, name: collections.name })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .limit(1);
    if (!collection) throw new Error("Collection not found.");

    const [{ maxPosition }] = await db
      .select({ maxPosition: max(collectionGroupMembers.position) })
      .from(collectionGroupMembers)
      .where(eq(collectionGroupMembers.groupId, groupId));

    await db
      .insert(collectionGroupMembers)
      .values({ groupId, collectionId, position: (maxPosition ?? 0) + 1 })
      .onConflictDoNothing();

    revalidatePath("/collections");
    return { ok: `Added “${collection.name}”.` };
  } catch (err) {
    return { error: message(err) };
  }
}

/** Remove one collection from a group (the collection itself survives). */
export async function removeCollectionFromGroup(
  groupId: string,
  collectionId: string,
  _formData?: FormData,
): Promise<void> {
  await requireGroupManager(groupId);
  if (!UUID_RE.test(collectionId)) throw new Error("Invalid collection id.");

  await getDb()
    .delete(collectionGroupMembers)
    .where(
      and(
        eq(collectionGroupMembers.groupId, groupId),
        eq(collectionGroupMembers.collectionId, collectionId),
      ),
    );

  revalidatePath("/collections");
}

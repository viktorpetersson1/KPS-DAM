/**
 * Authorization for collection sharing + groups (Task C, GAP 4).
 *
 * Server-only helper module — NOT a "use server" file, so importing it never
 * mints a server-action reference. Every server action in this zone calls one
 * of the require* helpers FIRST, re-reading the session on the server: the UI
 * hides controls, but hiding a control is decoration, not authorization.
 *
 * Two independent axes, both re-checked per call:
 *
 *   1. Portal role (session JWT — auth.ts is the source of truth, Entra App
 *      Roles later): viewer is READ-ONLY, full stop. requireEditor() throws
 *      for viewers before any per-object check runs, so a viewer can never
 *      mutate even a collection they own.
 *   2. Per-object rights:
 *        collection members  — OWNER or portal ADMIN only. A contributor who
 *                              was merely granted 'editor' on a collection may
 *                              curate its assets (existing actions.ts rules)
 *                              but may NOT hand out access to other people.
 *        groups              — OWNER of the group or portal ADMIN.
 *
 * Ownerless rows (owner_id NULL — ETL-imported or a departed user, both
 * SET NULL by schema) are manageable by admins only; that is deliberate, and
 * re-homing them is an admin action.
 */
import { and, eq } from "drizzle-orm";

import {
  collectionGroups,
  collectionMembers,
  collections,
  getDb,
  type CollectionMemberRole,
} from "@kps-dam/core/db";

import { requireEditor, type Identity } from "./session";
import { UUID_RE } from "./share";

export interface CollectionAccess {
  identity: Identity;
  collection: { id: string; name: string; ownerId: string | null };
  isAdmin: boolean;
  isOwner: boolean;
  /** The signed-in user's own membership row, if any. */
  memberRole: CollectionMemberRole | null;
  /** May add/remove members (owner or admin, and never a portal viewer). */
  canManageMembers: boolean;
}

/**
 * Resolve what the signed-in user may do with a collection. Returns null when
 * signed out or when the collection does not exist — callers turn that into a
 * 404 / "not signed in" rather than leaking existence.
 */
export async function getCollectionAccess(
  collectionId: string,
  identity: Identity | null,
): Promise<CollectionAccess | null> {
  if (!identity || !UUID_RE.test(collectionId)) return null;

  const db = getDb();
  const [collection] = await db
    .select({ id: collections.id, name: collections.name, ownerId: collections.ownerId })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .limit(1);
  if (!collection) return null;

  const [mine] = await db
    .select({ role: collectionMembers.role })
    .from(collectionMembers)
    .where(
      and(
        eq(collectionMembers.collectionId, collectionId),
        eq(collectionMembers.userId, identity.user.id),
      ),
    )
    .limit(1);

  const isAdmin = identity.role === "admin";
  const isOwner = collection.ownerId !== null && collection.ownerId === identity.user.id;

  return {
    identity,
    collection,
    isAdmin,
    isOwner,
    memberRole: mine?.role ?? null,
    canManageMembers: identity.role !== "viewer" && (isOwner || isAdmin),
  };
}

/**
 * Gate for every member mutation: signed in, not a portal viewer, and either
 * the collection's owner or a portal admin. Throws with a message the server
 * action surfaces inline.
 */
export async function requireCollectionManager(
  collectionId: string,
): Promise<CollectionAccess> {
  // requireEditor() first: viewers are refused before we reveal anything.
  const identity = await requireEditor();
  if (!UUID_RE.test(collectionId)) throw new Error("Invalid collection id.");

  const access = await getCollectionAccess(collectionId, identity);
  if (!access) throw new Error("Collection not found.");
  if (!access.canManageMembers) {
    throw new Error(
      "Only the collection's owner or an admin can change who it is shared with.",
    );
  }
  return access;
}

export interface GroupAccess {
  identity: Identity;
  group: { id: string; name: string; ownerId: string | null };
  isAdmin: boolean;
  isOwner: boolean;
  canManage: boolean;
}

/** Gate for group mutations: owner of the group or portal admin. */
export async function requireGroupManager(groupId: string): Promise<GroupAccess> {
  const identity = await requireEditor();
  if (!UUID_RE.test(groupId)) throw new Error("Invalid group id.");

  const [group] = await getDb()
    .select({
      id: collectionGroups.id,
      name: collectionGroups.name,
      ownerId: collectionGroups.ownerId,
    })
    .from(collectionGroups)
    .where(eq(collectionGroups.id, groupId))
    .limit(1);
  if (!group) throw new Error("Group not found.");

  const isAdmin = identity.role === "admin";
  const isOwner = group.ownerId !== null && group.ownerId === identity.user.id;
  if (!isOwner && !isAdmin) {
    throw new Error("Only the group's owner or an admin can change this group.");
  }
  return { identity, group, isAdmin, isOwner, canManage: true };
}

/** Read-side twin of requireGroupManager — for hiding controls in the UI. */
export function canManageGroup(
  identity: Identity | null,
  ownerId: string | null,
): boolean {
  if (!identity || identity.role === "viewer") return false;
  return identity.role === "admin" || (ownerId !== null && ownerId === identity.user.id);
}

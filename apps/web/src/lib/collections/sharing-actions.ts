"use server";

/**
 * "Share with people" server actions — internal sharing of a collection with
 * named colleagues (Task C, GAP 4). Writes `collection_members`; distinct from
 * publishCollection() in ./actions.ts, which mints an ANONYMOUS public
 * /c/{token} link.
 *
 * Authorization (re-checked server-side on EVERY call, never trusted from the
 * UI): requireCollectionManager() ⇒ signed in, portal role is not viewer, and
 * the caller is the collection's owner or a portal admin. See ./authz.ts for
 * the full matrix and why ownerless collections are admin-only.
 *
 * Member roles (schema COLLECTION_MEMBER_ROLES):
 *   viewer — may open the collection and download per the normal asset rules
 *   editor — may additionally curate its assets
 */
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import {
  COLLECTION_MEMBER_ROLES,
  collectionMembers,
  getDb,
  notifications,
  users,
  type CollectionMemberRole,
} from "@kps-dam/core/db";

import { requireCollectionManager } from "./authz";
import { UUID_RE } from "./share";

export interface ShareMemberState {
  error?: string;
  /** Set on success so the dialog can show a quiet confirmation. */
  ok?: string;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseRole(raw: unknown): CollectionMemberRole {
  const value = String(raw ?? "viewer");
  const role = COLLECTION_MEMBER_ROLES.find((r) => r === value);
  if (!role) throw new Error("Pick a valid access level.");
  return role;
}

function revalidateCollection(collectionId: string): void {
  revalidatePath(`/collections/${collectionId}`);
  revalidatePath("/collections");
}

/**
 * Add (or re-role) one member. useActionState-shaped so the dialog can render
 * failures inline instead of throwing into the error boundary.
 */
export async function shareCollectionWithUser(
  _prev: ShareMemberState,
  formData: FormData,
): Promise<ShareMemberState> {
  const collectionId = String(formData.get("collectionId") ?? "");
  const userId = String(formData.get("userId") ?? "");

  try {
    if (!UUID_RE.test(collectionId)) throw new Error("Invalid collection id.");
    if (!UUID_RE.test(userId)) throw new Error("Pick a colleague to share with.");
    const role = parseRole(formData.get("role"));

    const access = await requireCollectionManager(collectionId);
    if (access.collection.ownerId === userId) {
      throw new Error("That person already owns this collection.");
    }

    const db = getDb();
    const [target] = await db
      .select({ id: users.id, name: users.displayName, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!target) throw new Error("That user no longer exists.");
    if (!target.isActive) throw new Error("That account is deactivated.");

    await db
      .insert(collectionMembers)
      .values({ collectionId, userId, role })
      // Re-sharing with a different level is an update, not a duplicate row.
      .onConflictDoUpdate({
        target: [collectionMembers.collectionId, collectionMembers.userId],
        set: { role },
      });

    // Best-effort in-app notification (schema kind 'collection_shared'). Never
    // let the bell break the share itself.
    try {
      await db.insert(notifications).values({
        userId,
        kind: "collection_shared",
        title: `${access.identity.user.displayName} shared “${access.collection.name}” with you`,
        body: role === "editor" ? "You can add and remove assets." : "View only.",
        href: `/collections/${collectionId}`,
        actorId: access.identity.user.id,
        collectionId,
      });
    } catch {
      /* notification feed is best-effort */
    }

    revalidateCollection(collectionId);
    return { ok: `Shared with ${target.name}.` };
  } catch (err) {
    return { error: message(err) };
  }
}

/**
 * Remove one member. Bound-argument form action (house pattern):
 *   <form action={removeCollectionMember.bind(null, collectionId, userId)}>
 */
export async function removeCollectionMember(
  collectionId: string,
  userId: string,
  _formData?: FormData,
): Promise<void> {
  await requireCollectionManager(collectionId);
  if (!UUID_RE.test(userId)) throw new Error("Invalid user id.");

  await getDb()
    .delete(collectionMembers)
    .where(
      and(
        eq(collectionMembers.collectionId, collectionId),
        eq(collectionMembers.userId, userId),
      ),
    );

  revalidateCollection(collectionId);
}

/** Flip an existing member between viewer and editor. */
export async function setCollectionMemberRole(
  collectionId: string,
  userId: string,
  role: CollectionMemberRole,
  _formData?: FormData,
): Promise<void> {
  await requireCollectionManager(collectionId);
  if (!UUID_RE.test(userId)) throw new Error("Invalid user id.");
  const safeRole = parseRole(role);

  await getDb()
    .update(collectionMembers)
    .set({ role: safeRole })
    .where(
      and(
        eq(collectionMembers.collectionId, collectionId),
        eq(collectionMembers.userId, userId),
      ),
    );

  revalidateCollection(collectionId);
}

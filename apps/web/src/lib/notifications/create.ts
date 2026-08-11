/**
 * Notification centre — write side for OTHER features (Task N / GAP 9).
 *
 * WHY THIS IS NOT IN actions.ts: every export of a `"use server"` module is a
 * callable RPC endpoint. A client-invocable `createNotification` would let any
 * signed-in user post arbitrary titles and deep links into other people's
 * bells — a ready-made phishing surface. So the mutation helpers live here, in
 * a plain server module that only server code can import, and actions.ts
 * exposes just the two things the bell itself needs (markRead / markAllRead).
 *
 * Contract for callers (upload, dropzone, shares, …): these helpers NEVER
 * throw and never return a rejected promise. A notification is a side effect
 * of someone else's successful operation; failing that operation because the
 * bell could not be updated would be strictly worse than a missing row. Add
 * the call AFTER the work has committed and ignore the result.
 */
import { and, eq, ne } from "drizzle-orm";

import { getDb, notifications, users, type NotificationKind } from "@kps-dam/core/db";

import { safeHref } from "./types";

const TITLE_MAX = 160;
const BODY_MAX = 500;

/** How many admins one fan-out will address (a sane blast-radius cap). */
const ADMIN_FANOUT_MAX = 200;

export interface CreateNotificationInput {
  kind: NotificationKind;
  title: string;
  body?: string | null;
  /** App-relative deep link ("/inbox", "/media?mediaId=…"). */
  href?: string | null;
  /** Recipient users.id. Mutually exclusive with `broadcast`. */
  userId?: string | null;
  /**
   * Address EVERY user (`user_id NULL`). Must be set explicitly — a missing
   * userId can therefore never silently turn a private note into an
   * announcement. Reserve it for `system` housekeeping: the MVP schema has no
   * per-user dismissal table, so a broadcast is marked read globally by
   * whoever clicks it first (see actions.ts).
   */
  broadcast?: boolean;
  /** Who caused it (null for automated events). */
  actorId?: string | null;
  assetId?: string | null;
  collectionId?: string | null;
}

function clamp(value: string | null | undefined, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function warn(scope: string, err: unknown): void {
  console.warn(`[notifications] ${scope} failed:`, err);
}

/**
 * Insert one notification row. Returns how many rows landed (0 on any
 * problem) so a caller can log, but the common case is fire-and-forget:
 *
 *   void createNotification({ kind: "upload_complete", userId, title: "…" });
 */
export async function createNotification(
  input: CreateNotificationInput,
): Promise<number> {
  const title = clamp(input.title, TITLE_MAX);
  if (title === null) {
    warn("createNotification", new Error("empty title"));
    return 0;
  }

  const broadcast = input.broadcast === true;
  const userId = broadcast ? null : (input.userId ?? null);
  if (!broadcast && userId === null) {
    // Refuse the ambiguous case rather than fanning out to everyone.
    warn("createNotification", new Error("no recipient (pass userId or broadcast: true)"));
    return 0;
  }

  try {
    await getDb()
      .insert(notifications)
      .values({
        userId,
        kind: input.kind,
        title,
        body: clamp(input.body, BODY_MAX),
        href: safeHref(input.href),
        actorId: input.actorId ?? null,
        assetId: input.assetId ?? null,
        collectionId: input.collectionId ?? null,
      });
    return 1;
  } catch (err) {
    warn("createNotification", err);
    return 0;
  }
}

/**
 * Fan one notification out to every active admin — one row each, so each
 * admin's read state is their own (unlike a broadcast). Cheap: the portal has
 * a handful of admins. `exceptUserId` skips the actor so nobody is notified
 * about their own action.
 */
export async function notifyAdmins(
  input: Omit<CreateNotificationInput, "userId" | "broadcast"> & {
    exceptUserId?: string | null;
  },
): Promise<number> {
  const title = clamp(input.title, TITLE_MAX);
  if (title === null) {
    warn("notifyAdmins", new Error("empty title"));
    return 0;
  }

  try {
    const db = getDb();
    const where =
      typeof input.exceptUserId === "string" && input.exceptUserId !== ""
        ? and(
            eq(users.role, "admin"),
            eq(users.isActive, true),
            ne(users.id, input.exceptUserId),
          )
        : and(eq(users.role, "admin"), eq(users.isActive, true));

    const admins = await db
      .select({ id: users.id })
      .from(users)
      .where(where)
      .limit(ADMIN_FANOUT_MAX);
    if (admins.length === 0) return 0;

    const body = clamp(input.body, BODY_MAX);
    const href = safeHref(input.href);
    await db.insert(notifications).values(
      admins.map((admin) => ({
        userId: admin.id,
        kind: input.kind,
        title,
        body,
        href,
        actorId: input.actorId ?? null,
        assetId: input.assetId ?? null,
        collectionId: input.collectionId ?? null,
      })),
    );
    return admins.length;
  } catch (err) {
    warn("notifyAdmins", err);
    return 0;
  }
}

/* -------------------------------------------------------------------------- */
/*  Purpose-built helpers — the one-liners other zones call                    */
/* -------------------------------------------------------------------------- */

/**
 * "Your upload finished" → the uploader (PLAN Part 1: the nav bell is how
 * Bynder tells you a batch landed). Call after the upload transaction commits.
 *
 *   void notifyUploadComplete({ uploaderId: identity.user.id, count: uploaded });
 */
export function notifyUploadComplete(args: {
  uploaderId: string;
  /** How many files made it in. */
  count: number;
  /** Optional destination collection — deep-links there instead of /media. */
  collectionId?: string | null;
}): Promise<number> {
  const n = Math.max(0, Math.trunc(args.count));
  const files = `${n} ${n === 1 ? "file" : "files"}`;
  const collectionId = args.collectionId ?? null;

  return createNotification({
    kind: "upload_complete",
    userId: args.uploaderId,
    actorId: args.uploaderId,
    collectionId,
    title: "Upload complete",
    body:
      collectionId === null
        ? `${files} finished processing and are live in the asset bank.`
        : `${files} finished processing and were added to your collection.`,
    href: collectionId === null ? "/media" : `/collections/${collectionId}`,
  });
}

/**
 * "A dropzone submission is waiting" → every admin (the /inbox moderation
 * queue — schema.ts `inbox_item`). Call after ingestDropzoneSubmission
 * resolves, with the submitter's name and the accepted-file count.
 *
 *   void notifyInboxSubmission({ guestName: name, count: result.saved.length });
 */
export function notifyInboxSubmission(args: {
  guestName: string | null;
  count: number;
}): Promise<number> {
  const n = Math.max(0, Math.trunc(args.count));
  if (n === 0) return Promise.resolve(0);
  const who = clamp(args.guestName, 80) ?? "Someone";
  const files = `${n} ${n === 1 ? "file" : "files"}`;

  return notifyAdmins({
    kind: "inbox_item",
    title: "New files awaiting review",
    body: `${who} sent ${files} through the public dropzone.`,
    href: "/inbox",
  });
}

/**
 * "Your share link was opened" → the person who minted it. Useful once share
 * analytics land; kept here so the vocabulary in NOTIFICATION_KINDS is fully
 * served by helpers rather than ad-hoc createNotification calls.
 */
export function notifyShareOpened(args: {
  ownerId: string;
  collectionId?: string | null;
  collectionName?: string | null;
}): Promise<number> {
  const name = clamp(args.collectionName, 120);
  return createNotification({
    kind: "share_opened",
    userId: args.ownerId,
    collectionId: args.collectionId ?? null,
    title: "Share link opened",
    body:
      name === null
        ? "Someone opened one of your share links."
        : `Someone opened your share of “${name}”.`,
    href: args.collectionId ? `/collections/${args.collectionId}` : "/collections",
  });
}

/**
 * "This collection was shared with you" → the named colleagues added as
 * collection_members. Silent no-op for an empty recipient list.
 */
export async function notifyCollectionShared(args: {
  recipientIds: string[];
  actorId?: string | null;
  actorName?: string | null;
  collectionId: string;
  collectionName: string;
}): Promise<number> {
  const recipients = [...new Set(args.recipientIds.filter((id) => id !== ""))];
  if (recipients.length === 0) return 0;
  const who = clamp(args.actorName, 80) ?? "A colleague";
  const name = clamp(args.collectionName, 120) ?? "a collection";

  try {
    await getDb()
      .insert(notifications)
      .values(
        recipients.map((userId) => ({
          userId,
          kind: "collection_shared" as NotificationKind,
          title: "Collection shared with you",
          body: `${who} shared “${name}” with you.`,
          href: `/collections/${args.collectionId}`,
          actorId: args.actorId ?? null,
          collectionId: args.collectionId,
        })),
      );
    return recipients.length;
  } catch (err) {
    warn("notifyCollectionShared", err);
    return 0;
  }
}

/** Kept for the seed script + any future admin announcement UI. */
export function broadcastSystemNotice(args: {
  title: string;
  body?: string | null;
  href?: string | null;
}): Promise<number> {
  return createNotification({
    kind: "system",
    broadcast: true,
    title: args.title,
    body: args.body ?? null,
    href: args.href ?? null,
  });
}

export type { NotificationKind };

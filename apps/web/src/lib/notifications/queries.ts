/**
 * Notification centre — read side (Task N / GAP 9). Server-only: drizzle via
 * @kps-dam/core, wrapped in withDbRetry (the local PGlite socket server hands
 * out ONE connection, so a read can lose it to a seed script mid-flight).
 *
 * Recipient model (schema.ts): one row per recipient, EXCEPT `user_id IS NULL`
 * which means "broadcast to every user". Both queries here therefore filter on
 *   user_id = $me OR user_id IS NULL
 * which is exactly the index `notifications_user_id_read_at_idx` plus a cheap
 * scan of the (tiny) broadcast set.
 *
 * Everything crossing into the client is pre-shaped by types.ts:
 * hrefs sanitised, timestamps rendered to "2h ago" on the server.
 */
import { and, count, desc, eq, isNull, or } from "drizzle-orm";

import { getDb, notifications } from "@kps-dam/core/db";

import { getIdentity } from "@/lib/collections/session";

import { withDbRetry } from "../db";
import {
  EMPTY_FEED,
  NOTIFICATION_FEED_LIMIT,
  formatRelativeTime,
  safeHref,
  type NotificationFeed,
  type NotificationItem,
  type NotificationKind,
} from "./types";

/** Guard for ids that reach a Postgres `uuid` cast (mirrors zone B1/B2). */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_LIMIT = 100;

type Row = {
  id: string;
  userId: string | null;
  kind: NotificationKind;
  title: string;
  body: string | null;
  href: string | null;
  readAt: Date | null;
  createdAt: Date;
};

function toItem(row: Row, now: Date): NotificationItem {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    href: safeHref(row.href),
    timeLabel: formatRelativeTime(row.createdAt, now),
    createdAt: row.createdAt.toISOString(),
    read: row.readAt !== null,
    broadcast: row.userId === null,
  };
}

/** `user_id = $userId OR user_id IS NULL` — the recipient predicate. */
function addressedTo(userId: string) {
  return or(eq(notifications.userId, userId), isNull(notifications.userId));
}

/**
 * The newest `limit` notifications addressed to this user, broadcasts
 * included, newest first. Returns [] for an id that is not a uuid rather than
 * letting Postgres raise — callers pass session-resolved ids, but this is the
 * boundary an API route hands untrusted input to.
 */
export function listForUser(
  userId: string,
  limit: number = NOTIFICATION_FEED_LIMIT,
): Promise<NotificationItem[]> {
  if (!UUID_RE.test(userId)) return Promise.resolve([]);
  const take = Math.min(Math.max(Math.trunc(limit) || 0, 1), MAX_LIMIT);

  return withDbRetry(async () => {
    const rows = await getDb()
      .select({
        id: notifications.id,
        userId: notifications.userId,
        kind: notifications.kind,
        title: notifications.title,
        body: notifications.body,
        href: notifications.href,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(addressedTo(userId))
      .orderBy(desc(notifications.createdAt))
      .limit(take);

    const now = new Date();
    return rows.map((row) => toItem(row, now));
  });
}

/** Unread count for the bell badge (own rows + unread broadcasts). */
export function unreadCount(userId: string): Promise<number> {
  if (!UUID_RE.test(userId)) return Promise.resolve(0);

  return withDbRetry(async () => {
    const [row] = await getDb()
      .select({ n: count() })
      .from(notifications)
      .where(and(isNull(notifications.readAt), addressedTo(userId)));
    return Number(row?.n ?? 0);
  });
}

/**
 * Everything the bell needs for the session user, in one call — resolves the
 * session to its `users` row itself so the Header stays a one-liner.
 * Signed out (or no session user row) → the empty feed, never a throw.
 */
export async function getNotificationFeed(
  limit: number = NOTIFICATION_FEED_LIMIT,
): Promise<NotificationFeed> {
  const identity = await getIdentity();
  if (identity === null) return EMPTY_FEED;

  const userId = identity.user.id;
  // Sequential, not Promise.all: DB_POOL_MAX=1 locally, so parallel reads only
  // queue behind each other (and can trip the single-connection retry path).
  const items = await listForUser(userId, limit);
  const unread = await unreadCount(userId);
  return { items, unread };
}

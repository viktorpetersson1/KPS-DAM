"use server";

/**
 * Notification centre — the two mutations the bell itself performs
 * (Task N / GAP 9). Everything exported from a `"use server"` module is a
 * client-callable endpoint, so this file is deliberately tiny: the
 * notification-CREATING helpers other features call live in
 * `lib/notifications/create.ts` (plain server module — see the note there).
 *
 * Auth: any signed-in user, viewers included — reading your own bell is not a
 * content mutation (requireIdentity semantics via getIdentity, not
 * requireEditor). Every statement is scoped by
 *   id/user_id = me OR user_id IS NULL
 * so one user can never touch another user's row.
 *
 * ⚠ BROADCAST CAVEAT (schema.ts, notifications): a `user_id IS NULL` row is
 * one physical row shared by every user, so writing `read_at` on it marks it
 * read for EVERYONE. The MVP accepts this — broadcasts are rare `system`
 * announcements and the alternative (a per-user dismissal table) is out of
 * scope. Operational notifications never use broadcast: `notifyAdmins` in
 * create.ts fans out one row per admin precisely so read state stays personal.
 */
import { and, eq, isNull, or } from "drizzle-orm";

import { getDb, notifications } from "@kps-dam/core/db";

import { getIdentity } from "@/lib/collections/session";

import type { NotificationActionResult } from "./types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Mark ONE notification read. Silently succeeds if it was already read. */
export async function markRead(id: string): Promise<NotificationActionResult> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid notification id." };

  const identity = await getIdentity();
  if (identity === null) return { ok: false, error: "Not signed in." };

  try {
    await getDb()
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.id, id),
          isNull(notifications.readAt),
          or(
            eq(notifications.userId, identity.user.id),
            isNull(notifications.userId),
          ),
        ),
      );
  } catch (err) {
    return { ok: false, error: `Could not update the notification: ${message(err)}` };
  }

  return { ok: true };
}

/** Clear the badge: mark every notification addressed to me read. */
export async function markAllRead(): Promise<NotificationActionResult> {
  const identity = await getIdentity();
  if (identity === null) return { ok: false, error: "Not signed in." };

  try {
    await getDb()
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          isNull(notifications.readAt),
          or(
            eq(notifications.userId, identity.user.id),
            isNull(notifications.userId),
          ),
        ),
      );
  } catch (err) {
    return { ok: false, error: `Could not update notifications: ${message(err)}` };
  }

  return { ok: true };
}

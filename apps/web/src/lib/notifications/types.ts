/**
 * Notification centre — client-safe contract (Task N / GAP 9, the nav bell).
 *
 * Deliberately free of drizzle, node APIs and server imports so the
 * NotificationBell client island, the /api/notifications route and the
 * server-side queries can all share one shape.
 *
 * Timestamp policy: relative labels ("2h ago") are computed ONCE on the
 * server (queries.ts / the API route) and shipped as a string. If the client
 * recomputed them at render time, SSR and hydration would disagree whenever
 * the two clocks straddle a bucket boundary — a guaranteed React warning for
 * zero benefit. `formatRelativeTime` lives here only because it is pure.
 */

import type { NotificationKind } from "@kps-dam/core/db";

export type { NotificationKind };

/** One row of the bell feed, ready to render. */
export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string | null;
  /**
   * App-relative deep link, already sanitised (see `safeHref`) — null when
   * the row is informational only and the panel renders it unclickable.
   */
  href: string | null;
  /** Server-computed relative label, e.g. "2h ago". */
  timeLabel: string;
  /** ISO timestamp — the row's `title` tooltip (absolute time on hover). */
  createdAt: string;
  read: boolean;
  /**
   * `notifications.user_id IS NULL` — an announcement addressed to everyone.
   * See actions.ts: marking a broadcast read is a GLOBAL act in the MVP
   * schema (no per-user dismissal table), so the panel labels these.
   */
  broadcast: boolean;
}

/** What the bell needs in one payload (SSR props and the API route agree). */
export interface NotificationFeed {
  items: NotificationItem[];
  unread: number;
}

export const EMPTY_FEED: NotificationFeed = { items: [], unread: 0 };

/** Server-action result shape (mirrors SavedFilterActionResult in zone B1). */
export type NotificationActionResult = { ok: true } | { ok: false; error: string };

/** Micro-label shown above each row's title in the panel. */
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  upload_complete: "Upload",
  inbox_item: "Inbox",
  share_opened: "Share",
  collection_shared: "Collection",
  system: "System",
};

/** How many rows the panel shows before "older" is simply dropped. */
export const NOTIFICATION_FEED_LIMIT = 20;

/* -------------------------------------------------------------------------- */
/*  Formatting                                                                */
/* -------------------------------------------------------------------------- */

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "just now" · "5m ago" · "2h ago" · "3d ago" · "12 Mar 2025" (over 7 days).
 * UTC date fallback (never toLocaleDateString) for the same reason the asset
 * bank's formatDate is hand-rolled: deployment- and locale-independent output.
 */
export function formatRelativeTime(value: Date | string, now: Date = new Date()): string {
  const then = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(then.getTime())) return "—";

  const delta = now.getTime() - then.getTime();
  // Clock skew (or a seeded "future" row) reads as brand new, not "-3m ago".
  if (delta < MINUTE) return "just now";
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m ago`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h ago`;
  if (delta < 7 * DAY) return `${Math.floor(delta / DAY)}d ago`;
  return `${then.getUTCDate()} ${MONTHS[then.getUTCMonth()]} ${then.getUTCFullYear()}`;
}

/**
 * Only app-relative links survive into the UI. A notification row is written
 * by server code today, but the column is free text: an absolute or
 * `javascript:` href in the bell would be a ready-made phishing surface, so
 * anything that is not a single-slash-rooted path is dropped to null.
 */
export function safeHref(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const href = raw.trim();
  if (!href.startsWith("/")) return null;
  // "//evil.com" is protocol-relative — an external URL wearing a path.
  if (href.startsWith("//")) return null;
  if (href.includes("\\")) return null;
  return href;
}

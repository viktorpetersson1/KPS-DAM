"use client";

/**
 * The nav bell (Task N / GAP 9 — PLAN.md Part 1 "Nav: … notifications").
 *
 * Replaces the header's inert placeholder button with the real notification
 * centre: the same round `icon-btn` bell, an unread badge, and a dropdown in
 * UserMenu's visual language (white panel, hairline rows, small-caps
 * letterspaced micro-labels, quiet "2h ago" timestamps).
 *
 * Data flow
 * - The Header (server component) fetches the feed and passes it in, so the
 *   badge and rows are in the FIRST HTML response — no spinner, no flash.
 * - Opening the panel re-fetches GET /api/notifications; so does the tail of
 *   every mark-read, which reconciles the optimistic update.
 * - Row clicks mark themselves read (server action) and then follow their
 *   deep link; rows without an href render as plain, unclickable entries.
 *
 * Timestamps are pre-rendered strings from the server (see types.ts) — the
 * client never calls Date.now() during render, so hydration cannot mismatch.
 *
 * Styling: globals.css belongs to the shell's stylesheet, not this task's
 * zone, so the panel reuses the existing `.user-menu*` / `.icon-btn` classes
 * and expresses the notification-specific bits inline — exactly the pattern
 * UserMenu already uses for its admin section.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";

import { markAllRead, markRead } from "@/lib/notifications/actions";
import {
  NOTIFICATION_KIND_LABELS,
  type NotificationFeed,
  type NotificationItem,
} from "@/lib/notifications/types";

interface NotificationBellProps {
  /** Server-rendered feed (Header → getNotificationFeed). */
  initialItems: NotificationItem[];
  initialUnread: number;
}

const microLabel: React.CSSProperties = {
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: "0.1em",
  textTransform: "uppercase",
  color: "var(--muted)",
};

const quiet: React.CSSProperties = {
  fontSize: 11.5,
  color: "var(--muted)",
  whiteSpace: "nowrap",
};

export function NotificationBell({ initialItems, initialUnread }: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const [feed, setFeed] = useState<NotificationFeed>({
    items: initialItems,
    unread: initialUnread,
  });
  const [isPending, startTransition] = useTransition();
  const root = useRef<HTMLDivElement>(null);
  /** >0 while a mark-read is in flight — freezes prop syncs so the optimistic
   *  state is not overwritten by a server render that predates the write. */
  const mutating = useRef(0);

  /* Fresh server data on every navigation (Header re-renders per request). */
  useEffect(() => {
    if (mutating.current > 0) return;
    setFeed({ items: initialItems, unread: initialUnread });
  }, [initialItems, initialUnread]);

  /* Close on outside click / Escape — mirrors UserMenu and the filter bar. */
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<NotificationFeed> & { ok?: boolean };
      if (data.ok !== true || !Array.isArray(data.items)) return;
      setFeed({ items: data.items, unread: Number(data.unread ?? 0) });
    } catch {
      /* Offline / dev restart — keep whatever we already have on screen. */
    }
  }, []);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) void refresh();
  }

  function handleRowClick(item: NotificationItem) {
    if (item.read) {
      setOpen(false);
      return;
    }
    // Optimistic: the row goes quiet and the badge drops before the round trip.
    setFeed((f) => ({
      items: f.items.map((i) => (i.id === item.id ? { ...i, read: true } : i)),
      unread: Math.max(0, f.unread - 1),
    }));
    setOpen(false);
    mutating.current += 1;
    startTransition(async () => {
      await markRead(item.id);
      mutating.current -= 1;
      await refresh();
    });
  }

  function handleMarkAll() {
    if (feed.unread === 0) return;
    setFeed((f) => ({ items: f.items.map((i) => ({ ...i, read: true })), unread: 0 }));
    mutating.current += 1;
    startTransition(async () => {
      await markAllRead();
      mutating.current -= 1;
      await refresh();
    });
  }

  const { items, unread } = feed;
  const badge = unread > 9 ? "9+" : String(unread);

  return (
    <div className="user-menu" ref={root}>
      <button
        type="button"
        className="icon-btn"
        style={{ position: "relative" }}
        aria-label={
          unread > 0 ? `Notifications, ${unread} unread` : "Notifications"
        }
        aria-expanded={open}
        aria-haspopup="menu"
        title={unread > 0 ? `${unread} unread notifications` : "Notifications"}
        data-unread={unread}
        onClick={toggle}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path
            d="M9 2.25a4.5 4.5 0 0 0-4.5 4.5c0 3.2-1 4.3-1.75 5.05a.5.5 0 0 0 .36.85h11.78a.5.5 0 0 0 .36-.85c-.75-.75-1.75-1.85-1.75-5.05A4.5 4.5 0 0 0 9 2.25Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M7.4 15a1.75 1.75 0 0 0 3.2 0"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
        {unread > 0 && (
          <span
            className="notification-badge"
            aria-hidden="true"
            style={{
              position: "absolute",
              top: 1,
              right: 0,
              minWidth: 16,
              height: 16,
              padding: "0 4px",
              display: "grid",
              placeItems: "center",
              borderRadius: 999,
              // Ring in the header ground so the badge reads against the bell.
              boxShadow: "0 0 0 2px var(--white)",
              background: "var(--navy)",
              color: "var(--white)",
              fontSize: 10,
              fontWeight: 700,
              lineHeight: 1,
              letterSpacing: 0,
            }}
          >
            {badge}
          </span>
        )}
      </button>

      {open && (
        <div
          className="user-menu__panel"
          role="menu"
          aria-label="Notifications"
          style={{ minWidth: 330, width: 348, padding: 0, overflow: "hidden" }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: 12,
              padding: "11px 14px 9px",
              borderBottom: "1px solid var(--border)",
            }}
          >
            <span style={microLabel}>Notifications</span>
            <span style={quiet}>{unread > 0 ? `${unread} unread` : "All read"}</span>
          </div>

          {items.length === 0 ? (
            <p
              style={{
                margin: 0,
                padding: "26px 14px",
                textAlign: "center",
                fontSize: 13.5,
                color: "var(--muted)",
              }}
            >
              You&rsquo;re all caught up.
            </p>
          ) : (
            <div style={{ maxHeight: 380, overflowY: "auto" }}>
              {items.map((item, index) => (
                <NotificationRow
                  key={item.id}
                  item={item}
                  first={index === 0}
                  onSelect={() => handleRowClick(item)}
                />
              ))}
            </div>
          )}

          <div style={{ borderTop: "1px solid var(--border)", padding: 4 }}>
            <button
              type="button"
              className="user-menu__item"
              role="menuitem"
              disabled={unread === 0 || isPending}
              onClick={handleMarkAll}
              style={{
                fontSize: 13,
                color: unread === 0 ? "var(--muted)" : "var(--navy)",
                cursor: unread === 0 ? "default" : "pointer",
              }}
            >
              Mark all read
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function NotificationRow({
  item,
  first,
  onSelect,
}: {
  item: NotificationItem;
  first: boolean;
  onSelect: () => void;
}) {
  const inner = (
    <>
      {/* Unread marker — a navy dot, blank gutter once read (no layout jump). */}
      <span
        aria-hidden="true"
        style={{
          flex: "0 0 auto",
          width: 6,
          height: 6,
          marginTop: 6,
          borderRadius: 999,
          background: item.read ? "transparent" : "var(--navy)",
        }}
      />
      <span style={{ display: "block", minWidth: 0, flex: 1 }}>
        <span
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <span style={microLabel}>
            {NOTIFICATION_KIND_LABELS[item.kind] ?? "Update"}
          </span>
          <time dateTime={item.createdAt} style={quiet} title={item.createdAt}>
            {item.timeLabel}
          </time>
        </span>
        <span
          style={{
            display: "block",
            marginTop: 2,
            fontSize: 13.5,
            fontWeight: item.read ? 400 : 600,
            color: "var(--navy)",
            lineHeight: 1.35,
          }}
        >
          {item.title}
        </span>
        {item.body !== null && (
          <span
            style={{
              display: "block",
              marginTop: 2,
              fontSize: 12.5,
              color: "var(--muted)",
              lineHeight: 1.4,
            }}
          >
            {item.body}
          </span>
        )}
      </span>
    </>
  );

  const shell: React.CSSProperties = {
    display: "flex",
    alignItems: "flex-start",
    gap: 9,
    width: "100%",
    padding: "10px 14px",
    borderTop: first ? "none" : "1px solid var(--border)",
    borderRadius: 0,
    textAlign: "left",
    textDecoration: "none",
    background: item.read ? "transparent" : "var(--ground-soft)",
  };

  if (item.href === null) {
    // Informational row: no destination, but still markable as read.
    return (
      <button
        type="button"
        className="user-menu__item"
        role="menuitem"
        onClick={onSelect}
        style={shell}
      >
        {inner}
      </button>
    );
  }

  return (
    <Link
      href={item.href}
      className="user-menu__item"
      role="menuitem"
      onClick={onSelect}
      style={shell}
    >
      {inner}
    </Link>
  );
}

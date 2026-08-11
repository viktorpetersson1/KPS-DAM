/**
 * GET /api/notifications — the bell's refresh endpoint (Task N / GAP 9).
 *
 * The NotificationBell renders server-side from Header props (so the badge is
 * in the initial HTML), then re-fetches this route whenever the panel opens or
 * a mark-read action completes — cheaper and far less disruptive than
 * revalidating the whole layout on every click.
 *
 * GATED: middleware's default-deny already requires a session here (this path
 * is NOT in PUBLIC_PATTERNS); getNotificationFeed re-checks and returns the
 * empty feed rather than another user's rows if a session evaporates.
 *
 * Response: { ok: true, unread: number, items: NotificationItem[] }
 */
import { NextResponse } from "next/server";

import { getNotificationFeed } from "@/lib/notifications/queries";
import { EMPTY_FEED } from "@/lib/notifications/types";

/** drizzle + pg — node runtime; never cache a per-user feed. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  try {
    const feed = await getNotificationFeed();
    return NextResponse.json(
      { ok: true, ...feed },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    // DB down must degrade to "no notifications", not to a broken header.
    console.error("[/api/notifications] feed failed:", error);
    return NextResponse.json(
      { ok: false, ...EMPTY_FEED },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

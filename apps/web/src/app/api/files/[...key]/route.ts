/**
 * GET /api/files/{...key} — stream a stored object (Task B1).
 *
 * The catch-all maps 1:1 onto storage keys (@kps-dam/core/storage layout):
 *   derivatives/{assetId}/{kind}.{ext}   → PUBLIC (share pages embed these;
 *                                          route-level check is authoritative)
 *   originals/{assetId}/{filename}       → SESSION REQUIRED (await auth()).
 *                                          The download-reason audit insert
 *                                          happens in the server action that
 *                                          hands out these URLs
 *                                          (src/lib/assets/actions.ts).
 *
 * Anything else — traversal attempts, absolute paths, unknown prefixes —
 * is rejected before touching the filesystem (assertSafeKey + prefix check;
 * LocalStorageDriver re-validates as defense in depth).
 *
 * Range requests are not supported in the local-first MVP (task scope);
 * CloudFront takes over range serving in the AWS phase.
 *
 * NOTE for the integrator: src/middleware.ts (shell zone) currently gates
 * /api/files/* behind a session, which is fine for the portal but will block
 * ANONYMOUS share-page thumbnail loads. When the /c/{token} share pages land,
 * add `/^\/api\/files\/derivatives\//` to PUBLIC_PATTERNS there — this route
 * already enforces the correct split on its own.
 */

import { Readable } from "node:stream";

import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";

import { downloadEvents, getDb, users } from "@kps-dam/core/db";
import { assertSafeKey, getStorage } from "@kps-dam/core/storage";

import { auth } from "@/auth";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long a reason-dialog grant (?e=…) stays redeemable. */
const GRANT_TTL_MS = 15 * 60 * 1000;

/**
 * Audit guarantee for originals: EVERY original download corresponds to a
 * download_events row. The reason-dialog flow (lib/assets/actions.ts) inserts
 * the row first and hands out the URL with ?e={eventId}; this verifies it.
 * A bare /api/files/originals/... fetch (no/invalid/expired ?e) gets its own
 * row with reason_category 'direct_url'. Fail-CLOSED: if the audit row can't
 * be written, the bytes are not served.
 */
async function ensureOriginalAudited(
  assetId: string,
  eventIdParam: string | null,
  sessionEmail: string | null | undefined,
): Promise<boolean> {
  const db = getDb();

  if (eventIdParam && UUID_RE.test(eventIdParam)) {
    const [row] = await db
      .select({ id: downloadEvents.id, createdAt: downloadEvents.createdAt })
      .from(downloadEvents)
      .where(and(eq(downloadEvents.id, eventIdParam), eq(downloadEvents.assetId, assetId)))
      .limit(1);
    if (row && Date.now() - row.createdAt.getTime() <= GRANT_TTL_MS) {
      return true; // the dialog flow already wrote the audit row
    }
  }

  const email = sessionEmail?.trim().toLowerCase();
  const userRow = email
    ? await db.query.users.findFirst({ where: eq(users.email, email), columns: { id: true } })
    : undefined;
  await db.insert(downloadEvents).values({
    assetId,
    userId: userRow?.id ?? null,
    variant: "original",
    reasonCategory: "direct_url",
    reasonText: null,
  });
  return true;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ key: string[] }> },
) {
  const { key: segments } = await context.params;

  let key: string;
  try {
    // Next has already URL-decoded the segments; assertSafeKey rejects
    // `..`, absolute paths, backslash tricks and NUL bytes.
    key = assertSafeKey((segments ?? []).join("/"));
  } catch {
    return NextResponse.json({ error: "Invalid file key" }, { status: 400 });
  }

  const isDerivative = key.startsWith("derivatives/");
  const isOriginal = key.startsWith("originals/");
  if (!isDerivative && !isOriginal) {
    // Only the two known storage prefixes are servable — everything else is
    // not a file URL, whatever happens to be on disk.
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (isOriginal) {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
    // originals/{assetId}/{filename} — the audit trail keys on the asset id.
    const assetId = key.split("/")[1] ?? "";
    if (!UUID_RE.test(assetId)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    try {
      await ensureOriginalAudited(
        assetId,
        request.nextUrl.searchParams.get("e"),
        session.user.email,
      );
    } catch {
      // Fail-closed: no audit row, no original bytes (download_events is the
      // Bynder-parity audit trail — PLAN.md Part 1).
      return NextResponse.json(
        { error: "Download audit log unavailable — try again shortly" },
        { status: 503 },
      );
    }
  }

  let object;
  try {
    object = await getStorage().getStream(key);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const headers = new Headers();
  const effectiveType = object.contentType ?? "application/octet-stream";
  headers.set("Content-Type", effectiveType);
  if (object.bytes !== undefined) {
    headers.set("Content-Length", String(object.bytes));
  }
  headers.set("X-Content-Type-Options", "nosniff");
  // Stored-XSS guard: SVG/HTML-ish files opened as a top-level document on our
  // origin must not execute scripts; <img> embedding is unaffected.
  if (/^image\/svg|^text\/html|^application\/xhtml/i.test(effectiveType)) {
    headers.set("Content-Security-Policy", "sandbox");
  }
  headers.set(
    "Cache-Control",
    isDerivative
      ? "public, max-age=3600, stale-while-revalidate=86400" // renditions are immutable-ish
      : "private, no-store", // originals are gated — never cache in shared caches
  );

  // ?download=1 → browser save dialog with the real filename (RFC 5987
  // encoding: filenames can contain spaces/unicode).
  if (request.nextUrl.searchParams.get("download") === "1") {
    const filename = key.split("/").pop() ?? "download";
    headers.set(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
  }

  return new NextResponse(Readable.toWeb(object.stream) as ReadableStream, {
    status: 200,
    headers,
  });
}

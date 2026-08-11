/**
 * GET /api/assets/{id}/versions/{versionNo} — stream ONE version's original
 * (lightbox spec §4, the per-row Download in the Versions tab).
 *
 * Why a route and not a server action: a server action cannot stream a file
 * response. This is also the only path that can serve a SUPERSEDED original —
 * /api/files/{key} only ever sees `assets.original_key`, i.e. the current
 * version; the archived keys live in `asset_versions.original_key` and are
 * never exposed to the client.
 *
 * Gate: session required (the same bar /api/files applies to originals — no
 * role check; reading history is not editing it).
 *
 * Audit: every served version writes a `download_events` row with
 * variant 'version' BEFORE any bytes leave, and a failed insert means no file
 * (fail-CLOSED — matching /api/files and /api/assets/{id}/crop).
 */

import { Readable } from "node:stream";

import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";

import { assetVersions, assets, downloadEvents, getDb } from "@kps-dam/core/db";
import { getStorage } from "@kps-dam/core/storage";

import { getIdentity } from "@/lib/collections/session";
import { withDbRetry } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Highest C0 control code point — anything at or below breaks a header. */
const LAST_CONTROL_CODE = 31;

/** Basename, minus control characters and quotes (Content-Disposition safety). */
function safeDownloadName(filename: string): string {
  const base = filename.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  const clean = [...base]
    .filter((ch) => (ch.codePointAt(0) ?? 0) > LAST_CONTROL_CODE && ch !== '"')
    .join("")
    .trim();
  return clean === "" || clean === "." || clean === ".." ? "download" : clean.slice(0, 180);
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string; versionNo: string }> },
) {
  const identity = await getIdentity().catch(() => null);
  if (!identity) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const { id, versionNo: versionParam } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const versionNo = Number(versionParam);
  if (!Number.isInteger(versionNo) || versionNo < 1 || versionNo > 1_000_000) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const db = getDb();

  const [row] = await withDbRetry(() =>
    db
      .select({
        originalKey: assetVersions.originalKey,
        originalFilename: assetVersions.originalFilename,
        mime: assetVersions.mime,
        assetStatus: assets.status,
        assetFilename: assets.originalFilename,
      })
      .from(assetVersions)
      .innerJoin(assets, eq(assets.id, assetVersions.assetId))
      .where(and(eq(assetVersions.assetId, id), eq(assetVersions.versionNo, versionNo)))
      .limit(1),
  );
  if (!row || row.assetStatus === "archived") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  /* ---- audit BEFORE the bytes (fail-closed) ---- */
  try {
    await db.insert(downloadEvents).values({
      assetId: id,
      userId: identity.user.id,
      variant: "version",
      reasonCategory: "version_history",
      reasonText: `v${versionNo}`,
    });
  } catch {
    return NextResponse.json(
      { error: "Download audit log unavailable — try again shortly" },
      { status: 503 },
    );
  }

  let object;
  try {
    object = await getStorage().getStream(row.originalKey);
  } catch {
    return NextResponse.json({ error: "This version's file is missing" }, { status: 404 });
  }

  const filename = safeDownloadName(row.originalFilename ?? row.assetFilename);
  const contentType = object.contentType ?? row.mime ?? "application/octet-stream";

  const headers = new Headers();
  headers.set("Content-Type", contentType);
  if (object.bytes !== undefined) headers.set("Content-Length", String(object.bytes));
  headers.set("X-Content-Type-Options", "nosniff");
  // Same stored-XSS guard as /api/files: an SVG/HTML original must not execute
  // on our origin even though it always downloads as an attachment here.
  if (/^image\/svg|^text\/html|^application\/xhtml/i.test(contentType)) {
    headers.set("Content-Security-Policy", "sandbox");
  }
  headers.set("Cache-Control", "private, no-store");
  headers.set(
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );

  return new NextResponse(Readable.toWeb(object.stream) as ReadableStream, {
    status: 200,
    headers,
  });
}

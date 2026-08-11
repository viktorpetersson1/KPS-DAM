/**
 * POST /api/download/zip — batch download as a streamed zip (Task A2).
 *
 * Body: { assetIds: uuid[], scope: 'original'|'large', reasonCategory,
 * reason? } — the same reason-dialog contract as the single-original flow
 * (DownloadOriginalDialog / lib/assets/actions.ts). Session required
 * (middleware default-deny AND an explicit auth() check here).
 *
 * Scope:
 *   original — the untouched originals from local storage.
 *   large    — best available rendition per asset (large → preview → thumb);
 *              assets with no rendition yet are skipped, never substituted
 *              with the original (that would silently escalate scope).
 *
 * Audit (fail-CLOSED, same policy as /api/files): one download_events row
 * per asset actually included, variant 'zip:'+scope, BEFORE any bytes are
 * streamed. If the audit insert fails the zip is not served (503).
 *
 * Zip is streamed via archiver in store mode (originals are already-
 * compressed media; deflating JPEG/MP4 again costs CPU for ~nothing).
 * Batch cap 200 — matches Bynder-scale batch selections and keeps the
 * simultaneous read-stream count sane on the local driver.
 */

import { Readable } from "node:stream";
import { PassThrough } from "node:stream";

import archiver from "archiver";
import { eq, inArray, and } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { assetRenditions, assets, downloadEvents, getDb } from "@kps-dam/core/db";
import { getStorage } from "@kps-dam/core/storage";

import { getIdentity } from "@/lib/collections/session";
import { withDbRetry } from "@/lib/db";
import { DOWNLOAD_REASON_VALUES } from "@/lib/assets/types";
import { ZIP_SCOPES } from "@/lib/assets/batch-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_ASSETS = 200;

const bodySchema = z.object({
  assetIds: z.array(z.string().uuid()).min(1).max(MAX_ASSETS),
  scope: z.enum(ZIP_SCOPES),
  reasonCategory: z.enum(DOWNLOAD_REASON_VALUES),
  reason: z.string().trim().max(2000).optional(),
});

/**
 * Zip-slip guard: entry names come from stored originalFilename, which is
 * client-supplied at upload time (the anonymous dropzone included). Reduce to
 * a plain basename so a crafted "..\..\evil.exe" upload can never become a
 * traversal entry in a zip we serve.
 */
function safeEntryName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  const clean = base.replace(/[\0]/g, "").trim();
  return clean === "" || clean === "." || clean === ".." ? "asset" : clean;
}

/** Case-insensitive de-dupe: zips extract onto case-insensitive Windows FS. */
function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name.toLowerCase())) {
    used.add(name.toLowerCase());
    return name;
  }
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

interface ZipEntry {
  assetId: string;
  storageKey: string;
  name: string;
}

export async function POST(request: NextRequest) {
  // House identity helper (B2): session → users row (created on first touch)
  // so the audit rows below carry user provenance even for dev sign-ins.
  const identity = await getIdentity();
  if (!identity) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request — check assetIds, scope and reasonCategory." },
      { status: 400 },
    );
  }
  const { assetIds, scope, reasonCategory, reason } = parsed.data;

  const db = getDb();

  /* All DB work happens BEFORE streaming starts (single-connection dev DB —
     holding queries open while a slow client drains the zip would wedge it). */
  const rows = await withDbRetry(() =>
    db
      .select({
        id: assets.id,
        originalKey: assets.originalKey,
        originalFilename: assets.originalFilename,
      })
      .from(assets)
      .where(and(inArray(assets.id, assetIds), eq(assets.status, "active"))),
  );
  if (rows.length === 0) {
    return NextResponse.json({ error: "No matching assets" }, { status: 404 });
  }
  // Preserve the caller's selection order.
  const order = new Map(assetIds.map((id, i) => [id, i]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const usedNames = new Set<string>();
  const entries: ZipEntry[] = [];

  if (scope === "original") {
    for (const row of rows) {
      entries.push({
        assetId: row.id,
        storageKey: row.originalKey,
        name: uniqueName(safeEntryName(row.originalFilename), usedNames),
      });
    }
  } else {
    const renditionRows = await withDbRetry(() =>
      db
        .select({
          assetId: assetRenditions.assetId,
          kind: assetRenditions.kind,
          s3Key: assetRenditions.s3Key,
        })
        .from(assetRenditions)
        .where(
          and(
            inArray(assetRenditions.assetId, rows.map((r) => r.id)),
            inArray(assetRenditions.kind, ["large", "preview", "thumb"]),
          ),
        ),
    );
    const byAsset = new Map<string, Map<string, string>>();
    for (const r of renditionRows) {
      const kinds = byAsset.get(r.assetId) ?? new Map<string, string>();
      kinds.set(r.kind, r.s3Key);
      byAsset.set(r.assetId, kinds);
    }
    for (const row of rows) {
      const kinds = byAsset.get(row.id);
      const key =
        kinds?.get("large") ?? kinds?.get("preview") ?? kinds?.get("thumb");
      if (key === undefined) continue; // no rendition yet — skip, never escalate
      const stem =
        safeEntryName(row.originalFilename).replace(/\.[^.]+$/, "") || "asset";
      const ext = key.slice(key.lastIndexOf(".") + 1);
      entries.push({
        assetId: row.id,
        storageKey: key,
        name: uniqueName(`${stem}-large.${ext}`, usedNames),
      });
    }
    if (entries.length === 0) {
      return NextResponse.json(
        { error: "None of the selected assets has a large preview yet." },
        { status: 404 },
      );
    }
  }

  /* Audit trail — fail-closed: no download_events rows, no bytes. */
  try {
    await db.insert(downloadEvents).values(
      entries.map((entry) => ({
        assetId: entry.assetId,
        userId: identity.user.id,
        variant: `zip:${scope}`,
        reasonCategory,
        reasonText: reason === undefined || reason === "" ? null : reason,
      })),
    );
  } catch {
    return NextResponse.json(
      { error: "Download audit log unavailable — try again shortly" },
      { status: 503 },
    );
  }

  /* Stream the zip. Entries append sequentially; a failed storage read skips
     that file (the zip stays valid) rather than corrupting the stream. */
  const archive = archiver("zip", { store: true });
  const pass = new PassThrough();
  archive.on("error", (err) => pass.destroy(err));
  archive.pipe(pass);

  void (async () => {
    const storage = getStorage();
    for (const entry of entries) {
      try {
        const object = await storage.getStream(entry.storageKey);
        archive.append(object.stream, { name: entry.name });
      } catch (err) {
        console.error(
          `[zip] skipping ${entry.storageKey} (missing from storage):`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    try {
      await archive.finalize();
    } catch (err) {
      pass.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  const stamp = new Date().toISOString().slice(0, 10);
  const headers = new Headers();
  headers.set("Content-Type", "application/zip");
  headers.set(
    "Content-Disposition",
    `attachment; filename="kps-assets-${scope}-${stamp}.zip"`,
  );
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");

  return new NextResponse(Readable.toWeb(pass) as ReadableStream, {
    status: 200,
    headers,
  });
}

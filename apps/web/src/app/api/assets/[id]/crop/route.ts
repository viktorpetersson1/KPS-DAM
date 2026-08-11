/**
 * POST /api/assets/{id}/crop — render and stream a crop / extended canvas of
 * an image original (Task L gap 3; Bynder "Crop / Extend canvas" parity).
 *
 * Request body (JSON) — the contract CropTool.tsx posts:
 *   {
 *     assetId?: uuid,                  // optional echo of the path id; must match
 *     x: int, y: int, w: int, h: int,  // crop rect in ORIGINAL pixel space
 *                                      // (EXIF-rotated/display space — the same
 *                                      //  space assets.width/height records and
 *                                      //  lib/assets/crop-actions.ts returns)
 *     pad?: { top: int, right: int, bottom: int, left: int },  // extend canvas
 *     bg?: "white" | "navy" | "transparent",                   // pad fill
 *     format: "jpg" | "png" | "webp"
 *   }
 * Response: 200 with the rendered image as an attachment, or a JSON {error}.
 *
 * Gate: any signed-in user — the same bar app/api/files/[...key]/route.ts
 * applies to originals (session required, no role check). A crop IS a
 * download of derived pixels, so it goes through the same audit trail:
 * ONE download_events row (variant 'crop') is written BEFORE any bytes are
 * produced, and a failed insert means no image (fail-CLOSED, matching
 * /api/download/zip).
 *
 * Safety:
 *   - bytes are read exclusively through @kps-dam/core/storage (key comes
 *     from assets.original_key; LocalStorageDriver re-validates containment),
 *     so nothing outside the storage root is ever opened;
 *   - the rectangle is validated against the REAL dimensions sharp reports
 *     for the stored file, not against the (possibly stale) DB columns;
 *   - zero-area, out-of-bounds, absurd output size and oversized sources are
 *     all rejected before sharp allocates anything.
 */

import { Buffer } from "node:buffer";

import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { z } from "zod";

import { assets, downloadEvents, getDb } from "@kps-dam/core/db";
import { getStorage } from "@kps-dam/core/storage";

import { getIdentity } from "@/lib/collections/session";
import { withDbRetry } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Refuse to buffer an original larger than this (audit max ≈14MB/photo). */
const MAX_SOURCE_BYTES = 200 * 1024 * 1024;
/** Guard rails on the rendered canvas. */
const MAX_SIDE = 20_000;
const MAX_OUTPUT_PIXELS = 100_000_000;
/** Any single pad edge — generous, but not "1e9 px of navy". */
const MAX_PAD = 20_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const intIn = (max: number) => z.number().int().min(0).max(max);

const bodySchema = z.object({
  assetId: z.string().uuid().optional(),
  x: intIn(MAX_SIDE),
  y: intIn(MAX_SIDE),
  w: z.number().int().min(1).max(MAX_SIDE),
  h: z.number().int().min(1).max(MAX_SIDE),
  pad: z
    .object({
      top: intIn(MAX_PAD),
      right: intIn(MAX_PAD),
      bottom: intIn(MAX_PAD),
      left: intIn(MAX_PAD),
    })
    .optional(),
  bg: z.enum(["white", "navy", "transparent"]).optional(),
  format: z.enum(["jpg", "png", "webp"]),
});

type Rgba = { r: number; g: number; b: number; alpha: number };

/** Brand palette for "Extend canvas" (design-tokens.md: navy #212C40). */
const BACKGROUNDS: Record<"white" | "navy" | "transparent", Rgba> = {
  white: { r: 255, g: 255, b: 255, alpha: 1 },
  navy: { r: 0x21, g: 0x2c, b: 0x40, alpha: 1 },
  transparent: { r: 255, g: 255, b: 255, alpha: 0 },
};

const OUTPUT = {
  jpg: { mime: "image/jpeg", ext: "jpg" },
  png: { mime: "image/png", ext: "png" },
  webp: { mime: "image/webp", ext: "webp" },
} as const;

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/** Drain a storage stream into memory, refusing anything over the cap. */
async function readCapped(
  stream: NodeJS.ReadableStream,
  cap: number,
): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buf.length;
    if (total > cap) {
      // Stop pulling; the driver's fd is released when the iterator returns.
      const maybeDestroy = (stream as unknown as { destroy?: () => void }).destroy;
      if (typeof maybeDestroy === "function") maybeDestroy.call(stream);
      return null;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** "photo.jpg" → "photo"; anything hostile collapses to "asset". */
function stemOf(filename: string): string {
  const base = filename.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  const stem = base.replace(/\.[^.]+$/, "").replace(/[\0-\x1f"]/g, "").trim();
  return stem === "" || stem === "." || stem === ".." ? "asset" : stem.slice(0, 120);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const identity = await getIdentity();
  if (!identity) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return badRequest("Invalid JSON body");
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return badRequest("Invalid crop request — check x, y, w, h and format.");
  }
  const { x, y, w, h, pad, bg, format } = parsed.data;
  if (parsed.data.assetId !== undefined && parsed.data.assetId !== id) {
    return badRequest("assetId does not match the request path.");
  }

  /* ---- the asset ---- */
  const row = await withDbRetry(() =>
    getDb().query.assets.findFirst({
      where: eq(assets.id, id),
      columns: {
        id: true,
        status: true,
        mime: true,
        originalKey: true,
        originalFilename: true,
      },
    }),
  );
  if (!row || row.status !== "active") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!row.mime.startsWith("image/")) {
    return badRequest("Cropping is available for image assets only.");
  }

  /* ---- the bytes (storage-root confined) ---- */
  let source: Buffer;
  try {
    const object = await getStorage().getStream(row.originalKey);
    if (object.bytes !== undefined && object.bytes > MAX_SOURCE_BYTES) {
      return badRequest("This original is too large to crop in the browser flow.");
    }
    const buffered = await readCapped(object.stream, MAX_SOURCE_BYTES);
    if (buffered === null) {
      return badRequest("This original is too large to crop in the browser flow.");
    }
    source = buffered;
  } catch {
    return NextResponse.json({ error: "Original file is missing" }, { status: 404 });
  }

  /* ---- authoritative dimensions (display space, EXIF applied) ---- */
  let srcW: number;
  let srcH: number;
  try {
    const meta = await sharp(source).metadata();
    // Orientations 5-8 transpose the image — mirror lib/upload/process.ts so
    // this coordinate space is identical to assets.width/height and to the
    // rendition the crop tool drags over.
    const transposed = meta.orientation !== undefined && meta.orientation >= 5;
    const mw = transposed ? meta.height : meta.width;
    const mh = transposed ? meta.width : meta.height;
    if (mw === undefined || mh === undefined || mw < 1 || mh < 1) {
      return badRequest("Could not read the image dimensions.");
    }
    srcW = mw;
    srcH = mh;
  } catch {
    return badRequest("This file could not be decoded as an image.");
  }

  if (x + w > srcW || y + h > srcH) {
    return badRequest(
      `Crop is outside the image (original is ${srcW}×${srcH}px, requested ${x},${y} ${w}×${h}px).`,
    );
  }

  const padded = pad ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const outW = w + padded.left + padded.right;
  const outH = h + padded.top + padded.bottom;
  if (outW > MAX_SIDE || outH > MAX_SIDE || outW * outH > MAX_OUTPUT_PIXELS) {
    return badRequest("The requested canvas is too large.");
  }

  /* ---- audit BEFORE any bytes exist (fail-closed) ---- */
  try {
    await getDb()
      .insert(downloadEvents)
      .values({
        assetId: row.id,
        userId: identity.user.id,
        variant: "crop",
        reasonCategory: "crop_tool",
        reasonText:
          `${w}×${h}px at ${x},${y} of ${srcW}×${srcH}` +
          (outW !== w || outH !== h ? ` → canvas ${outW}×${outH} (${bg ?? "white"})` : "") +
          ` · ${format}`,
      });
  } catch {
    return NextResponse.json(
      { error: "Download audit log unavailable — try again shortly" },
      { status: 503 },
    );
  }

  /* ---- render ---- */
  // JPEG has no alpha: a "transparent" pad would silently become black, so it
  // is promoted to white instead (and the crop is flattened onto the same).
  const wanted = bg ?? "white";
  const background =
    format === "jpg" && wanted === "transparent" ? BACKGROUNDS.white : BACKGROUNDS[wanted];

  let output: Buffer;
  try {
    let chain = sharp(source, { failOn: "none" })
      .rotate() // bake EXIF orientation → coordinates match srcW/srcH
      .extract({ left: x, top: y, width: w, height: h });

    if (outW !== w || outH !== h) {
      chain = chain.extend({ ...padded, background });
    }

    chain =
      format === "jpg"
        ? chain.flatten({ background }).jpeg({ quality: 90, mozjpeg: true })
        : format === "png"
          ? chain.png({ compressionLevel: 9 })
          : chain.webp({ quality: 90 });

    output = await chain.toBuffer();
  } catch (error) {
    console.error("[crop] render failed:", error);
    return NextResponse.json({ error: "Could not render this crop." }, { status: 500 });
  }

  const { mime, ext } = OUTPUT[format];
  const filename = `${stemOf(row.originalFilename)}-crop-${outW}x${outH}.${ext}`;

  const headers = new Headers();
  headers.set("Content-Type", mime);
  headers.set("Content-Length", String(output.byteLength));
  headers.set(
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");

  return new NextResponse(new Uint8Array(output), { status: 200, headers });
}

/**
 * Inline derivative processing for the /upload and /share-files flows
 * (server-only — sharp is a native module; Next keeps it external via its
 * default serverExternalPackages list, and this module is only ever imported
 * from server actions).
 *
 * Two entry points:
 *   processImage(buffer)                  — images only; throws on anything
 *                                           sharp cannot decode. Unchanged.
 *   processUpload(buffer, filename, mime) — images AND documents/video/design
 *                                           files, by delegating non-images to
 *                                           lib/previews (mupdf · yauzl ·
 *                                           ag-psd · ffmpeg-static — no Docker,
 *                                           no system binaries). This is the
 *                                           one to call from upload paths: a
 *                                           PDF or MP4 now arrives with real
 *                                           renditions instead of nothing.
 *
 * Rendition specs MUST mirror apps/worker/src/pipeline.ts and
 * scripts/ingest.mjs exactly (thumb 480 WebP q78 · preview 1200 WebP q80 ·
 * large 2048 JPEG q85 — fit inside, never enlarging, EXIF rotation applied)
 * so uploads made here are indistinguishable from worker/ETL output.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";

import {
  generatePreviews,
  type PreviewHandlerName,
  type PreviewKind,
} from "@/lib/previews";

export interface RenditionSpec {
  kind: "thumb" | "preview" | "large";
  maxEdge: number;
  format: "webp" | "jpeg";
  ext: string;
  mime: string;
  quality: number;
}

export const IMAGE_RENDITION_SPECS: readonly RenditionSpec[] = [
  { kind: "thumb", maxEdge: 480, format: "webp", ext: "webp", mime: "image/webp", quality: 78 },
  { kind: "preview", maxEdge: 1200, format: "webp", ext: "webp", mime: "image/webp", quality: 80 },
  { kind: "large", maxEdge: 2048, format: "jpeg", ext: "jpg", mime: "image/jpeg", quality: 85 },
];

/** sharp format name → MIME (mirrors scripts/ingest.mjs). */
const MIME_BY_FORMAT: Record<string, string> = {
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  tiff: "image/tiff",
  avif: "image/avif",
  svg: "image/svg+xml",
  heif: "image/heic",
};

export interface ProcessedRendition {
  kind: RenditionSpec["kind"];
  ext: string;
  mime: string;
  data: Buffer;
  bytes: number;
  width: number;
  height: number;
}

export interface ProcessedImage {
  /** Display dimensions (EXIF orientation applied). */
  width: number | null;
  height: number | null;
  /** MIME detected from the actual bytes (never trust the browser's type). */
  mime: string | null;
  dominantColors: string[];
  renditions: ProcessedRendition[];
}

const toHex = (v: number) =>
  Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");

/**
 * Probe + derive all image renditions in memory. Throws if sharp cannot
 * decode the buffer (non-image uploads, HEIC on prebuilt sharp, …) — the
 * caller turns that into a per-file error.
 */
export async function processImage(source: Buffer): Promise<ProcessedImage> {
  const meta = await sharp(source).metadata();

  // EXIF orientations 5-8 transpose the image: reported w/h swap.
  const transposed = meta.orientation !== undefined && meta.orientation >= 5;
  const width = (transposed ? meta.height : meta.width) ?? null;
  const height = (transposed ? meta.width : meta.height) ?? null;
  const mime = meta.format ? (MIME_BY_FORMAT[meta.format] ?? null) : null;

  const renditions: ProcessedRendition[] = [];
  for (const spec of IMAGE_RENDITION_SPECS) {
    let chain = sharp(source)
      .rotate() // bake EXIF orientation into the pixels
      .resize({
        width: spec.maxEdge,
        height: spec.maxEdge,
        fit: "inside",
        withoutEnlargement: true,
      });
    chain =
      spec.format === "webp"
        ? chain.webp({ quality: spec.quality })
        : chain.jpeg({ quality: spec.quality, mozjpeg: true });
    const { data, info } = await chain.toBuffer({ resolveWithObject: true });
    renditions.push({
      kind: spec.kind,
      ext: spec.ext,
      mime: spec.mime,
      data,
      bytes: info.size,
      width: info.width,
      height: info.height,
    });
  }

  const stats = await sharp(source).stats();
  const dominantColors = [
    `#${toHex(stats.dominant.r)}${toHex(stats.dominant.g)}${toHex(stats.dominant.b)}`,
  ];

  return { width, height, mime, dominantColors, renditions };
}

/* -------------------------------------------------------------------------- */
/*  Non-image uploads (Bynder parity gap 1)                                   */
/* -------------------------------------------------------------------------- */

/** Same rendition set lib/previews can emit — a `rendition_kind` subset. */
export type UploadRenditionKind = PreviewKind;

export interface UploadRendition {
  kind: UploadRenditionKind;
  ext: string;
  mime: string;
  data: Buffer;
  bytes: number;
  /** Null for renditions that are not images (video_preview, audio_preview). */
  width: number | null;
  height: number | null;
}

export interface ProcessedUpload {
  /** Display dimensions of the asset itself (rotation-corrected for video). */
  width: number | null;
  height: number | null;
  /** MIME detected from the bytes where possible, else the caller's hint. */
  mime: string | null;
  dominantColors: string[];
  renditions: UploadRendition[];
  /**
   * What the caller should write to assets.derive_status:
   *   'done' — renditions were produced
   *   'none' — the format genuinely has no preview (see `deriveReason`);
   *            e.g. a .pptx saved without a thumbnail, or a .zip
   * A THROW means the pipeline broke → the caller should record 'failed'.
   */
  deriveStatus: "done" | "none";
  deriveReason: string | null;
  /** Page/slide count (documents) — assets.pages. */
  pages: number | null;
  /** assets.duration_seconds. */
  durationSeconds: number | null;
  /** Which engine produced the result — useful in upload error messages. */
  handler: PreviewHandlerName;
}

/**
 * Extension → MIME for formats sharp cannot sniff. Mirrors the map in
 * packages/core/src/storage/local.ts (the local driver derives ContentType
 * from the extension on read, so the two must agree).
 */
const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  ai: "application/postscript",
  indd: "application/x-indesign",
  psd: "image/vnd.adobe.photoshop",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
};

function mimeForUpload(filename: string, hint?: string): string {
  const ext = path.extname(filename).replace(/^\./, "").toLowerCase();
  // The extension wins over the browser's guess: Chrome reports `.ai` as
  // application/pdf and `.indd`/`.psd` as application/octet-stream, and the
  // stored mime is what the preview dispatch and the UI badge read later.
  return MIME_BY_EXT[ext] ?? (hint && hint !== "application/octet-stream" ? hint : "application/octet-stream");
}

/**
 * Derive everything an upload of ANY supported format needs.
 *
 * Images take the original in-memory sharp path (identical output to before).
 * Everything else is spilled to a scratch file — mupdf/yauzl/ffmpeg all work
 * from a path, and ffmpeg cannot take a 65MB buffer on stdin without giving up
 * seekability — then handed to lib/previews and mapped back onto the same
 * rendition shape. The scratch file is always removed.
 *
 * Throws only when the pipeline genuinely fails; "this format has no preview"
 * comes back as deriveStatus='none' with a human-readable `deriveReason`.
 */
export async function processUpload(
  source: Buffer,
  filename: string,
  mimeHint?: string,
): Promise<ProcessedUpload> {
  // Fast path: trust the bytes. sharp throws for non-images, which is the
  // signal to fall through to the preview engine.
  try {
    const image = await processImage(source);
    if (image.mime?.startsWith("image/")) {
      return {
        width: image.width,
        height: image.height,
        mime: image.mime,
        dominantColors: image.dominantColors,
        renditions: image.renditions.map((r) => ({ ...r })),
        deriveStatus: "done",
        deriveReason: null,
        pages: null,
        durationSeconds: null,
        handler: "image",
      };
    }
  } catch {
    // Not a raster sharp can decode — continue with the preview engine.
  }

  const mime = mimeForUpload(filename, mimeHint);
  const ext = path.extname(filename) || "";
  const dir = await mkdtemp(path.join(tmpdir(), "kps-dam-upload-"));
  try {
    const scratch = path.join(dir, `upload${ext}`);
    await writeFile(scratch, source);
    const result = await generatePreviews(scratch, mime, randomUUID());

    return {
      width: result.patch.width ?? null,
      height: result.patch.height ?? null,
      mime,
      dominantColors: result.patch.dominantColors ?? [],
      renditions: result.renditions.map((r) => ({
        kind: r.kind,
        ext: r.ext,
        mime: r.mime,
        data: r.buffer,
        bytes: r.buffer.length,
        width: r.width,
        height: r.height,
      })),
      deriveStatus: result.renditions.length > 0 ? "done" : "none",
      deriveReason: result.renditions.length > 0 ? null : (result.reason ?? null),
      pages: result.patch.pages ?? null,
      durationSeconds: result.patch.durationS ?? null,
      handler: result.handler,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

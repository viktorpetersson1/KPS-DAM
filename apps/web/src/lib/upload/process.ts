/**
 * Inline image derivative processing for the /upload flow (server-only —
 * sharp is a native module; Next keeps it external via its default
 * serverExternalPackages list, and it is only ever imported from server
 * actions).
 *
 * Rendition specs MUST mirror apps/worker/src/pipeline.ts and
 * scripts/ingest.mjs exactly (thumb 480 WebP q78 · preview 1200 WebP q80 ·
 * large 2048 JPEG q85 — fit inside, never enlarging, EXIF rotation applied)
 * so uploads made here are indistinguishable from worker/ETL output.
 */
import sharp from "sharp";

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

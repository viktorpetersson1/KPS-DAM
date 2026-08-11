/**
 * lib/previews — REAL previews for the formats that used to fall back to a
 * badge placeholder: PDF · AI · PSD · INDD · PPTX/DOCX/XLSX · video · audio.
 *
 * Hard constraint (PLAN.md Part 4 REVISED, local-first): **no Docker and no
 * system binaries**. Nothing here shells out to poppler, Ghostscript,
 * ImageMagick, LibreOffice or a system ffmpeg. Everything is either
 * npm-shipped (platform binaries vendored by `ffmpeg-static` /
 * `ffprobe-static`) or WASM / pure JS (`mupdf`, `yauzl`, `ag-psd`, `sharp`).
 * The Docker pipeline in apps/worker/src/pipeline.ts stays the deployed
 * design; this module is its dependency-free twin and the only thing that
 * runs on a Windows dev box.
 *
 * ── Renderer choices, and why ────────────────────────────────────────────
 * PDF + AI → **mupdf** (WASM), not `pdf-to-img`. One package covers both
 *   formats (Illustrator ≥ 9 files are PDF-compatible: opened with the
 *   `application/pdf` magic they render page 1 exactly like a PDF), it needs
 *   zero native modules, it hands back the page count without rendering, and
 *   it rasterises at an arbitrary matrix so we can hit the 2048px `large`
 *   target in one pass. `pdf-to-img` would pull in pdfjs-dist **plus**
 *   `@napi-rs/canvas` — a second prebuilt native binary — and still could not
 *   open .ai files.
 * OOXML → **yauzl**. A .pptx/.docx/.xlsx is a ZIP; Office writes a
 *   `docProps/thumbnail.jpeg` when "Save Thumbnail" is on. When it is absent
 *   there is no way to rasterise a slide without a layout engine, so we emit
 *   NO rendition and the caller sets derive_status='none' — the enum value
 *   that exists for exactly this (packages/core schema). We still recover the
 *   slide/page count from `docProps/app.xml`, which is always present.
 * PSD → **ag-psd** composite (`imageData`), thumbnail resource as fallback.
 * INDD → best-effort embedded-JPEG scan (see scanEmbeddedJpegs).
 * video/audio → **ffprobe-static** for facts, **ffmpeg-static** for the
 *   poster frame / 720p preview / waveform / MP3.
 *
 * ── Shape of the contract ────────────────────────────────────────────────
 * `generatePreviews(localPath, mime, assetId)` is the only entry point. It
 * returns buffers, never touches the database and never writes to storage —
 * persistence is the caller's job (scripts/backfill-previews.mjs and
 * lib/upload/process.ts). Rendition kinds are exactly the `rendition_kind`
 * enum values from packages/core/src/db/schema.ts; nothing new is invented.
 *
 * ── Loading rules (do not "clean this up") ───────────────────────────────
 * This file is imported from two very different runtimes:
 *   1. Next's server bundle (via lib/upload/process.ts), and
 *   2. plain Node, as raw TypeScript, by scripts/backfill-previews.mjs —
 *      Node ≥ 23.6 strips the types (the pattern scripts/backfill-colors.mjs
 *      already uses for lib/assets/color-buckets.ts).
 * Consequences, both deliberate:
 *   · Everything lives in ONE file. Relative `./x.ts` imports would need
 *     `allowImportingTsExtensions` for tsc, and extensionless ones would not
 *     resolve in Node — so there is no split that satisfies both runtimes.
 *   · The heavy dependencies are loaded through `createRequire` /
 *     `import(/* webpackIgnore *\/ …)` rather than static imports, so a
 *     bundler never rewrites `__dirname` inside ffmpeg-static (which would
 *     yield a bogus binary path) or tries to inline mupdf's .wasm. Only
 *     `sharp` is imported statically — Next already treats it as external.
 */

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";

/* ========================================================================== *
 * 1. Contract
 * ========================================================================== */

/**
 * Subset of the `rendition_kind` enum this module can produce. `thumb` /
 * `preview` / `large` are the universal trio every asset gets; the rest are
 * format-specific extras the lightbox already knows how to render
 * (lib/assets/queries.ts RENDITION_ORDER).
 */
export type PreviewKind =
  | "thumb"
  | "preview"
  | "large"
  | "pdf_preview"
  | "poster"
  | "video_preview"
  | "waveform"
  | "audio_preview";

export interface PreviewRendition {
  kind: PreviewKind;
  /** Encoded bytes, ready for StorageDriver.put(). */
  buffer: Buffer;
  /** Extension WITHOUT the dot — feeds renditionKey(assetId, kind, ext). */
  ext: string;
  mime: string;
  /** Pixel dimensions; null for non-visual renditions (mp3). */
  width: number | null;
  height: number | null;
}

/** Columns on `assets` that producing the preview happened to discover. */
export interface PreviewPatch {
  /** Page / slide count (documents + presentations). */
  pages?: number;
  /** Duration in seconds → assets.duration_seconds. */
  durationS?: number;
  /** Display width/height (rotation-corrected for video). */
  width?: number;
  height?: number;
  /** Dominant colours, most-covering first → the Color facet. */
  dominantColors?: string[];
}

/** Which branch of the dispatch table handled (or refused) the file. */
export type PreviewHandlerName =
  | "image"
  | "pdf"
  | "ai"
  | "ooxml"
  | "psd"
  | "indd"
  | "video"
  | "audio"
  | "unsupported";

export interface PreviewResult {
  handler: PreviewHandlerName;
  renditions: PreviewRendition[];
  patch: PreviewPatch;
  /**
   * Set **only** when `renditions` is empty: the honest reason no preview
   * exists. The caller maps this state to derive_status='none' (as opposed to
   * 'failed', which is what a thrown error means).
   */
  reason?: string;
}

/* ========================================================================== *
 * 2. Lazy dependency loading (see the "Loading rules" note in the header)
 * ========================================================================== */

const nodeRequire = createRequire(import.meta.url);

/**
 * `nodeRequire(NAME)` with the specifier in a variable: a bundler cannot
 * statically resolve it, so ffmpeg-static's `__dirname`-derived path and
 * yauzl/ag-psd stay real CommonJS resolved at runtime from disk.
 */
function requireLazy<T>(name: string): T {
  const specifier = name;
  return nodeRequire(specifier) as T;
}

type MuPdf = typeof import("mupdf");
let muPdfPromise: Promise<MuPdf> | undefined;

/**
 * mupdf is ESM with top-level await, so `require()` fails with
 * ERR_REQUIRE_ASYNC_MODULE — it must be `import()`ed. The magic comments keep
 * webpack/Turbopack from trying to inline the module and its .wasm payload.
 */
function loadMuPdf(): Promise<MuPdf> {
  muPdfPromise ??= import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "mupdf");
  return muPdfPromise;
}

let agPsdReady = false;

/**
 * ag-psd targets the browser: even with `useImageData` it allocates every
 * pixel buffer through a canvas helper, and Node has no global `ImageData`
 * (readPsd otherwise dies with "Canvas not initialized"). All ag-psd ever
 * reads back is `{ width, height, data }`, so a plain object satisfies it and
 * the native `canvas`/`@napi-rs/canvas` dependency disappears. The canvas
 * factory itself throws on purpose — reaching it would mean we took a code
 * path that needs real 2D rendering, which this build deliberately cannot do.
 */
function loadAgPsd(): typeof import("ag-psd") {
  const agPsd = requireLazy<typeof import("ag-psd")>("ag-psd");
  if (!agPsdReady) {
    agPsd.initializeCanvas(
      () => {
        throw new Error("ag-psd requested a 2D canvas; this build only supports its raw pixel paths");
      },
      (width: number, height: number) =>
        ({
          width,
          height,
          data: new Uint8ClampedArray(width * height * 4),
          colorSpace: "srgb",
        }) as unknown as ImageData,
    );
    agPsdReady = true;
  }
  return agPsd;
}

function ffmpegBin(): string {
  const bin = requireLazy<string | null>("ffmpeg-static");
  if (!bin) throw new Error("ffmpeg-static has no binary for this platform");
  return bin;
}

function ffprobeBin(): string {
  const { path: bin } = requireLazy<{ path: string }>("ffprobe-static");
  if (!bin) throw new Error("ffprobe-static has no binary for this platform");
  return bin;
}

/* ========================================================================== *
 * 3. PURE — dispatch
 * ========================================================================== */

interface DispatchRule {
  handler: PreviewHandlerName;
  extensions?: readonly string[];
  mimes?: readonly string[];
  mimePrefixes?: readonly string[];
}

/**
 * Evaluated IN ORDER; a rule matches on extension OR exact mime OR prefix.
 * Design formats sit above the generic ones on purpose — upstream mime
 * sniffing lies about them: `.ai` commonly arrives as `application/pdf` or
 * `application/postscript` (the DAM stores the latter), `.psd`/`.indd` as
 * `application/octet-stream`. Mirrors DISPATCH_TABLE in
 * apps/worker/src/pipeline.ts so the Docker worker and this module never
 * disagree about which family a file belongs to.
 */
const DISPATCH_TABLE: readonly DispatchRule[] = [
  {
    handler: "psd",
    extensions: [".psd", ".psb"],
    mimes: ["image/vnd.adobe.photoshop", "application/x-photoshop", "application/photoshop"],
  },
  {
    handler: "ai",
    extensions: [".ai"],
    mimes: ["application/illustrator", "application/vnd.adobe.illustrator"],
  },
  {
    handler: "indd",
    extensions: [".indd", ".indt"],
    mimes: ["application/x-indesign"],
  },
  {
    handler: "pdf",
    extensions: [".pdf"],
    mimes: ["application/pdf"],
  },
  {
    handler: "ooxml",
    extensions: [".docx", ".dotx", ".pptx", ".ppsx", ".potx", ".xlsx", ".xltx"],
    mimePrefixes: ["application/vnd.openxmlformats-officedocument."],
  },
  {
    handler: "video",
    extensions: [".mp4", ".mov", ".m4v", ".avi", ".webm", ".mkv", ".mpg", ".mpeg", ".wmv"],
    mimePrefixes: ["video/"],
  },
  {
    handler: "audio",
    extensions: [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".aif", ".aiff"],
    mimePrefixes: ["audio/"],
  },
  {
    handler: "image",
    extensions: [".jpg", ".jpeg", ".png", ".gif", ".webp", ".tif", ".tiff", ".bmp", ".avif", ".heic", ".heif"],
    mimePrefixes: ["image/"],
  },
];

/**
 * Which handler owns this file. Pure — unit-testable without any fixture.
 * Legacy binary Office (.doc/.ppt/.xls) is NOT in the table: those are not
 * ZIPs, carry no extractable thumbnail, and need LibreOffice — they resolve
 * to 'unsupported' and end up as derive_status='none'.
 */
export function resolvePreviewHandler(mime: string, filenameOrPath: string): PreviewHandlerName {
  const ext = path.extname(filenameOrPath).toLowerCase();
  const m = mime.trim().toLowerCase();
  for (const rule of DISPATCH_TABLE) {
    if (rule.extensions?.includes(ext)) return rule.handler;
    if (rule.mimes?.includes(m)) return rule.handler;
    if (rule.mimePrefixes?.some((p) => m.startsWith(p))) return rule.handler;
  }
  return "unsupported";
}

/* ========================================================================== *
 * 4. PURE — small helpers (all directly unit-testable)
 * ========================================================================== */

/** Scale (w,h) to fit inside a square of `maxEdge`, never enlarging. */
export function fitInside(width: number, height: number, maxEdge: number): { width: number; height: number } {
  if (width <= maxEdge && height <= maxEdge) return { width, height };
  const scale = maxEdge / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const POSTER_SECONDS = 2;

/** Poster at 2s (PLAN); the midpoint for clips too short to have a 2s mark. */
export function posterTimestamp(durationSeconds: number | undefined): number {
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return durationSeconds > POSTER_SECONDS * 2 ? POSTER_SECONDS : durationSeconds / 2;
}

export interface ProbeSummary {
  durationSeconds?: number;
  /** Coded dimensions, i.e. BEFORE the display matrix is applied. */
  codedWidth?: number;
  codedHeight?: number;
  /** Display rotation in degrees (phone footage is usually ±90). */
  rotation: number;
  /** Coded dimensions with a ±90° rotation applied — what a player shows. */
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  hasVideo: boolean;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
}

/**
 * Parse `ffprobe -print_format json -show_format -show_streams` output.
 *
 * Rotation matters: WhatsApp/phone MP4s are stored landscape with a
 * -90° display matrix. ffmpeg auto-applies it when it writes the poster, so
 * the rendition comes out portrait — if we recorded the coded dimensions the
 * lightbox would report 640×480 for a 480×640 video. (This is the
 * TODO(phase-2) left open in apps/worker/src/pipeline.ts.)
 */
export function parseProbe(stdoutJson: string): ProbeSummary {
  const doc = JSON.parse(stdoutJson) as { format?: { duration?: string }; streams?: FfprobeStream[] };
  const video = doc.streams?.find((s) => s.codec_type === "video");
  const audio = doc.streams?.find((s) => s.codec_type === "audio");
  const duration = Number(doc.format?.duration ?? video?.duration ?? audio?.duration);

  const sideRotation = video?.side_data_list?.find((s) => typeof s.rotation === "number")?.rotation;
  const tagRotation = video?.tags?.rotate !== undefined ? Number(video.tags.rotate) : undefined;
  const raw = sideRotation ?? tagRotation ?? 0;
  const rotation = Number.isFinite(raw) ? ((Math.round(raw) % 360) + 360) % 360 : 0;
  const transposed = rotation === 90 || rotation === 270;

  return {
    durationSeconds: Number.isFinite(duration) ? duration : undefined,
    codedWidth: video?.width,
    codedHeight: video?.height,
    rotation,
    width: transposed ? video?.height : video?.width,
    height: transposed ? video?.width : video?.height,
    videoCodec: video?.codec_name,
    audioCodec: audio?.codec_name,
    hasVideo: video !== undefined,
  };
}

/** Slide count (pptx) or page count (docx) from `docProps/app.xml`. */
export function parseOoxmlPageCount(appXml: string): number | undefined {
  const slides = /<Slides>(\d+)<\/Slides>/.exec(appXml);
  if (slides) return Number(slides[1]);
  const pages = /<Pages>(\d+)<\/Pages>/.exec(appXml);
  if (pages) return Number(pages[1]);
  return undefined;
}

export interface EmbeddedJpeg {
  start: number;
  end: number;
}

/**
 * Find every **structurally complete** JPEG stream inside an arbitrary
 * binary blob, by walking JPEG marker segments from each SOI to its EOI.
 *
 * Why the marker walk instead of "first 0xFFD8 … first 0xFFD9": an .indd is a
 * chunked object database, and any stream bigger than one chunk is stored in
 * fragments with binary headers spliced in. Naive SOI→EOI slicing of those
 * fragments yields a buffer libjpeg happily decodes into a garbage half-image
 * (verified on Lunate.indd: five 460×310 candidates, all corrupt). The marker
 * walk simply fails on a fragmented stream — segment lengths stop lining up —
 * so only contiguous, genuinely decodable JPEGs survive. On Lunate.indd that
 * leaves the five 160×107 page previews InDesign writes.
 *
 * Pure and exported so the heuristic can be unit-tested against a fixture.
 */
export function scanEmbeddedJpegs(buf: Buffer, limit = 64): EmbeddedJpeg[] {
  const found: EmbeddedJpeg[] = [];
  for (let i = 0; i + 3 < buf.length && found.length < limit; i++) {
    if (buf[i] !== 0xff || buf[i + 1] !== 0xd8 || buf[i + 2] !== 0xff) continue;
    const end = jpegStreamEnd(buf, i);
    if (end > 0) {
      found.push({ start: i, end });
      i = end - 1; // never look for an SOI inside a stream we already claimed
    }
  }
  return found;
}

/** Walk marker segments from an SOI; returns the offset just past EOI, or -1. */
function jpegStreamEnd(buf: Buffer, start: number): number {
  let i = start + 2;
  while (i + 3 < buf.length) {
    if (buf[i] !== 0xff) return -1;
    let marker = buf[i + 1];
    // Fill bytes: any number of 0xFF may precede the marker id.
    while (marker === 0xff && i + 2 < buf.length) {
      i++;
      marker = buf[i + 1];
    }
    if (marker === 0xd9) return i + 2; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2; // standalone markers carry no length
      continue;
    }
    if (i + 3 >= buf.length) return -1;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return -1;
    if (marker === 0xda) {
      // Start of scan: entropy-coded data runs until the next real marker
      // (0xFF00 is a stuffed byte, 0xFFD0-D7 are restart markers).
      let j = i + 2 + len;
      while (j + 1 < buf.length) {
        if (buf[j] === 0xff && buf[j + 1] !== 0x00 && !(buf[j + 1] >= 0xd0 && buf[j + 1] <= 0xd7)) break;
        j++;
      }
      if (j + 1 >= buf.length) return -1;
      i = j;
      continue;
    }
    i += 2 + len;
  }
  return -1;
}

/* ========================================================================== *
 * 5. The sharp raster chain — every visual rendition funnels through here
 * ========================================================================== */

interface RasterSpec {
  kind: Extract<PreviewKind, "thumb" | "preview" | "large">;
  maxEdge: number;
  format: "webp" | "jpeg";
  ext: string;
  mime: string;
  quality: number;
}

/**
 * The canonical trio. MUST stay identical to IMAGE_RENDITION_SPECS in
 * lib/upload/process.ts, apps/worker/src/pipeline.ts and scripts/ingest.mjs
 * so an asset's variants are indistinguishable whichever path produced them.
 */
export const RASTER_SPECS: readonly RasterSpec[] = [
  { kind: "thumb", maxEdge: 480, format: "webp", ext: "webp", mime: "image/webp", quality: 78 },
  { kind: "preview", maxEdge: 1200, format: "webp", ext: "webp", mime: "image/webp", quality: 80 },
  { kind: "large", maxEdge: 2048, format: "jpeg", ext: "jpg", mime: "image/jpeg", quality: 85 },
];

const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");

interface RasterInput {
  /** Encoded bytes (PNG/JPEG/…) or raw pixels when `raw` is given. */
  data: Buffer;
  /** Set when `data` is un-encoded pixel data (ag-psd composite). */
  raw?: { width: number; height: number; channels: 3 | 4 };
}

interface RasterOutput {
  renditions: PreviewRendition[];
  width: number;
  height: number;
  dominantColors: string[];
}

/**
 * Encode thumb/preview/large from one source raster.
 *
 * `.rotate()` bakes in any EXIF orientation; `toColourspace('srgb')` makes the
 * CMYK→sRGB ICC transform explicit (Print Artwork assets and CMYK PDFs);
 * `.flatten()` on the JPEG leg composites alpha over white rather than
 * sharp's default black — a transparent logo must not come back as a black
 * square in the `large` download.
 */
async function rasterise(input: RasterInput): Promise<RasterOutput> {
  const open = () =>
    input.raw
      ? sharp(input.data, { raw: input.raw }).toColourspace("srgb")
      : sharp(input.data, { failOn: "none" }).rotate().toColourspace("srgb");

  const meta = await open().metadata();
  const srcWidth = meta.width ?? input.raw?.width ?? 0;
  const srcHeight = meta.height ?? input.raw?.height ?? 0;
  if (srcWidth === 0 || srcHeight === 0) {
    throw new Error("preview raster has zero dimensions");
  }

  const renditions: PreviewRendition[] = [];
  for (const spec of RASTER_SPECS) {
    let chain = open().resize({
      width: spec.maxEdge,
      height: spec.maxEdge,
      fit: "inside",
      withoutEnlargement: true,
    });
    chain =
      spec.format === "webp"
        ? chain.webp({ quality: spec.quality })
        : chain.flatten({ background: "#ffffff" }).jpeg({ quality: spec.quality, mozjpeg: true });
    const { data, info } = await chain.toBuffer({ resolveWithObject: true });
    renditions.push({
      kind: spec.kind,
      buffer: data,
      ext: spec.ext,
      mime: spec.mime,
      width: info.width,
      height: info.height,
    });
  }

  // Dominant colour: sharp's own estimate first, then a coarse 4×4 palette so
  // the Color facet has more than one bucket to work with. (The heavyweight
  // median-cut lives in scripts/backfill-colors.mjs and supersedes this.)
  const stats = await open().stats();
  const dominant = `#${toHex(stats.dominant.r)}${toHex(stats.dominant.g)}${toHex(stats.dominant.b)}`;
  const dominantColors = [dominant, ...(await coarsePalette(open())).filter((c) => c !== dominant)];

  return { renditions, width: srcWidth, height: srcHeight, dominantColors };
}

/** Up to 4 extra hexes from a 4×4 downsample, most frequent first. */
async function coarsePalette(image: sharp.Sharp): Promise<string[]> {
  const { data, info } = await image
    .removeAlpha()
    .resize(4, 4, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const step = 51; // 6 levels per channel
  const quantize = (v: number) => Math.min(255, Math.round(v / step) * step);
  const counts = new Map<string, number>();
  for (let i = 0; i + info.channels <= data.length; i += info.channels) {
    const key = `#${toHex(quantize(data[i]))}${toHex(quantize(data[i + 1]))}${toHex(quantize(data[i + 2]))}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([hex]) => hex);
}

/* ========================================================================== *
 * 6. exec — promisified execFile with a hard timeout
 * ========================================================================== */

/** Mirrors TIMEOUTS in apps/worker/src/pipeline.ts. */
const TIMEOUTS = {
  ffprobe: 30_000,
  ffmpegPoster: 60_000,
  ffmpegTranscode: 1_200_000, // 20 min — the bank holds long MOVs
} as const;

function run(file: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args as string[],
      { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const timedOut = error.killed === true;
          const tail = String(stderr).split("\n").slice(-6).join(" ").trim();
          reject(
            new Error(
              `${path.basename(file)} ${timedOut ? `timed out after ${timeoutMs}ms` : `failed (${error.code ?? error.signal})`}: ${tail.slice(0, 400)}`,
            ),
          );
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/* ========================================================================== *
 * 7. Handlers
 * ========================================================================== */

/** Cap on the page raster: 2048 is the `large` target, 6× guards tiny pages. */
const PDF_TARGET_EDGE = 2048;
const PDF_MAX_SCALE = 6;

/**
 * PDF and AI. Illustrator ≥ 9 writes a PDF-compatible stream, so both open
 * with the `application/pdf` magic and render identically.
 *
 * `pages` is only reported for real PDFs: an .ai file's second "page" is
 * Illustrator's private data, not something a user would call a page.
 */
async function pdfPreviews(localPath: string, isIllustrator: boolean): Promise<PreviewResult> {
  const mupdf = await loadMuPdf();
  const bytes = await readFile(localPath);

  let doc: import("mupdf").Document | undefined;
  try {
    doc = mupdf.Document.openDocument(bytes, "application/pdf");
  } catch (err) {
    if (isIllustrator) {
      // Pre-v9 / EPS-flavoured .ai has no PDF stream. Nothing open-source
      // renders it without Ghostscript — an honest 'none', not a failure.
      return {
        handler: "ai",
        renditions: [],
        patch: {},
        reason: `not PDF-compatible Illustrator artwork (${(err as Error).message})`,
      };
    }
    throw err;
  }

  try {
    const pageCount = doc.countPages();
    if (pageCount < 1) {
      return { handler: isIllustrator ? "ai" : "pdf", renditions: [], patch: {}, reason: "document has no pages" };
    }
    const page = doc.loadPage(0);
    try {
      const [x0, y0, x1, y1] = page.getBounds();
      const widthPt = Math.abs(x1 - x0);
      const heightPt = Math.abs(y1 - y0);
      const scale = Math.min(PDF_MAX_SCALE, Math.max(0.1, PDF_TARGET_EDGE / Math.max(widthPt, heightPt, 1)));
      // alpha=false → the page is composited over white, which is what a
      // reader shows; showExtras=true keeps annotations/widgets visible.
      const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
      let png: Buffer;
      try {
        png = Buffer.from(pixmap.asPNG());
      } finally {
        pixmap.destroy();
      }
      const raster = await rasterise({ data: png });
      return {
        handler: isIllustrator ? "ai" : "pdf",
        renditions: raster.renditions,
        patch: {
          width: raster.width,
          height: raster.height,
          dominantColors: raster.dominantColors,
          ...(isIllustrator ? {} : { pages: pageCount }),
        },
      };
    } finally {
      page.destroy();
    }
  } finally {
    doc.destroy();
  }
}

/* -------------------------------------------------------------------------- */

interface ZipEntryMatch {
  name: string;
  buffer: Buffer;
}

/**
 * Hard ceiling on ONE decompressed zip entry (Office thumbnails are ~10-80 KB
 * and app.xml is ~1 KB, so 32 MB is orders of magnitude of headroom).
 *
 * ⚠ SECURITY — this is the zip-bomb guard, not a tuning knob. `wanted` only
 * ever matches two tiny, fixed entry names, but a hostile .pptx can declare
 * `docProps/thumbnail.jpeg` with a 10 GB inflated payload; without a cap the
 * `Buffer.concat` below would OOM the whole Node process. Enforced twice:
 * against the central directory's `uncompressedSize` (cheap, no inflation)
 * AND against the bytes actually seen (a crafted archive can lie about it).
 */
const ZIP_ENTRY_MAX_BYTES = 32 * 1024 * 1024;
/** Total across every matched entry — one archive can only cost this much. */
const ZIP_TOTAL_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Read the entries of a ZIP whose names satisfy `wanted`, in one pass.
 * yauzl streams from the central directory, so a 63MB .pptx costs a seek and
 * the two small entries we actually want — never a full decompress.
 *
 * Nothing is ever written to disk here (the buffers stay in memory and are
 * handed straight to sharp), so zip-slip has no target — and `wanted` is a
 * pair of anchored, exact-name matchers regardless. Over-sized entries are
 * SKIPPED rather than fatal: a bomb in the thumbnail slot degrades the asset
 * to derive_status='none', it does not fail the run.
 */
function readZipEntries(zipPath: string, wanted: (name: string) => boolean): Promise<ZipEntryMatch[]> {
  const yauzl = requireLazy<typeof import("yauzl")>("yauzl");
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (openErr, zip) => {
      if (openErr || !zip) return reject(openErr ?? new Error("not a readable zip"));
      const out: ZipEntryMatch[] = [];
      let budget = ZIP_TOTAL_MAX_BYTES;
      zip.on("error", reject);
      zip.on("end", () => resolve(out));
      zip.on("entry", (entry) => {
        if (!wanted(entry.fileName)) return zip.readEntry();
        const cap = Math.min(ZIP_ENTRY_MAX_BYTES, budget);
        // Declared size first — refuse before a single byte is inflated.
        if (Number(entry.uncompressedSize) > cap) {
          console.warn(
            `[previews] skipping ${entry.fileName}: declares ${entry.uncompressedSize} bytes (cap ${cap})`,
          );
          return zip.readEntry();
        }
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) return reject(streamErr ?? new Error(`cannot read ${entry.fileName}`));
          const chunks: Buffer[] = [];
          let seen = 0;
          let aborted = false;
          stream.on("data", (c: Buffer) => {
            if (aborted) return;
            seen += c.length;
            if (seen > cap) {
              // The central directory lied. Stop inflating immediately.
              aborted = true;
              chunks.length = 0;
              stream.destroy();
              console.warn(`[previews] skipping ${entry.fileName}: exceeded ${cap} bytes while inflating`);
              zip.readEntry();
              return;
            }
            chunks.push(c);
          });
          stream.on("error", (err) => {
            if (aborted) return; // our own destroy()
            reject(err);
          });
          stream.on("end", () => {
            if (aborted) return;
            budget -= seen;
            out.push({ name: entry.fileName, buffer: Buffer.concat(chunks) });
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

/** `docProps/thumbnail.jpeg` (also .jpg/.png) — Office's own slide-1 render. */
const OOXML_THUMBNAIL_RE = /^docProps\/thumbnail\.(jpe?g|png)$/i;
const OOXML_APP_XML = "docprops/app.xml";

/**
 * PPTX / DOCX / XLSX. Renders only when the file carries Office's embedded
 * thumbnail; otherwise there is no layout engine in reach and we return a
 * reason so the caller records derive_status='none'. The page/slide count is
 * recovered either way.
 */
async function ooxmlPreviews(localPath: string): Promise<PreviewResult> {
  const entries = await readZipEntries(
    localPath,
    (name) => OOXML_THUMBNAIL_RE.test(name) || name.toLowerCase() === OOXML_APP_XML,
  );
  const appXml = entries.find((e) => e.name.toLowerCase() === OOXML_APP_XML);
  const pages = appXml ? parseOoxmlPageCount(appXml.buffer.toString("utf8")) : undefined;
  const patch: PreviewPatch = pages !== undefined ? { pages } : {};

  const thumb = entries.find((e) => OOXML_THUMBNAIL_RE.test(e.name));
  if (!thumb) {
    return {
      handler: "ooxml",
      renditions: [],
      patch,
      reason:
        "no docProps/thumbnail.* in the package — Office was not asked to save a thumbnail, " +
        "and rendering a slide needs a layout engine (LibreOffice) we deliberately do not ship",
    };
  }

  const raster = await rasterise({ data: thumb.buffer });
  return {
    handler: "ooxml",
    renditions: raster.renditions,
    patch: { ...patch, width: raster.width, height: raster.height, dominantColors: raster.dominantColors },
  };
}

/* -------------------------------------------------------------------------- */

/**
 * PSD/PSB via ag-psd. `useImageData` returns the flattened composite as raw
 * RGBA — no canvas, no native module. Layer pixels are skipped: we only ever
 * want the composite, and a 400MB layered file would otherwise be fully
 * decoded. Files saved with "Maximize Compatibility" off carry no composite;
 * the (much smaller) thumbnail resource is the fallback.
 */
async function psdPreviews(localPath: string): Promise<PreviewResult> {
  const { readPsd } = loadAgPsd();
  const bytes = await readFile(localPath);
  const psd = readPsd(bytes, {
    useImageData: true,
    useRawThumbnail: true,
    skipLayerImageData: true,
    skipCompositeImageData: false,
    skipThumbnail: false,
  });

  if (psd.imageData) {
    const { width, height, data } = psd.imageData;
    const raster = await rasterise({
      data: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
      raw: { width, height, channels: 4 },
    });
    return {
      handler: "psd",
      renditions: raster.renditions,
      // Canvas size from the PSD header beats the raster's (identical, but
      // authoritative if a future code path ever downsamples the composite).
      patch: { width: psd.width, height: psd.height, dominantColors: raster.dominantColors },
    };
  }

  // The thumbnail lives on the image-resources block (resource 1036) and is
  // JPEG-encoded; `useRawThumbnail` hands us those bytes instead of a canvas.
  const thumbnailRaw = psd.imageResources?.thumbnailRaw;
  if (thumbnailRaw?.data.byteLength) {
    const jpeg = thumbnailRaw.data;
    const raster = await rasterise({ data: Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength) });
    return {
      handler: "psd",
      renditions: raster.renditions,
      patch: { width: psd.width, height: psd.height, dominantColors: raster.dominantColors },
    };
  }

  return {
    handler: "psd",
    renditions: [],
    patch: { width: psd.width, height: psd.height },
    reason: "PSD carries neither a composite image nor a thumbnail resource (saved without Maximize Compatibility)",
  };
}

/* -------------------------------------------------------------------------- */

/** Ignore icons and colour swatches when hunting for an INDD page preview. */
const INDD_MIN_EDGE = 64;

/**
 * INDD/INDT — the accepted gap in PLAN.md Part 2 ("no OSS renderer"), reduced
 * to a best effort: InDesign stores page previews as JPEGs inside the file, so
 * we scan for structurally complete ones (see scanEmbeddedJpegs) and take the
 * largest. What comes back is genuine document imagery at whatever size
 * InDesign chose to embed — typically small, but a real picture instead of a
 * format badge. When the file was saved with previews off, nothing is found
 * and the caller records derive_status='none'.
 */
async function inddPreviews(localPath: string): Promise<PreviewResult> {
  const bytes = await readFile(localPath);
  const candidates = scanEmbeddedJpegs(bytes);

  let best: { buffer: Buffer; width: number; height: number } | undefined;
  for (const { start, end } of candidates) {
    const slice = bytes.subarray(start, end);
    try {
      const meta = await sharp(slice).metadata();
      const width = meta.width ?? 0;
      const height = meta.height ?? 0;
      if (width < INDD_MIN_EDGE || height < INDD_MIN_EDGE) continue;
      if (!best || width * height > best.width * best.height) {
        best = { buffer: Buffer.from(slice), width, height };
      }
    } catch {
      // Not actually decodable — skip it, that is what "best effort" means.
    }
  }

  if (!best) {
    return {
      handler: "indd",
      renditions: [],
      patch: {},
      reason: `no complete embedded JPEG preview found (${candidates.length} candidate stream(s) scanned)`,
    };
  }

  const raster = await rasterise({ data: best.buffer });
  return {
    handler: "indd",
    renditions: raster.renditions,
    patch: { width: raster.width, height: raster.height, dominantColors: raster.dominantColors },
  };
}

/* -------------------------------------------------------------------------- */

/**
 * Video: ffprobe for the facts, one poster frame at ~2s through the sharp
 * chain (so a video gets the same thumb/preview/large as a still), plus a
 * 720p H.264 `video_preview` the lightbox can actually play —
 * `+faststart` so playback starts before the whole file arrives and byte-range
 * requests work from the first byte (PLAN: plain MP4, no HLS).
 */
async function videoPreviews(localPath: string, workDir: string): Promise<PreviewResult> {
  const probe = parseProbe(await run(ffprobeBin(), probeArgs(localPath), TIMEOUTS.ffprobe));
  if (!probe.hasVideo) {
    // A "video/*" container with an audio-only stream: treat it as audio.
    return audioPreviews(localPath, workDir);
  }

  const posterPath = path.join(workDir, "poster.jpg");
  await run(
    ffmpegBin(),
    ["-y", "-ss", String(posterTimestamp(probe.durationSeconds)), "-i", localPath, "-frames:v", "1", "-q:v", "3", posterPath],
    TIMEOUTS.ffmpegPoster,
  );
  const posterBytes = await readFile(posterPath);
  const posterMeta = await sharp(posterBytes).metadata();
  const raster = await rasterise({ data: posterBytes });

  const previewPath = path.join(workDir, "video_preview.mp4");
  await run(
    ffmpegBin(),
    [
      "-y", "-i", localPath,
      "-c:v", "libx264", "-preset", "medium", "-crf", "23",
      // Cap the height at 720 and force even dimensions (libx264 requires it).
      // The inner quotes belong to ffmpeg's filter parser — execFile means no
      // shell is involved, so nothing else eats them.
      "-vf", "scale=-2:'min(720,ih)'",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k",
      "-movflags", "+faststart",
      previewPath,
    ],
    TIMEOUTS.ffmpegTranscode,
  );
  const previewBytes = await readFile(previewPath);

  return {
    handler: "video",
    renditions: [
      ...raster.renditions,
      { kind: "poster", buffer: posterBytes, ext: "jpg", mime: "image/jpeg", width: posterMeta.width ?? null, height: posterMeta.height ?? null },
      { kind: "video_preview", buffer: previewBytes, ext: "mp4", mime: "video/mp4", width: null, height: null },
    ],
    patch: {
      // Container truth beats the poster: rotation-corrected display size.
      width: probe.width ?? raster.width,
      height: probe.height ?? raster.height,
      durationS: probe.durationSeconds,
      dominantColors: raster.dominantColors,
    },
  };
}

function probeArgs(mediaPath: string): string[] {
  return ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", mediaPath];
}

/**
 * Audio: a brand-navy waveform PNG (#212C40 — docs/design-reference/
 * design-tokens.md) plus an MP3 preview. Included because ffmpeg-static is
 * already here and the lightbox already renders `waveformUrl`/`audioUrl`
 * (lib/assets/queries.ts) — but note the local bank holds no audio, so this
 * branch is the one path in this module that no test asset exercises.
 */
async function audioPreviews(localPath: string, workDir: string): Promise<PreviewResult> {
  const probe = parseProbe(await run(ffprobeBin(), probeArgs(localPath), TIMEOUTS.ffprobe));

  const waveformPath = path.join(workDir, "waveform.png");
  await run(
    ffmpegBin(),
    ["-y", "-i", localPath, "-filter_complex", "showwavespic=s=1200x300:colors=#212C40", "-frames:v", "1", waveformPath],
    TIMEOUTS.ffmpegPoster,
  );
  const waveformBytes = await readFile(waveformPath);

  const mp3Path = path.join(workDir, "audio_preview.mp3");
  await run(ffmpegBin(), ["-y", "-i", localPath, "-c:a", "libmp3lame", "-q:a", "5", mp3Path], TIMEOUTS.ffmpegTranscode);
  const mp3Bytes = await readFile(mp3Path);

  return {
    handler: "audio",
    renditions: [
      { kind: "waveform", buffer: waveformBytes, ext: "png", mime: "image/png", width: 1200, height: 300 },
      { kind: "audio_preview", buffer: mp3Bytes, ext: "mp3", mime: "audio/mpeg", width: null, height: null },
    ],
    patch: { durationS: probe.durationSeconds },
  };
}

/** Plain rasters — included so the backfill can repair any image asset too. */
async function imagePreviews(localPath: string): Promise<PreviewResult> {
  const raster = await rasterise({ data: await readFile(localPath) });
  return {
    handler: "image",
    renditions: raster.renditions,
    patch: { width: raster.width, height: raster.height, dominantColors: raster.dominantColors },
  };
}

/* ========================================================================== *
 * 8. Entry point
 * ========================================================================== */

/**
 * Produce every rendition this format can yield, in memory.
 *
 * @param localPath Absolute path to the original. MUST keep the original file
 *                  extension — dispatch is extension-aware, because upstream
 *                  MIME types lie about Adobe formats.
 * @param mime      The asset's stored MIME type (a hint, not the truth).
 * @param assetId   Only used to name the scratch directory, so a crashed run
 *                  leaves a traceable temp folder behind.
 *
 * Never throws for "this format simply has no preview" — that returns an empty
 * `renditions` array plus a `reason` (caller → derive_status='none'). A thrown
 * error means the pipeline genuinely broke (caller → derive_status='failed').
 */
export async function generatePreviews(
  localPath: string,
  mime: string,
  assetId: string,
): Promise<PreviewResult> {
  const handler = resolvePreviewHandler(mime, localPath);

  if (handler === "unsupported") {
    return {
      handler,
      renditions: [],
      patch: {},
      reason: `no preview path for ${mime || "unknown mime"} (${path.extname(localPath) || "no extension"})`,
    };
  }

  // Only the ffmpeg handlers need scratch space; the rest are pure in-memory.
  const needsWorkDir = handler === "video" || handler === "audio";
  let workDir: string | undefined;
  try {
    if (needsWorkDir) {
      const safeId = assetId.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 36) || "asset";
      workDir = await mkdtemp(path.join(tmpdir(), `kps-dam-prev-${safeId}-`));
    }
    switch (handler) {
      case "pdf":
        return await pdfPreviews(localPath, false);
      case "ai":
        return await pdfPreviews(localPath, true);
      case "ooxml":
        return await ooxmlPreviews(localPath);
      case "psd":
        return await psdPreviews(localPath);
      case "indd":
        return await inddPreviews(localPath);
      case "video":
        return await videoPreviews(localPath, workDir!);
      case "audio":
        return await audioPreviews(localPath, workDir!);
      case "image":
        return await imagePreviews(localPath);
      default: {
        // Unreachable: DISPATCH_TABLE and PreviewHandlerName are one union and
        // 'unsupported' returned above. Kept so adding a handler name without
        // a case here is a compile error, not a silent undefined.
        const exhaustive: never = handler;
        throw new Error(`unhandled preview handler ${String(exhaustive)}`);
      }
    }
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

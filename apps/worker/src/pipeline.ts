/**
 * Derivative pipeline — typed dispatch by mime/extension to per-format handlers.
 * Implements PLAN.md Part 3 §"Derivative pipeline".
 *
 * Design rule enforced throughout this file: PLANNING IS PURE, EXECUTION IS THIN.
 * Everything up to the "HANDLERS" section — the dispatch table, rendition plans,
 * hash/color math, external-command argument builders, and output parsers — is
 * pure and unit-testable without sharp fixtures or any media binary installed.
 * The handlers themselves are thin IO shells that feed pure plans into `sharp`
 * or `ctx.exec` and collect results.
 *
 * Renditions produced (superset of Bynder's 640/1024 derivatives):
 *   thumb    480px WebP  — grid thumbnail
 *   preview 1200px WebP  — lightbox
 *   large   2048px JPEG  — "large" download
 * plus format-specific extras (pdf_preview, poster, video_preview, waveform,
 * audio_preview) and a `placeholder` marker when no visual derivative exists.
 */

import { execFile } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

/* ========================================================================== *
 * Exec — promisified execFile with a hard timeout.
 *
 * Every shell-out in the pipeline goes through this wrapper so that a hung
 * LibreOffice or a pathological ffmpeg input can never wedge the worker: the
 * process is SIGKILLed at the deadline and the job fails loudly (SQS redrive
 * then routes the poison message to the DLQ — see index.ts).
 * ========================================================================== */

export interface ExecOptions {
  /** Hard wall-clock limit; the child is SIGKILLed when exceeded. */
  timeoutMs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Cap on captured stdout/stderr, bytes. Tool output here is small (JSON/text). */
  maxBuffer?: number;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
}

export type Exec = (file: string, args: readonly string[], opts?: ExecOptions) => Promise<ExecResult>;

export class ExecError extends Error {
  constructor(
    message: string,
    readonly file: string,
    readonly args: readonly string[],
    readonly code: number | string | null,
    readonly timedOut: boolean,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'ExecError';
  }
}

export const DEFAULT_EXEC_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

function excerpt(s: string, max = 2_000): string {
  return s.length > max ? `${s.slice(0, max)}… (${s.length - max} more chars)` : s;
}

/** Build an `Exec` with defaults; handlers receive one via `HandlerContext`. */
export function createExec(defaults: ExecOptions = {}): Exec {
  return (file, args, opts = {}) =>
    new Promise<ExecResult>((resolve, reject) => {
      const timeoutMs = opts.timeoutMs ?? defaults.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
      execFile(
        file,
        args as string[],
        {
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: opts.maxBuffer ?? defaults.maxBuffer ?? DEFAULT_MAX_BUFFER,
          cwd: opts.cwd ?? defaults.cwd,
          env: opts.env ?? defaults.env,
        },
        (error, stdout, stderr) => {
          if (error) {
            // Node marks a timeout kill as killed=true with our killSignal.
            const timedOut = error.killed === true && error.signal === 'SIGKILL';
            reject(
              new ExecError(
                `${file} ${timedOut ? `timed out after ${timeoutMs}ms` : `failed (${error.code ?? error.signal})`}: ${excerpt(stderr)}`,
                file,
                args,
                error.code ?? null,
                timedOut,
                stderr,
              ),
            );
            return;
          }
          resolve({ stdout, stderr });
        },
      );
    });
}

/** Per-tool timeout budget (ms). SQS visibility timeout must exceed the sum of
 *  the worst-case chain — see the TODO in index.ts about visibility heartbeats. */
export const TIMEOUTS = {
  exiftool: 30_000,
  pdfinfo: 30_000,
  pdftoppm: 120_000,
  imagemagick: 120_000,
  ghostscript: 120_000,
  soffice: 300_000, // LibreOffice cold-start + big PPT decks are slow
  ffprobe: 30_000,
  ffmpegPoster: 60_000,
  ffmpegTranscode: 1_200_000, // 20 min: 667 videos incl. long MOVs (PLAN Part 1)
} as const;

/* ========================================================================== *
 * Public pipeline types (the contract with index.ts / the queue consumer).
 * ========================================================================== */

export interface PipelineInput {
  /** Absolute path of the downloaded original. MUST carry the original file
   *  extension — dispatch is extension-aware (see DISPATCH_TABLE ordering). */
  localPath: string;
  assetId: string;
  mime: string;
}

export interface HandlerContext {
  /** Scratch directory for this job; all rendition files land here. */
  outDir: string;
  /** Shell-out gateway (injectable → handlers are testable with a fake exec). */
  exec: Exec;
}

export type RenditionKind =
  | 'thumb' //          480px WebP grid thumbnail
  | 'preview' //       1200px WebP lightbox preview
  | 'large' //         2048px JPEG large download
  | 'pdf_preview' //   full converted PDF (office documents)
  | 'poster' //        video poster frame, full-resolution JPEG
  | 'video_preview' // 720p H.264 MP4
  | 'waveform' //      audio waveform PNG (brand navy on transparent)
  | 'audio_preview' // MP3 preview
  | 'placeholder'; //  marker: no visual derivative possible (e.g. INDD w/o embedded preview)

/**
 * Asset-level fields discovered while producing renditions, destined for the
 * `assets` row (packages/core schema: w/h, duration, pages, phash,
 * dominant_colors, exif). Carried on `RenditionResult.assetPatch` because the
 * handler contract returns `RenditionResult[]`; the consumer merges patches
 * with `collectAssetPatch()` (later entries win).
 */
export interface AssetPatch {
  width?: number;
  height?: number;
  pages?: number;
  durationSeconds?: number;
  /** 64-bit average-hash as 16 hex chars — dedupe report, PLAN Phase 4. */
  phash?: string;
  /** Hex colors, most dominant first — powers the Bynder-parity color filter. */
  dominantColors?: string[];
  /** exiftool JSON for the original (photography metadata in the lightbox). */
  exif?: Record<string, unknown>;
}

export interface RenditionResult {
  kind: RenditionKind;
  /** Absent for the `placeholder` marker (nothing to upload). */
  localPath?: string;
  contentType?: string;
  width?: number;
  height?: number;
  assetPatch?: AssetPatch;
}

export type Handler = (input: PipelineInput, ctx: HandlerContext) => Promise<RenditionResult[]>;

/* ========================================================================== *
 * PURE — dispatch table.
 * ========================================================================== */

export type HandlerName =
  | 'image'
  | 'heic'
  | 'pdf'
  | 'office'
  | 'psd'
  | 'ai'
  | 'indd'
  | 'video'
  | 'audio'
  | 'placeholder';

export interface DispatchRule {
  handler: HandlerName;
  /** Lower-case extensions including the dot. */
  extensions?: readonly string[];
  /** Exact lower-case mime types. */
  mimes?: readonly string[];
  /** Mime prefixes, e.g. 'video/'. */
  mimePrefixes?: readonly string[];
}

/**
 * Rules are evaluated IN ORDER; a rule matches on extension OR mime OR prefix.
 * Design-format rules sit above the generic ones on purpose: upstream mime
 * sniffing is unreliable for Adobe formats — `.ai` usually arrives as
 * `application/pdf` (it IS pdf-compatible, but wants the Ghostscript path) and
 * `.indd`/`.psd` often arrive as `application/octet-stream`.
 */
export const DISPATCH_TABLE: readonly DispatchRule[] = [
  {
    handler: 'heic',
    extensions: ['.heic', '.heif'],
    mimes: ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'],
  },
  {
    handler: 'psd',
    extensions: ['.psd', '.psb'],
    mimes: ['image/vnd.adobe.photoshop', 'application/x-photoshop', 'application/photoshop'],
  },
  {
    handler: 'ai',
    extensions: ['.ai'],
    mimes: ['application/illustrator', 'application/vnd.adobe.illustrator'],
  },
  {
    handler: 'indd',
    extensions: ['.indd', '.indt'],
    mimes: ['application/x-indesign'],
  },
  {
    handler: 'pdf',
    extensions: ['.pdf'],
    mimes: ['application/pdf'],
  },
  {
    handler: 'office',
    extensions: [
      '.doc', '.docx', '.dot', '.dotx', '.rtf', '.odt',
      '.ppt', '.pptx', '.pps', '.ppsx', '.pot', '.potx', '.odp',
      '.xls', '.xlsx', '.ods',
    ],
    mimes: ['application/msword', 'application/vnd.ms-powerpoint', 'application/vnd.ms-excel', 'application/rtf'],
    mimePrefixes: [
      'application/vnd.openxmlformats-officedocument.',
      'application/vnd.oasis.opendocument.',
    ],
  },
  {
    handler: 'video',
    extensions: ['.mp4', '.mov', '.m4v', '.avi', '.webm', '.mkv', '.mpg', '.mpeg', '.wmv'],
    mimePrefixes: ['video/'],
  },
  {
    handler: 'audio',
    extensions: ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.aif', '.aiff'],
    mimePrefixes: ['audio/'],
  },
  {
    handler: 'image',
    extensions: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.tif', '.tiff', '.bmp', '.svg', '.avif'],
    mimePrefixes: ['image/'],
  },
  // Anything else (ZIP, fonts, …) → placeholder card in the UI.
  // TODO(phase-2): font-specimen rendering would be a nice touch for the
  // "Font" asset sub-type (brand typefaces are first-class assets in the bank).
];

export function resolveHandlerName(mime: string, filenameOrPath: string): HandlerName {
  const ext = path.extname(filenameOrPath).toLowerCase();
  const m = mime.trim().toLowerCase();
  for (const rule of DISPATCH_TABLE) {
    if (rule.extensions?.includes(ext)) return rule.handler;
    if (rule.mimes?.includes(m)) return rule.handler;
    if (rule.mimePrefixes?.some((p) => m.startsWith(p))) return rule.handler;
  }
  return 'placeholder';
}

/* ========================================================================== *
 * PURE — image rendition planning.
 * ========================================================================== */

export interface ImageRenditionPlan {
  kind: Extract<RenditionKind, 'thumb' | 'preview' | 'large'>;
  /** Longest-edge bound; `fitInside` never enlarges. */
  maxEdge: number;
  format: 'webp' | 'jpeg';
  contentType: string;
  quality: number;
  filename: string;
  /** Expected output dimensions given the source (informational / testable). */
  width: number;
  height: number;
}

export const IMAGE_RENDITION_SPECS = [
  { kind: 'thumb', maxEdge: 480, format: 'webp', contentType: 'image/webp', quality: 78, filename: 'thumb.webp' },
  { kind: 'preview', maxEdge: 1200, format: 'webp', contentType: 'image/webp', quality: 80, filename: 'preview.webp' },
  { kind: 'large', maxEdge: 2048, format: 'jpeg', contentType: 'image/jpeg', quality: 85, filename: 'large.jpg' },
] as const;

/** Scale (w,h) to fit inside a square of `maxEdge`, never enlarging. */
export function fitInside(width: number, height: number, maxEdge: number): { width: number; height: number } {
  if (width <= maxEdge && height <= maxEdge) return { width, height };
  const scale = maxEdge / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** EXIF orientations 5–8 are the transposed ones: after auto-orient, w/h swap. */
export function orientedDimensions(width: number, height: number, orientation?: number): { width: number; height: number } {
  return orientation !== undefined && orientation >= 5 ? { width: height, height: width } : { width, height };
}

/**
 * All three renditions are always planned, even for sources smaller than the
 * target (Bynder parity: every asset exposes the same variant set; the resize
 * simply caps at source size).
 */
export function planImageRenditions(srcWidth: number, srcHeight: number): ImageRenditionPlan[] {
  return IMAGE_RENDITION_SPECS.map((spec) => ({
    ...spec,
    ...fitInside(srcWidth, srcHeight, spec.maxEdge),
  }));
}

/* ========================================================================== *
 * PURE — perceptual hash (average hash) and dominant colors.
 * ========================================================================== */

export const PHASH_EDGE = 8;

/**
 * DCT-free average hash over an 8×8 grayscale reduction: bit i is 1 when pixel
 * i is brighter than the mean. 64 bits → 16 hex chars, MSB-first row-major.
 * Near-duplicates land within a small Hamming distance (dedupe report, Phase 4).
 */
export function averageHash(gray: Uint8Array | Buffer): string {
  const n = PHASH_EDGE * PHASH_EDGE;
  if (gray.length !== n) {
    throw new RangeError(`averageHash expects ${n} grayscale pixels, got ${gray.length}`);
  }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += gray[i]!;
  const mean = sum / n;

  let hex = '';
  for (let byteIndex = 0; byteIndex < n / 8; byteIndex++) {
    let byte = 0;
    for (let bit = 0; bit < 8; bit++) {
      byte = (byte << 1) | (gray[byteIndex * 8 + bit]! > mean ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

/** Hamming distance between two averageHash hex strings (0 = identical). */
export function phashDistance(a: string, b: string): number {
  if (a.length !== b.length) throw new RangeError('phash length mismatch');
  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    let xor = parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16);
    while (xor) {
      distance += xor & 1;
      xor >>= 1;
    }
  }
  return distance;
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export const PALETTE_EDGE = 4;
export const PALETTE_MAX_COLORS = 5;

/**
 * Naive palette from a tiny RGB downsample: quantize each channel to 6 levels,
 * count buckets, return the most frequent as hex, most common first.
 * Good enough for the Bynder color-filter parity; revisit with a proper
 * median-cut if filter quality disappoints. Input: packed RGB triples.
 */
export function paletteFromRaw(rgb: Uint8Array | Buffer, maxColors = PALETTE_MAX_COLORS): string[] {
  if (rgb.length % 3 !== 0) throw new RangeError('paletteFromRaw expects packed RGB triples');
  const step = 51; // 255 / 5 → 6 levels per channel
  const quantize = (v: number) => Math.min(255, Math.round(v / step) * step);
  const counts = new Map<string, number>();
  for (let i = 0; i < rgb.length; i += 3) {
    const key = rgbToHex(quantize(rgb[i]!), quantize(rgb[i + 1]!), quantize(rgb[i + 2]!));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxColors)
    .map(([hex]) => hex);
}

/* ========================================================================== *
 * PURE — external-command argument builders + output parsers.
 * Testable as plain string arrays; no shell is ever involved (execFile),
 * so no quoting/escaping concerns.
 * ========================================================================== */

/** Debian bookworm ships ImageMagick 6 → the CLI is `convert`. Switch to
 *  'magick' if/when the base image moves to IM7. */
export const IMAGEMAGICK_BIN = 'convert';

export function buildExiftoolJsonArgs(filePath: string): string[] {
  // -n = numeric values (machine-readable GPS etc.), single-element JSON array.
  return ['-json', '-n', filePath];
}

export function buildInddPageImageArgs(inddPath: string, outDir: string): string[] {
  // InDesign embeds an XMP preview (PageImage); -b -w! writes the binary tag to
  // `${outDir}/<basename>-page.jpg` without piping binary through stdout.
  return ['-b', '-PageImage', '-w!', `${outDir}/%f-page.jpg`, inddPath];
}

export function buildPdfinfoArgs(pdfPath: string): string[] {
  return [pdfPath];
}

export function parsePdfPageCount(pdfinfoStdout: string): number | undefined {
  const match = /^Pages:\s+(\d+)\s*$/m.exec(pdfinfoStdout);
  return match ? Number(match[1]) : undefined;
}

export function buildPdftoppmArgs(pdfPath: string, outPrefix: string): string[] {
  // Page 1 only; -singlefile → exactly `${outPrefix}.png` (no -NN suffix).
  // 150dpi rasterises an A4 to ~1750px — comfortably above the 1200 preview.
  return ['-png', '-f', '1', '-l', '1', '-singlefile', '-r', '150', '-cropbox', pdfPath, outPrefix];
}

export function buildSofficeConvertArgs(inputPath: string, outDir: string): string[] {
  return [
    '--headless', '--invisible', '--nodefault', '--nolockcheck', '--nologo', '--norestore',
    // Per-job profile dir: concurrent conversions must not fight over the
    // profile lock, and the non-root worker has no writable shared profile.
    `-env:UserInstallation=file://${outDir}/.lo-profile`,
    '--convert-to', 'pdf', '--outdir', outDir,
    inputPath,
  ];
}

export function buildMagickPsdFlattenArgs(psdPath: string, outPngPath: string): string[] {
  // `[0]` selects the merged composite; -flatten guards PSDs saved without one.
  return [`${psdPath}[0]`, '-flatten', '-colorspace', 'sRGB', outPngPath];
}

export function buildGhostscriptArgs(aiPath: string, outPngPath: string): string[] {
  return [
    '-dSAFER', '-dBATCH', '-dNOPAUSE',
    '-sDEVICE=png16m', '-r150',
    '-dFirstPage=1', '-dLastPage=1',
    `-sOutputFile=${outPngPath}`,
    aiPath,
  ];
}

export function buildFfprobeArgs(mediaPath: string): string[] {
  return ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', mediaPath];
}

export interface FfprobeSummary {
  durationSeconds?: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
}

export function parseFfprobe(stdoutJson: string): FfprobeSummary {
  const doc = JSON.parse(stdoutJson) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      duration?: string;
    }>;
  };
  const video = doc.streams?.find((s) => s.codec_type === 'video');
  const audio = doc.streams?.find((s) => s.codec_type === 'audio');
  const duration = Number(doc.format?.duration ?? video?.duration ?? audio?.duration);
  // TODO(phase-2): read side_data rotation for phone footage and swap w/h;
  // ffmpeg itself auto-rotates output, so only the reported dims are affected.
  return {
    durationSeconds: Number.isFinite(duration) ? duration : undefined,
    width: video?.width,
    height: video?.height,
    videoCodec: video?.codec_name,
    audioCodec: audio?.codec_name,
  };
}

export const POSTER_SECONDS = 2;

/** Poster at 2s per PLAN; halfway point for clips too short to have a 2s mark. */
export function posterTimestamp(durationSeconds: number | undefined): number {
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return durationSeconds > POSTER_SECONDS * 2 ? POSTER_SECONDS : durationSeconds / 2;
}

export function buildPosterArgs(videoPath: string, atSeconds: number, outJpegPath: string): string[] {
  // -ss before -i = fast keyframe seek; -q:v 3 ≈ visually lossless JPEG.
  return ['-y', '-ss', String(atSeconds), '-i', videoPath, '-frames:v', '1', '-q:v', '3', outJpegPath];
}

export function buildVideoPreviewArgs(videoPath: string, outMp4Path: string): string[] {
  return [
    '-y', '-i', videoPath,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '23',
    // Cap height at 720, keep aspect, force even dims (libx264 requirement).
    // The inner quotes are consumed by ffmpeg's own filter parser (no shell here).
    '-vf', "scale=-2:'min(720,ih)'",
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    // +faststart moves the moov atom up front → instant playback + CloudFront
    // range requests work from byte one (PLAN: no HLS, plain MP4).
    '-movflags', '+faststart',
    outMp4Path,
  ];
}

export function buildWaveformArgs(audioPath: string, outPngPath: string): string[] {
  // Brand navy (#212C40 — docs/design-reference/design-tokens.md) on transparent.
  return [
    '-y', '-i', audioPath,
    '-filter_complex', 'showwavespic=s=1200x300:colors=#212C40',
    '-frames:v', '1',
    outPngPath,
  ];
}

export function buildAudioPreviewArgs(audioPath: string, outMp3Path: string): string[] {
  return ['-y', '-i', audioPath, '-c:a', 'libmp3lame', '-q:a', '5', outMp3Path];
}

/* ========================================================================== *
 * HANDLERS — thin IO shells over the pure planning above.
 * ========================================================================== */

/**
 * Images (JPEG/PNG/TIFF/WebP/… and every raster chained from other handlers).
 *  - `.rotate()` with no args applies the EXIF Orientation tag (auto-orient).
 *  - CMYK sources (the Print Artwork assets!) are converted to sRGB through the
 *    embedded ICC profile — libvips performs an icc_transform when a profile is
 *    present; `toColourspace('srgb')` makes the target space explicit.
 *  - Emits thumb/preview/large + pHash + dominant colors + EXIF + dimensions.
 */
export const imageHandler: Handler = async (input, ctx) => {
  await mkdir(ctx.outDir, { recursive: true });

  const base = () => sharp(input.localPath).rotate().toColourspace('srgb');

  const meta = await sharp(input.localPath).metadata();
  const { width: srcWidth, height: srcHeight } = orientedDimensions(
    meta.width ?? 0,
    meta.height ?? 0,
    meta.orientation,
  );

  // Renditions.
  const renditions: RenditionResult[] = [];
  for (const plan of planImageRenditions(srcWidth, srcHeight)) {
    const outPath = path.join(ctx.outDir, plan.filename);
    let chain = base().resize({
      width: plan.maxEdge,
      height: plan.maxEdge,
      fit: 'inside',
      withoutEnlargement: true,
    });
    chain =
      plan.format === 'webp'
        ? chain.webp({ quality: plan.quality })
        : chain.jpeg({ quality: plan.quality, mozjpeg: true });
    const info = await chain.toFile(outPath);
    renditions.push({
      kind: plan.kind,
      localPath: outPath,
      contentType: plan.contentType,
      width: info.width,
      height: info.height,
    });
  }

  // pHash: 8×8 grayscale raw → inline average hash (no DCT, PLAN §pipeline).
  const { data: grayPixels } = await base()
    .removeAlpha()
    .greyscale()
    .resize(PHASH_EDGE, PHASH_EDGE, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const phash = averageHash(grayPixels);

  // Dominant colors: sharp stats dominant + a coarse palette for the filter.
  const stats = await base().stats();
  const { data: palettePixels } = await base()
    .removeAlpha()
    .resize(PALETTE_EDGE, PALETTE_EDGE, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const dominant = rgbToHex(stats.dominant.r, stats.dominant.g, stats.dominant.b);
  const dominantColors = [dominant, ...paletteFromRaw(palettePixels).filter((c) => c !== dominant)];

  // EXIF via exiftool — best-effort: a corrupt maker-note must not fail the job.
  let exif: Record<string, unknown> | undefined;
  try {
    const { stdout } = await ctx.exec('exiftool', buildExiftoolJsonArgs(input.localPath), {
      timeoutMs: TIMEOUTS.exiftool,
    });
    exif = (JSON.parse(stdout) as Record<string, unknown>[])[0];
  } catch {
    // Tolerated; the lightbox simply shows no EXIF block for this asset.
  }

  renditions[0]!.assetPatch = { width: srcWidth, height: srcHeight, phash, dominantColors, exif };
  return renditions;
};

/**
 * HEIC/HEIF (38 originals in the bank). Same path as images — sharp decodes
 * HEIC here because the Docker image compiles it against Debian's libvips,
 * which links libheif (npm's prebuilt sharp deliberately excludes HEVC decode).
 * The Dockerfile smoke test guarantees this at build time.
 */
export const heicHandler: Handler = async (input, ctx) => {
  try {
    return await imageHandler(input, ctx);
  } catch (err) {
    // TODO(phase-2): fallback shell-out to `heif-convert` (libheif-examples,
    // would need adding to the Dockerfile) for exotic variants — multi-image
    // containers, 10-bit — then re-enter imageHandler on the converted PNG.
    throw err;
  }
};

/** PDF: pdftoppm page 1 → raster → image chain; page count via pdfinfo. */
export const pdfHandler: Handler = async (input, ctx) => {
  await mkdir(ctx.outDir, { recursive: true });

  let pages: number | undefined;
  try {
    const { stdout } = await ctx.exec('pdfinfo', buildPdfinfoArgs(input.localPath), {
      timeoutMs: TIMEOUTS.pdfinfo,
    });
    pages = parsePdfPageCount(stdout);
  } catch {
    // Page count is cosmetic — never fail the job over it.
  }

  const rasterPrefix = path.join(ctx.outDir, 'page1');
  await ctx.exec('pdftoppm', buildPdftoppmArgs(input.localPath, rasterPrefix), {
    timeoutMs: TIMEOUTS.pdftoppm,
  });

  const results = await imageHandler({ ...input, localPath: `${rasterPrefix}.png`, mime: 'image/png' }, ctx);
  // The chained image patch describes the page-1 raster; keep pHash/colors
  // (useful for visual search) but the raster's EXIF is meaningless noise.
  // TODO(phase-2): exiftool on the PDF itself (author/title/producer metadata).
  results[0]!.assetPatch = { ...results[0]!.assetPatch, exif: undefined, pages };
  return results;
};

/**
 * Office (PPT 189, DOCX few, per audit): LibreOffice → PDF, then the PDF chain.
 * The converted PDF itself ships as a `pdf_preview` rendition — the lightbox
 * embeds it for full multi-page preview (PLAN: "store pdf_preview").
 */
export const officeHandler: Handler = async (input, ctx) => {
  await mkdir(ctx.outDir, { recursive: true });

  await ctx.exec('soffice', buildSofficeConvertArgs(input.localPath, ctx.outDir), {
    timeoutMs: TIMEOUTS.soffice,
  });

  // soffice exits 0 on some conversion failures — assert the output exists.
  const pdfPath = path.join(ctx.outDir, `${path.parse(input.localPath).name}.pdf`);
  await stat(pdfPath);

  const pdfResults = await pdfHandler({ ...input, localPath: pdfPath, mime: 'application/pdf' }, ctx);
  return [...pdfResults, { kind: 'pdf_preview', localPath: pdfPath, contentType: 'application/pdf' }];
};

/** PSD: ImageMagick flattens the composite layer `[0]` → PNG → image chain. */
export const psdHandler: Handler = async (input, ctx) => {
  await mkdir(ctx.outDir, { recursive: true });
  const flatPath = path.join(ctx.outDir, 'psd-flat.png');
  await ctx.exec(IMAGEMAGICK_BIN, buildMagickPsdFlattenArgs(input.localPath, flatPath), {
    timeoutMs: TIMEOUTS.imagemagick,
  });
  return imageHandler({ ...input, localPath: flatPath, mime: 'image/png' }, ctx);
};

/** AI: Illustrator ≥9 files are PDF-compatible; Ghostscript rasterises page 1. */
export const aiHandler: Handler = async (input, ctx) => {
  await mkdir(ctx.outDir, { recursive: true });
  const rasterPath = path.join(ctx.outDir, 'ai-page1.png');
  await ctx.exec('gs', buildGhostscriptArgs(input.localPath, rasterPath), {
    timeoutMs: TIMEOUTS.ghostscript,
  });
  return imageHandler({ ...input, localPath: rasterPath, mime: 'image/png' }, ctx);
};

/**
 * INDD (14 files, accepted gap — PLAN Part 2: no OSS renderer exists).
 * Best effort: extract the XMP-embedded preview (PageImage) with exiftool;
 * otherwise return the placeholder marker and let the UI show the generic card.
 */
export const inddHandler: Handler = async (input, ctx) => {
  await mkdir(ctx.outDir, { recursive: true });
  const extractedPath = path.join(ctx.outDir, `${path.parse(input.localPath).name}-page.jpg`);
  try {
    await ctx.exec('exiftool', buildInddPageImageArgs(input.localPath, ctx.outDir), {
      timeoutMs: TIMEOUTS.exiftool,
    });
    await stat(extractedPath); // exiftool exits 0 even when the tag is absent
    return await imageHandler({ ...input, localPath: extractedPath, mime: 'image/jpeg' }, ctx);
  } catch {
    return [{ kind: 'placeholder' }];
  }
};

/**
 * Video (667 assets): ffprobe metadata; poster JPEG at 2s; 720p H.264 CRF 23
 * +faststart MP4 preview. The poster frame also feeds the image chain so video
 * gets the same thumb/preview/large + colors as stills.
 */
export const videoHandler: Handler = async (input, ctx) => {
  await mkdir(ctx.outDir, { recursive: true });

  const { stdout } = await ctx.exec('ffprobe', buildFfprobeArgs(input.localPath), {
    timeoutMs: TIMEOUTS.ffprobe,
  });
  const probe = parseFfprobe(stdout);

  const posterPath = path.join(ctx.outDir, 'poster.jpg');
  await ctx.exec('ffmpeg', buildPosterArgs(input.localPath, posterTimestamp(probe.durationSeconds), posterPath), {
    timeoutMs: TIMEOUTS.ffmpegPoster,
  });

  const stills = await imageHandler({ ...input, localPath: posterPath, mime: 'image/jpeg' }, ctx);

  const previewPath = path.join(ctx.outDir, 'preview-720p.mp4');
  await ctx.exec('ffmpeg', buildVideoPreviewArgs(input.localPath, previewPath), {
    timeoutMs: TIMEOUTS.ffmpegTranscode,
  });
  // TODO(phase-2): MediaConvert fallback for codecs ffmpeg chokes on (PLAN).

  return [
    ...stills,
    { kind: 'poster', localPath: posterPath, contentType: 'image/jpeg' },
    {
      kind: 'video_preview',
      localPath: previewPath,
      contentType: 'video/mp4',
      // Patch last (collectAssetPatch: later wins): container truth beats the
      // poster-derived numbers, and duration only exists here.
      assetPatch: { width: probe.width, height: probe.height, durationSeconds: probe.durationSeconds },
    },
  ];
};

/** Audio (17 assets): waveform PNG (brand navy) + MP3 preview. */
export const audioHandler: Handler = async (input, ctx) => {
  await mkdir(ctx.outDir, { recursive: true });

  const { stdout } = await ctx.exec('ffprobe', buildFfprobeArgs(input.localPath), {
    timeoutMs: TIMEOUTS.ffprobe,
  });
  const probe = parseFfprobe(stdout);

  const waveformPath = path.join(ctx.outDir, 'waveform.png');
  await ctx.exec('ffmpeg', buildWaveformArgs(input.localPath, waveformPath), {
    timeoutMs: TIMEOUTS.ffmpegPoster,
  });

  const previewPath = path.join(ctx.outDir, 'preview.mp3');
  await ctx.exec('ffmpeg', buildAudioPreviewArgs(input.localPath, previewPath), {
    timeoutMs: TIMEOUTS.ffmpegTranscode,
  });

  return [
    { kind: 'waveform', localPath: waveformPath, contentType: 'image/png' },
    {
      kind: 'audio_preview',
      localPath: previewPath,
      contentType: 'audio/mpeg',
      assetPatch: { durationSeconds: probe.durationSeconds },
    },
  ];
};

/** Fallback for formats with no visual derivative (ZIP, fonts, …). */
export const placeholderHandler: Handler = async () => [{ kind: 'placeholder' }];

export const HANDLERS: Record<HandlerName, Handler> = {
  image: imageHandler,
  heic: heicHandler,
  pdf: pdfHandler,
  office: officeHandler,
  psd: psdHandler,
  ai: aiHandler,
  indd: inddHandler,
  video: videoHandler,
  audio: audioHandler,
  placeholder: placeholderHandler,
};

export function resolveHandler(mime: string, filenameOrPath: string): Handler {
  return HANDLERS[resolveHandlerName(mime, filenameOrPath)];
}

/* ========================================================================== *
 * Entry points for the consumer (index.ts).
 * ========================================================================== */

/** Dispatch `input` to its handler. `input.localPath` must carry the original
 *  file extension — index.ts preserves it when downloading from S3. */
export async function runPipeline(input: PipelineInput, ctx: HandlerContext): Promise<RenditionResult[]> {
  return resolveHandler(input.mime, input.localPath)(input, ctx);
}

/** Merge every `assetPatch` into one patch for the `assets` row. Later entries
 *  win, so handlers order results from least to most authoritative. */
export function collectAssetPatch(results: readonly RenditionResult[]): AssetPatch {
  return results.reduce<AssetPatch>((acc, r) => ({ ...acc, ...r.assetPatch }), {});
}

/**
 * Public dropzone contract shared by the /share-files form (client) and the
 * /api/public/dropzone route handler (server) — Task A3. Client-safe: no
 * node APIs, no drizzle.
 *
 * Accepted formats (task spec): images, PDF, PPTX, DOCX. 200 MB per file.
 */

/** Per-file size cap (bytes) — 200 MB (task spec). */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

/** Sanity cap per submission; the batch UI stays readable in the Inbox. */
export const MAX_FILES_PER_SUBMISSION = 20;

/** Image extensions the pipeline understands (sharp decodes most inline). */
export const IMAGE_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "tif",
  "tiff",
  "bmp",
  "avif",
  "heic",
  "heif",
  "svg",
] as const;

/** Document extensions → their asset_type (PLAN Part 1 taxonomy). */
export const DOCUMENT_EXTENSIONS: Record<string, "document" | "presentation"> = {
  pdf: "document",
  docx: "document",
  pptx: "presentation",
};

export const ALLOWED_EXTENSIONS: readonly string[] = [
  ...IMAGE_EXTENSIONS,
  ...Object.keys(DOCUMENT_EXTENSIONS),
];

/** `accept` attribute for the file input (extension list keeps it honest). */
export const ACCEPT_ATTR = ALLOWED_EXTENSIONS.map((ext) => `.${ext}`).join(",");

/** Human hint under the file input. */
export const FORMATS_HINT =
  "Images (JPG, PNG, WebP, HEIC …), PDF, PowerPoint (.pptx) and Word (.docx) — up to 200 MB per file.";

/** Lowercased extension of a filename ("" when none). Client + server safe. */
export function fileExtension(filename: string): string {
  const base = filename.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function isAllowedFilename(filename: string): boolean {
  return ALLOWED_EXTENSIONS.includes(fileExtension(filename));
}

/** MIME fallback by extension — browsers sometimes send an empty type. */
export const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  tif: "image/tiff",
  tiff: "image/tiff",
  bmp: "image/bmp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

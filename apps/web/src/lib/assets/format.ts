/**
 * Small display/url helpers for the asset bank. Client-safe (no node APIs,
 * no drizzle) — imported by server queries AND client components.
 */

/* ------------------------------------------------------------------------- */
/*  /api/files URLs (route: src/app/api/files/[...key]/route.ts)             */
/* ------------------------------------------------------------------------- */

/**
 * Public URL for a storage key (`derivatives/…` or `originals/…`). Segments
 * are URI-encoded one by one — original filenames can contain spaces, '#',
 * '+', etc. `download` appends ?download=1 (Content-Disposition: attachment).
 */
export function fileUrl(key: string, download = false): string {
  const encoded = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `/api/files/${encoded}${download ? "?download=1" : ""}`;
}

/**
 * Grid thumbnail — by convention (renditionKey in @kps-dam/core/storage) the
 * worker writes the thumb to `derivatives/{assetId}/thumb.webp`. Missing
 * thumbs 404 and the AssetThumb component falls back to a placeholder.
 */
export function thumbUrl(assetId: string): string {
  return `/api/files/derivatives/${assetId}/thumb.webp`;
}

/* ------------------------------------------------------------------------- */
/*  Display formatting                                                       */
/* ------------------------------------------------------------------------- */

/** Bynder shows "JPG", not "JPEG" — normalize the noisy aliases. */
const EXT_ALIASES: Record<string, string> = {
  jpeg: "JPG",
  tiff: "TIF",
  quicktime: "MOV",
};

/** Uppercase format badge from the original filename (mime as fallback). */
export function extBadge(filename: string, mime: string): string {
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
  if (ext !== "" && ext.length <= 5 && /^[a-z0-9]+$/.test(ext)) {
    return EXT_ALIASES[ext] ?? ext.toUpperCase();
  }
  const subtype = (mime.split("/")[1] ?? "").split("+")[0] ?? "";
  const fallback = EXT_ALIASES[subtype] ?? subtype.slice(0, 4).toUpperCase();
  return fallback === "" ? "FILE" : fallback;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

/**
 * "12 Mar 2025" from a Date or ISO string. Hand-rolled (UTC) instead of
 * toLocaleDateString so server render and client hydration can never
 * disagree about locale or timezone.
 */
export function formatDate(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "3:07" from 187.4 seconds. */
export function formatDuration(seconds: number): string {
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** "12,207" — explicit locale so output is deployment-independent. */
export function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

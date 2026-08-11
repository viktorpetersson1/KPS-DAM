/**
 * color-buckets.ts — the 12 fixed colour buckets behind the Color facet
 * (Task A1, Bynder colour-filter parity).
 *
 * Pure and dependency-free, and deliberately ERASABLE-SYNTAX-ONLY (no enums,
 * namespaces or parameter properties): scripts/backfill-colors.mjs imports
 * this .ts file directly via Node's native type stripping (Node >= 23.6), so
 * the classifier has exactly one implementation shared by the web app and
 * the CLI backfill.
 *
 * Data flow (documented here because the SQL side is intentionally dumb):
 *   1. The backfill (and, later, the worker pipeline) classifies every hex in
 *      assets.dominant_colors with hexToBucket() and persists the deduped
 *      result to assets.custom->'colorBuckets' (jsonb array of bucket keys).
 *   2. lib/assets/queries.ts filters and counts with the jsonb `?` / FILTER
 *      operators over that persisted array — no hue math ever runs in SQL.
 *   3. FilterBar renders the swatch grid from COLOR_BUCKETS below.
 * Consequence: assets ingested after the last backfill run have no buckets
 * until `node scripts/backfill-colors.mjs` runs again (it is idempotent).
 */

/** The 12 buckets, in display order. `swatch` is the UI chip colour only. */
export const COLOR_BUCKETS = [
  { key: "red", label: "Red", swatch: "#C0392B" },
  { key: "orange", label: "Orange", swatch: "#E67E22" },
  { key: "yellow", label: "Yellow", swatch: "#F1C40F" },
  { key: "green", label: "Green", swatch: "#27AE60" },
  { key: "teal", label: "Teal", swatch: "#16A085" },
  { key: "blue", label: "Blue", swatch: "#2980B9" },
  { key: "navy", label: "Navy", swatch: "#212C40" },
  { key: "purple", label: "Purple", swatch: "#8E44AD" },
  { key: "pink", label: "Pink", swatch: "#E91E63" },
  { key: "brown", label: "Brown", swatch: "#8D6E63" },
  { key: "gray", label: "Black / Gray", swatch: "#4A4A4A" },
  { key: "white", label: "White", swatch: "#F4F4F1" },
] as const;

export type ColorBucketKey = (typeof COLOR_BUCKETS)[number]["key"];

export const COLOR_BUCKET_KEYS: readonly ColorBucketKey[] = COLOR_BUCKETS.map(
  (b) => b.key,
);

const HEX_RE = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;

/**
 * Classify a CSS hex colour into its nearest bucket. Returns null only for
 * unparseable input — every valid colour lands in exactly one bucket.
 *
 * Method: RGB → HSL, then threshold rules (tuned on the swatches above and
 * common photo-dominant tones):
 *   - near-achromatic (S < 0.14) → white when light, otherwise gray (black
 *     and gray share one bucket by design);
 *   - very light tints (L ≥ 0.94) → white; near-black (L < 0.09) → gray;
 *   - hue bands: red / orange / yellow / green / teal / blue / purple / pink,
 *     with brown = dark or muted orange-yellow, navy = dark blue, and light
 *     reds promoted to pink.
 */
export function hexToBucket(hex: string): ColorBucketKey | null {
  const match = HEX_RE.exec(hex.trim());
  if (match === null) return null;
  let digits = match[1];
  if (digits.length === 3) {
    digits = digits
      .split("")
      .map((d) => d + d)
      .join("");
  }
  const r = parseInt(digits.slice(0, 2), 16) / 255;
  const g = parseInt(digits.slice(2, 4), 16) / 255;
  const b = parseInt(digits.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));

  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }

  if (s < 0.14) return l >= 0.82 ? "white" : "gray";
  if (l >= 0.94) return "white";
  if (l < 0.09) return "gray";

  if (h < 15 || h >= 345) return l >= 0.78 ? "pink" : "red";
  if (h < 45) {
    return l < 0.38 || (s < 0.45 && l < 0.6) ? "brown" : "orange";
  }
  if (h < 68) return l < 0.32 ? "brown" : "yellow";
  if (h < 160) return "green";
  if (h < 200) return "teal";
  if (h < 258) return l < 0.28 ? "navy" : "blue";
  if (h < 300) return "purple";
  return "pink";
}

/**
 * Bucket a list of hex colours: classify each, drop unparseable entries,
 * dedupe preserving first-seen order (dominant-first input keeps the
 * dominant bucket first). This is exactly what the backfill persists to
 * assets.custom->'colorBuckets'.
 */
export function bucketsForHexes(hexes: readonly string[]): ColorBucketKey[] {
  const out: ColorBucketKey[] = [];
  for (const hex of hexes) {
    const bucket = hexToBucket(hex);
    if (bucket !== null && !out.includes(bucket)) out.push(bucket);
  }
  return out;
}

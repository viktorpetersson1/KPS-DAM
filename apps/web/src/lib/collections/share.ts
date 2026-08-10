/**
 * Token + id generation for zone B2 (collections / public shares / upload).
 *
 * Share tokens are 32-char base62 (~190 bits of entropy — comfortably above
 * the schema's 128-bit floor) minted with crypto randomness and rejection
 * sampling (no modulo bias). Asset public ids reuse the same alphabet at
 * nanoid length (21) to match scripts/ingest.mjs.
 */
import { randomBytes } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Uniform random base62 string of `length` chars (rejection-sampled). */
export function randomBase62(length: number): string {
  let out = "";
  while (out.length < length) {
    // 248 = 62 * 4 — bytes ≥ 248 are rejected so every char is equiprobable.
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248) {
        out += BASE62[byte % 62];
        if (out.length === length) break;
      }
    }
  }
  return out;
}

/** Public share token — the `/c/{token}` URL segment (task: 32-char base62). */
export const SHARE_TOKEN_LENGTH = 32;

export function mintShareToken(): string {
  return randomBase62(SHARE_TOKEN_LENGTH);
}

/** Unguessable public id for new assets (`/f/{publicId}` link-to-file later). */
export function makeAssetPublicId(): string {
  return randomBase62(21);
}

/**
 * Cheap syntactic guards for untrusted URL params — applied BEFORE any DB
 * query so garbage input turns into a clean 404 instead of a pg cast error.
 * Token range is deliberately wider than SHARE_TOKEN_LENGTH so 22-char
 * base64url tokens from the schema comment / future ETL also pass.
 */
export const TOKEN_RE = /^[0-9A-Za-z_-]{20,64}$/;
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

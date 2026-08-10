/**
 * Local-disk storage helper for the CLI scripts — implements the key layout
 * documented in .env.example (the local stand-in for the two S3 buckets):
 *
 *   {STORAGE_ROOT}/originals/{assetId}/{filename}
 *   {STORAGE_ROOT}/derivatives/{assetId}/{kind}.{ext}
 *
 * DB columns store the STORAGE_ROOT-relative key with forward slashes
 * (assets.original_key = "originals/…", asset_renditions.s3_key =
 * "derivatives/…"), so the web app can serve any stored object with a single
 * `path.join(STORAGE_ROOT, key)` — and at AWS time the same keys map onto
 * bucket objects.
 *
 * NOTE for the integrator: when @kps-dam/core ships its LocalStorageDriver
 * (a "./storage" export does not exist in core's dist yet), replace this shim
 * with that driver so scripts and web share one implementation.
 */

import fs from "node:fs/promises";
import path from "node:path";

/** Resolve STORAGE_ROOT (default ./data/storage, relative to cwd — matches .env.example). */
export function storageRoot() {
  const raw = process.env.STORAGE_ROOT ?? "./data/storage";
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

/** Absolute filesystem path for a storage key. */
export function pathForKey(key) {
  return path.join(storageRoot(), ...key.split("/"));
}

/** Storage key for an asset's original file. */
export function originalKey(assetId, filename) {
  return `originals/${assetId}/${filename}`;
}

/** Storage key for a derivative rendition file. */
export function derivativeKey(assetId, filename) {
  return `derivatives/${assetId}/${filename}`;
}

/** Copy a local file into storage at `key`; returns the key. */
export async function copyIntoStorage(sourcePath, key) {
  const dest = pathForKey(key);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(sourcePath, dest);
  return key;
}

/** Ensure the parent directory for `key` exists; returns the absolute path
 *  (for tools like sharp that write the file themselves). */
export async function preparePathForKey(key) {
  const dest = pathForKey(key);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  return dest;
}
